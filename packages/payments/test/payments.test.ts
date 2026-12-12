import { describe, expect, it, vi } from "vitest";
import { registerQuestionType, unregisterQuestionType, type Survey } from "@kvesto/core";
import { createApp, createSqliteDb, drizzleRepository, openAccess } from "@kvesto/server";
import { createPayments, memoryPaymentStore, paymentQuestionType, stripe, type PaymentProvider } from "../src/index.js";

const survey = {
  schemaVersion: 1,
  id: "shop",
  title: "Shop",
  pages: [
    {
      id: "p",
      elements: [
        { id: "name", type: "text", title: "Name", required: true },
        { id: "fee", type: "x-payment", title: "Fee", amount: 1500, currency: "EUR", description: "Ticket" },
      ],
    },
  ],
} as unknown as Survey;

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
async function sign(secret: string, body: string, t = Math.floor(Date.now() / 1000)) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `t=${t},v1=${hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${body}`)))}`;
}

/** A Stripe whose API is a mock: it hands out ids and records what it was asked. */
function mockStripe() {
  const asked: { url: string; body: URLSearchParams; auth: string | null }[] = [];
  let n = 0;
  const fetch = vi.fn(async (url: string | URL | Request, init: RequestInit = {}) => {
    asked.push({ url: String(url), body: init.body as URLSearchParams, auth: new Headers(init.headers).get("authorization") });
    const id = `cs_test_session${++n}`;
    return Response.json({ id, url: `https://checkout.stripe.test/${id}` });
  }) as unknown as typeof globalThis.fetch;
  const provider = stripe({ secretKey: "sk_test_x", webhookSecret: "whsec_test", successUrl: "https://s/ok", cancelUrl: "https://s/no", fetch });
  return { provider, asked };
}

const event = (type: string, object: Record<string, unknown>) => JSON.stringify({ type, data: { object } });
async function hook(payments: { handle: (r: Request) => Promise<Response> }, body: string, header?: string) {
  return payments.handle(new Request("https://x/payments/webhook", { method: "POST", body, headers: { "stripe-signature": header ?? (await sign("whsec_test", body)) } }));
}
const checkout = (payments: { handle: (r: Request) => Promise<Response> }, body: unknown) =>
  payments.handle(new Request("https://x/payments/checkout", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }));

async function setup() {
  const { provider, asked } = mockStripe();
  const payments = createPayments({ provider, loadSurvey: (id) => (id === "shop" ? survey : null) });
  unregisterQuestionType("x-payment");
  const app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess, questionTypes: [paymentQuestionType()], verifyAnswers: payments.verifier });
  expect((await app.request("/surveys", { method: "POST", body: JSON.stringify(survey), headers: { "content-type": "application/json" } })).status).toBe(201);
  const submit = (answers: unknown) => app.request("/surveys/shop/responses", { method: "POST", body: JSON.stringify({ answers }), headers: { "content-type": "application/json" } });
  const start = async () => (await (await checkout(payments, { surveyId: "shop", questionId: "fee" })).json()) as { id: string; url: string };
  const pay = (id: string, extra: Record<string, unknown> = {}) => hook(payments, event("checkout.session.completed", { id, payment_status: "paid", amount_total: 1500, currency: "eur", ...extra }));
  return { payments, submit, start, pay, asked };
}

