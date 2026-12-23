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

async function setup(shop: Survey = survey) {
  const { provider, asked } = mockStripe();
  const payments = createPayments({ provider, loadSurvey: (id) => (id === "shop" ? shop : null) });
  unregisterQuestionType("x-payment");
  const repository = drizzleRepository(createSqliteDb(":memory:"));
  const app = createApp({ repository, authorize: openAccess, questionTypes: [paymentQuestionType()], verifyAnswers: payments.verifier });
  expect((await app.request("/surveys", { method: "POST", body: JSON.stringify(shop), headers: { "content-type": "application/json" } })).status).toBe(201);
  const submit = (answers: unknown) => app.request("/surveys/shop/responses", { method: "POST", body: JSON.stringify({ answers }), headers: { "content-type": "application/json" } });
  const start = async () => (await (await checkout(payments, { surveyId: "shop", questionId: "fee" })).json()) as { id: string; url: string };
  const pay = (id: string, extra: Record<string, unknown> = {}) => hook(payments, event("checkout.session.completed", { id, payment_status: "paid", amount_total: 1500, currency: "eur", ...extra }));
  return { app, payments, submit, start, pay, asked, repository };
}

describe("payments", () => {
  it("answers 400 for a malformed percent-encoded payment id", async () => {
    const payments = createPayments({ provider: mockStripe().provider, loadSurvey: () => null });
    expect((await payments.handle(new Request("https://x/payments/status/%"))).status).toBe(400);
  });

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

  it("keeps the payment intent of a paid checkout, and marks the payment refunded on a refund or a dispute (M93)", async () => {
    const { payments, start, pay, submit } = await setup();
    const status = async (id: string) => ((await (await payments.handle(new Request(`https://x/payments/status/${id}`))).json()) as { status: string }).status;
    // Refunded before it was used: no response can take it any more.
    const a = await start();
    await pay(a.id, { payment_intent: "pi_a" });
    expect(await payments.store.get(a.id)).toMatchObject({ status: "paid", paymentIntent: "pi_a" });
    // A refund names the charge and its payment intent, never the checkout.
    expect((await hook(payments, event("charge.refunded", { id: "ch_a", object: "charge", payment_intent: "pi_a", refunded: true, amount_refunded: 1500 }))).status).toBe(200);
    expect(await status(a.id)).toBe("refunded");
    expect((await submit({ name: "A", fee: a.id })).status).toBe(400);
    // Disputed after it was used: the payment says so (the stored response is not changed).
    const b = await start();
    await pay(b.id, { payment_intent: "pi_b" });
    expect((await submit({ name: "B", fee: b.id })).status).toBe(201);
    await hook(payments, event("charge.dispute.created", { id: "dp_b", object: "dispute", payment_intent: "pi_b", charge: "ch_b" }));
    expect(await payments.store.get(b.id)).toMatchObject({ status: "refunded", claimed: true, paymentIntent: "pi_b" });
    // A partial refund counts too: the price was not paid in full.
    const c = await start();
    await pay(c.id, { payment_intent: "pi_c" });
    await hook(payments, event("charge.refunded", { id: "ch_c", object: "charge", payment_intent: "pi_c", refunded: false, amount_refunded: 100 }));
    expect(await status(c.id)).toBe("refunded");
    // Another product's refund in the same account, and a refund event with nothing refunded, change nothing.
    const d = await start();
    await pay(d.id, { payment_intent: "pi_d" });
    expect((await hook(payments, event("charge.refunded", { id: "ch_x", object: "charge", payment_intent: "pi_other", refunded: true, amount_refunded: 1500 }))).status).toBe(200);
    await hook(payments, event("charge.refunded", { id: "ch_d", object: "charge", payment_intent: "pi_d", refunded: false, amount_refunded: 0 }));
    expect(await status(d.id)).toBe("paid");
    // A refund can't turn a pending checkout into anything.
    const e = await start();
    await payments.store.setStatus(e.id, "pending", "pi_e");
    await hook(payments, event("charge.refunded", { id: "ch_e", object: "charge", payment_intent: "pi_e", refunded: true, amount_refunded: 1500 }));
    expect(await status(e.id)).toBe("pending");
  });

  it("reads Stripe's refunds and disputes by payment intent (M93)", async () => {
    const { provider } = mockStripe();
    const read = async (body: string) => provider.readWebhook(body, new Headers({ "stripe-signature": await sign("whsec_test", body) }));
    expect(await read(event("checkout.session.completed", { id: "cs_1", payment_status: "paid", amount_total: 1500, currency: "eur", payment_intent: "pi_1" }))).toEqual({ id: "cs_1", status: "paid", amount: 1500, currency: "eur", paymentIntent: "pi_1" });
    expect(await read(event("charge.refunded", { id: "ch_1", payment_intent: "pi_1", refunded: true, amount_refunded: 1500 }))).toEqual({ paymentIntent: "pi_1", status: "refunded" });
    expect(await read(event("charge.dispute.created", { id: "dp_1", payment_intent: "pi_1", charge: "ch_1" }))).toEqual({ paymentIntent: "pi_1", status: "refunded" });
    expect(await read(event("charge.refunded", { id: "ch_1", refunded: true, amount_refunded: 1500 }))).toBeNull(); // no payment intent
    expect(await read(event("charge.succeeded", { id: "ch_1", payment_intent: "pi_1" }))).toBeNull();
  });

  it("lets only one of two simultaneous submissions use a payment", async () => {
    const { submit, start, pay } = await setup();
    const { id } = await start();
    await pay(id);
    const results = await Promise.all([submit({ name: "A", fee: id }), submit({ name: "B", fee: id })]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 400]);
  });

  it("claims only a paid payment", async () => {
    const store = memoryPaymentStore();
    const make = (id: string, status: "pending" | "paid" | "refunded") =>
      store.create({ id, surveyId: "shop", questionId: "fee", amount: 1500, currency: "eur", status, claimed: false, createdAt: "2026-01-01T00:00:00.000Z" });
    make("pending1", "pending");
    make("refunded1", "refunded");
    make("paid1", "paid");
    expect(await store.claim("pending1")).toBe(false);
    expect(await store.claim("refunded1")).toBe(false);
    expect(await store.claim("nope")).toBe(false);
    expect(await store.claim("paid1")).toBe(true);
    expect(await store.claim("paid1")).toBe(false);
    await store.release!("paid1");
    expect((await store.get("paid1"))!.claimed).toBe(false);
    expect(await store.claim("paid1")).toBe(true);
  });

  it("refuses a payment refunded between the check and the commit", async () => {
    const { payments, start, pay } = await setup();
    const { id } = await start();
    await pay(id);
    expect(await payments.verifier.verify(survey, { name: "A", fee: id })).toEqual([]);
    await payments.store.setStatus(id, "refunded"); // a refund arrives while the response is being checked
    expect(await payments.verifier.commit(survey, { name: "A", fee: id })).toEqual([{ questionId: "fee", message: "The payment was not completed." }]);
    expect((await payments.store.get(id))!.claimed).toBe(false);
  });

  it("gives a payment back when the response can't be stored, or another payment of it is refused", async () => {
    const { payments, submit, start, pay, repository } = await setup();
    const { id } = await start();
    await pay(id);
    const save = repository.saveResponse;
    repository.saveResponse = async () => {
      throw new Error("database down");
    };
    expect((await submit({ name: "A", fee: id })).status).toBe(500);
    expect((await payments.store.get(id))!.claimed).toBe(false);
    repository.saveResponse = save;
    expect((await submit({ name: "A", fee: id })).status).toBe(201);

    // Two payment questions: when the second can't be claimed, the first is given back.
    const two = { ...survey, pages: [{ id: "p", elements: [...survey.pages[0]!.elements, { id: "fee2", type: "x-payment", title: "Fee 2", amount: 1500, currency: "EUR" }] }] } as unknown as Survey;
    const store = payments.store;
    for (const [pid, questionId] of [["a1", "fee"], ["a2", "fee2"]] as const) {
      await store.create({ id: pid, surveyId: "shop", questionId, amount: 1500, currency: "eur", status: "paid", claimed: false, createdAt: "2026-01-01T00:00:00.000Z" });
    }
    await store.claim("a2");
    expect(await payments.verifier.commit(two, { fee: "a1", fee2: "a2" })).toEqual([{ questionId: "fee2", message: "This payment was already used." }]);
    expect((await store.get("a1"))!.claimed).toBe(false);
    expect((await store.get("a2"))!.claimed).toBe(true); // not ours to give back
    await store.release!("a2");
    expect(await payments.verifier.commit(two, { fee: "a1", fee2: "a2" })).toEqual([]);
    await payments.verifier.release(two, { fee: "a1", fee2: "a2" });
    expect([(await store.get("a1"))!.claimed, (await store.get("a2"))!.claimed]).toEqual([false, false]);
  });

  it("lets an edited response (allowEdit) keep its payment, and never gives that back (M89)", async () => {
    const { app, payments, submit, start, pay, repository } = await setup({ ...survey, settings: { allowEdit: true } } as Survey);
    const { id } = await start();
    await pay(id);
    const first = (await (await submit({ name: "A", fee: id })).json()) as { id: string; resumeToken: string };
    const edit = () =>
      app.request(`/surveys/shop/responses/${first.id}`, { method: "PATCH", body: JSON.stringify({ token: first.resumeToken, answers: { name: "B", fee: id }, status: "complete" }), headers: { "content-type": "application/json" } });
    expect((await edit()).status).toBe(200);
    // An edit that can't be stored leaves the payment with the response.
    const update = repository.updateResponse;
    repository.updateResponse = async () => {
      throw new Error("database down");
    };
    expect((await edit()).status).toBe(500);
    expect((await payments.store.get(id))!.claimed).toBe(true);
    repository.updateResponse = update;
    // Another response still can't use it.
    expect((await submit({ name: "C", fee: id })).status).toBe(400);
  });

  it("lets an edit keep a payment only on the question that holds it, never on another one (M89)", async () => {
    const shop = {
      ...survey,
      settings: { allowEdit: true },
      pages: [{ id: "p", elements: [{ id: "cheap", type: "x-payment", title: "Cheap", amount: 1000, currency: "EUR" }, { id: "dear", type: "x-payment", title: "Dear", amount: 50000, currency: "EUR" }] }],
    } as unknown as Survey;
    const { app, payments, submit } = await setup(shop);
    const { store, verifier } = payments;
    await store.create({ id: "pay_one_1", surveyId: "shop", questionId: "cheap", amount: 1000, currency: "eur", status: "paid", claimed: false, createdAt: "2026-01-01T00:00:00.000Z" });
    await store.create({ id: "pay_two_2", surveyId: "shop", questionId: "dear", amount: 50000, currency: "eur", status: "paid", claimed: false, createdAt: "2026-01-01T00:00:00.000Z" });
    const created = await submit({ cheap: "pay_one_1" });
    expect(created.status).toBe(201);
    const first = (await created.json()) as { id: string; resumeToken: string };
    const edit = (answers: unknown) =>
      app.request(`/surveys/shop/responses/${first.id}`, { method: "PATCH", body: JSON.stringify({ token: first.resumeToken, answers, status: "complete" }), headers: { "content-type": "application/json" } });
    // The €10 payment can't also pay for the €500 question.
    const both = await edit({ cheap: "pay_one_1", dear: "pay_one_1" });
    expect(both.status).toBe(400);
    expect(await both.json()).toMatchObject({ issues: [{ path: ["answers", "dear"], message: "This payment is not for this question." }] });
    const stored = { cheap: "pay_one_1" };
    expect(await verifier.verify(shop, { cheap: "pay_one_1", dear: "pay_one_1" }, stored)).toEqual([{ questionId: "dear", message: "This payment is not for this question." }]);
    expect(await verifier.commit(shop, { cheap: "pay_one_1", dear: "pay_one_1" }, stored)).toEqual([{ questionId: "dear", message: "This payment was already used." }]);
    // Nor be moved to it.
    expect((await edit({ dear: "pay_one_1" })).status).toBe(400);
    expect(await verifier.verify(shop, { dear: "pay_one_1" }, stored)).toEqual([{ questionId: "dear", message: "This payment is not for this question." }]);
    expect(await verifier.commit(shop, { dear: "pay_one_1" }, stored)).toEqual([{ questionId: "dear", message: "This payment was already used." }]);
    expect((await store.get("pay_one_1"))!.claimed).toBe(true);
    // A new payment for the other question is checked and used up, and only that one is given back.
    expect(await verifier.verify(shop, { cheap: "pay_one_1", dear: "pay_two_2" }, stored)).toEqual([]);
    expect(await verifier.commit(shop, { cheap: "pay_one_1", dear: "pay_two_2" }, stored)).toEqual([]);
    await verifier.release(shop, { cheap: "pay_one_1", dear: "pay_two_2" }, stored);
    expect([(await store.get("pay_one_1"))!.claimed, (await store.get("pay_two_2"))!.claimed]).toEqual([true, false]);
    expect((await edit({ cheap: "pay_one_1", dear: "pay_two_2" })).status).toBe(200);
    expect((await store.get("pay_two_2"))!.claimed).toBe(true);
  });

  it("validates the question's own fields, and the answer's shape", () => {
    const type = paymentQuestionType();
    expect(type.schema!.safeParse({ id: "f", type: "x-payment", title: "F", amount: 10, currency: "eur" }).success).toBe(true);
    expect(type.schema!.safeParse({ id: "f", type: "x-payment", title: "F", amount: 1.5, currency: "eur" }).success).toBe(false);
    expect(type.schema!.safeParse({ id: "f", type: "x-payment", title: "F", amount: 10, currency: "euro" }).success).toBe(false);
    expect(() => registerQuestionType(type)).not.toThrow();
    unregisterQuestionType("x-payment");
  });

  it("stays required when a time limit ran out (M93)", () => {
    expect(paymentQuestionType().requiredOnTimeout).toBe(true);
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

  it("with the server's store, a restart forgets no payment (M90)", async () => {
    const repository = drizzleRepository(createSqliteDb(":memory:"));
    const { provider } = mockStripe();
    const before = createPayments({ provider, store: repository.payments, loadSurvey: () => survey });
    const { id } = (await (await checkout(before, { surveyId: "shop", questionId: "fee" })).json()) as { id: string };
    const paid = event("checkout.session.completed", { id, payment_status: "paid", amount_total: 1500, currency: "eur" });
    expect((await hook(before, paid)).status).toBe(200);

    const after = createPayments({ provider, store: repository.payments, loadSurvey: () => survey });
    expect(await after.verifier.verify(survey, { name: "Ann", fee: id })).toEqual([]);
    expect(await after.verifier.commit(survey, { name: "Ann", fee: id })).toEqual([]);
    expect(await after.verifier.commit(survey, { name: "Bob", fee: id })).toHaveLength(1); // one response only
  });

  it("finds a payment by its payment intent in either store (M93)", async () => {
    for (const store of [memoryPaymentStore(), drizzleRepository(createSqliteDb(":memory:")).payments]) {
      const payments = createPayments({ provider: mockStripe().provider, store, loadSurvey: () => survey });
      const { id } = (await (await checkout(payments, { surveyId: "shop", questionId: "fee" })).json()) as { id: string };
      expect(await store.getByPaymentIntent!("pi_9")).toBeUndefined();
      await hook(payments, event("checkout.session.completed", { id, payment_status: "paid", amount_total: 1500, currency: "eur", payment_intent: "pi_9" }));
      expect(await store.getByPaymentIntent!("pi_9")).toMatchObject({ id, status: "paid", paymentIntent: "pi_9" });
      await hook(payments, event("charge.refunded", { id: "ch_9", payment_intent: "pi_9", refunded: true, amount_refunded: 1500 }));
      expect(await store.get(id)).toMatchObject({ status: "refunded", paymentIntent: "pi_9" });
    }
  });

  it("warns once when payments are kept in memory in production (M90)", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubEnv("NODE_ENV", "production");
    try {
      const { provider } = mockStripe();
      createPayments({ provider, store: memoryPaymentStore(), loadSurvey: () => survey });
      expect(warn).not.toHaveBeenCalled();
      createPayments({ provider, loadSurvey: () => survey });
      createPayments({ provider, loadSurvey: () => survey });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]![0])).toContain("memory");
    } finally {
      vi.unstubAllEnvs();
      warn.mockRestore();
    }
  });
});