describe("payments", () => {
  it("creates the checkout from the survey's price, never from the request", async () => {
    const { start, asked, payments } = await setup();
    const res = await checkout(payments, { surveyId: "shop", questionId: "fee", amount: 1, currency: "usd" });
    expect(res.status).toBe(200);
    const made = (await res.json()) as { id: string; url: string };
    expect(made.url).toBe(`https://checkout.stripe.test/${made.id}`);
    const sent = asked[0]!;
    expect(sent.url).toBe("https://api.stripe.com/v1/checkout/sessions");
    expect(sent.auth).toBe("Bearer sk_test_x");
    expect(sent.body.get("line_items[0][price_data][unit_amount]")).toBe("1500");
    expect(sent.body.get("line_items[0][price_data][currency]")).toBe("eur");
    expect(sent.body.get("line_items[0][price_data][product_data][name]")).toBe("Ticket");
    expect(sent.body.get("client_reference_id")).toBe("shop/fee");
    expect((await checkout(payments, { surveyId: "shop", questionId: "name" })).status).toBe(404); // not a payment question
    expect((await checkout(payments, { surveyId: "nope", questionId: "fee" })).status).toBe(404);
    expect((await checkout(payments, { surveyId: 3 })).status).toBe(400);
    expect((await start()).id).not.toBe(made.id);
  });

  it("refuses a forged paid answer: an invented id, a pending checkout, another question's", async () => {
    const { submit, start } = await setup();
    const forged = await submit({ name: "A", fee: "cs_test_forged123" });
    expect(forged.status).toBe(400);
    expect(await forged.json()).toMatchObject({ issues: [{ path: ["answers", "fee"], message: "This payment is not for this question." }] });
    const { id } = await start();
    const pending = await submit({ name: "A", fee: id });
    expect(pending.status).toBe(400);
    expect(await pending.json()).toMatchObject({ issues: [{ message: "The payment has not been confirmed yet." }] });
    expect((await submit({ name: "A", fee: "x" })).status).toBe(400); // not even the shape of an id
  });

  it("accepts a payment the signed webhook confirmed, once", async () => {
    const { submit, start, pay } = await setup();
    const { id } = await start();
    expect((await pay(id)).status).toBe(200);
    expect((await submit({ name: "A", fee: id })).status).toBe(201);
    const again = await submit({ name: "B", fee: id });
    expect(again.status).toBe(400);
    expect(await again.json()).toMatchObject({ issues: [{ message: "This payment was already used." }] });
  });

  it("does not burn a payment when the response is refused for another reason", async () => {
    const { submit, start, pay } = await setup();
    const { id } = await start();
    await pay(id);
    expect((await submit({ fee: id })).status).toBe(400); // the required name is missing
    expect((await submit({ name: "A", fee: id })).status).toBe(201);
  });

  it("refuses webhooks with a wrong or stale signature, and ignores one for a different amount", async () => {
    const { payments, start, submit } = await setup();
    const { id } = await start();
    const body = event("checkout.session.completed", { id, payment_status: "paid", amount_total: 1500, currency: "eur" });
    expect((await hook(payments, body, await sign("whsec_other", body))).status).toBe(400);
    expect((await hook(payments, body, await sign("whsec_test", body, 1000))).status).toBe(400); // far in the past
    expect((await hook(payments, body, "garbage")).status).toBe(400);
    expect((await hook(payments, body.replace("1500", "1"), await sign("whsec_test", body))).status).toBe(400); // body changed after signing
    // Signed, but for 1 cent: not what was asked for.
    expect((await hook(payments, event("checkout.session.completed", { id, payment_status: "paid", amount_total: 1, currency: "eur" }))).status).toBe(200);
    expect((await submit({ name: "A", fee: id })).status).toBe(400);
    expect(await (await payments.handle(new Request(`https://x/payments/status/${id}`))).json()).toEqual({ status: "pending" });
  });

  it("follows the provider's other events: unpaid, failed, expired, unknown", async () => {
    const { payments, start, pay } = await setup();
    const status = async (id: string) => ((await (await payments.handle(new Request(`https://x/payments/status/${id}`))).json()) as { status: string }).status;
    const a = await start();
    await hook(payments, event("checkout.session.completed", { id: a.id, payment_status: "unpaid" })); // a delayed method: not paid yet
    expect(await status(a.id)).toBe("pending");
    await hook(payments, event("checkout.session.async_payment_succeeded", { id: a.id, amount_total: 1500, currency: "eur" }));
    expect(await status(a.id)).toBe("paid");
    await hook(payments, event("checkout.session.expired", { id: a.id })); // too late: it stays paid
    expect(await status(a.id)).toBe("paid");
    const b = await start();
    await hook(payments, event("checkout.session.expired", { id: b.id }));
    expect(await status(b.id)).toBe("expired");
    await pay(b.id); // an expired checkout can't become paid
    expect(await status(b.id)).toBe("expired");
    const c = await start();
    await hook(payments, event("checkout.session.async_payment_failed", { id: c.id }));
    expect(await status(c.id)).toBe("failed");
    expect((await pay("cs_test_unknownid")).status).toBe(200); // another product's session in the same account
    expect((await payments.handle(new Request("https://x/payments/status/cs_test_unknownid"))).status).toBe(404);
    expect((await payments.handle(new Request("https://x/payments/other"))).status).toBe(404);
  });

  it("lets only one of two simultaneous submissions use a payment", async () => {
    const { submit, start, pay } = await setup();
    const { id } = await start();
    await pay(id);
    const results = await Promise.all([submit({ name: "A", fee: id }), submit({ name: "B", fee: id })]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 400]);
  });

  it("validates the question's own fields, and the answer's shape", () => {
    const type = paymentQuestionType();
    expect(type.schema!.safeParse({ id: "f", type: "x-payment", title: "F", amount: 10, currency: "eur" }).success).toBe(true);
    expect(type.schema!.safeParse({ id: "f", type: "x-payment", title: "F", amount: 1.5, currency: "eur" }).success).toBe(false);
    expect(type.schema!.safeParse({ id: "f", type: "x-payment", title: "F", amount: 10, currency: "euro" }).success).toBe(false);
    expect(() => registerQuestionType(type)).not.toThrow();
    unregisterQuestionType("x-payment");
  });

  it("works with any provider and store", async () => {
    const store = memoryPaymentStore();
    const provider: PaymentProvider = {
      createCheckout: async () => ({ id: "pay_custom_1", url: "https://pay.test/1" }),
      readWebhook: async (body) => JSON.parse(body),
    };
    const payments = createPayments({ provider, store, loadSurvey: () => survey });
    const { id } = (await (await checkout(payments, { surveyId: "shop", questionId: "fee" })).json()) as { id: string };
    expect(await store.get(id)).toMatchObject({ amount: 1500, currency: "eur", status: "pending" });
    await payments.handle(new Request("https://x/webhook", { method: "POST", body: JSON.stringify({ id, status: "paid" }) }));
    expect(await payments.verifier.verify(survey, { fee: id })).toEqual([]);
    await payments.handle(new Request("https://x/webhook", { method: "POST", body: JSON.stringify({ id, status: "refunded" }) }));
    expect((await store.get(id))!.status).toBe("refunded");
  });
});