describe("editing a response back to a payment it held before", () => {
  it("accepts it without using it up twice, never gives it back, and still needs it to be paid", async () => {
    const { verifier, store } = createPayments({ provider: mockStripe().provider, loadSurvey: () => survey });
    for (const id of ["pay_first_1", "pay_second_2"]) {
      await store.create({ id, surveyId: "shop", questionId: "fee", amount: 1500, currency: "eur", status: "paid", claimed: false, createdAt: "2026-01-01T00:00:00.000Z" });
    }
    expect(verifier.claims).toEqual(["x-payment"]);
    const first = { fee: "pay_first_1" };
    const second = { fee: "pay_second_2" };
    expect(await verifier.commit(survey, first)).toEqual([]);
    expect(await verifier.commit(survey, second, first)).toEqual([]);
    // What the server says an earlier edit of this response replaced.
    const heldBefore = (key: string, value: unknown) => key === "fee" && value === "pay_first_1";
    expect(await verifier.verify(survey, first, second, heldBefore)).toEqual([]);
    expect(await verifier.commit(survey, first, second, heldBefore)).toEqual([]);
    await verifier.release(survey, first, second, heldBefore);
    expect((await store.get("pay_first_1"))!.claimed).toBe(true);
    // Another response can't use it.
    expect(await verifier.verify(survey, first)).toEqual([{ questionId: "fee", message: "This payment was already used." }]);
    expect(await verifier.commit(survey, first)).toEqual([{ questionId: "fee", message: "This payment was already used." }]);
    await store.setStatus("pay_first_1", "refunded");
    expect(await verifier.verify(survey, first, second, heldBefore)).toEqual([{ questionId: "fee", message: "The payment was not completed." }]);
    expect(await verifier.commit(survey, first, second, heldBefore)).toEqual([{ questionId: "fee", message: "The payment was not completed." }]);
  });
});
