// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSurvey, registerQuestionType, renderSurvey, unregisterQuestionType, validateAnswers, type Survey } from "@kvesto/core";
import { paymentQuestionType, paymentsClient, type PaymentClient, type PaymentStatus } from "../src/index.js";

const survey = {
  schemaVersion: 1,
  id: "shop",
  title: "Shop",
  pages: [{ id: "p", elements: [{ id: "fee", type: "x-payment", title: "Fee", amount: 1500, currency: "eur", required: true }] }],
} as unknown as Survey;

afterEach(() => unregisterQuestionType("x-payment"));

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

describe("the payment question in the browser", () => {
  const mount = (client: PaymentClient | undefined, extra = {}) => {
    registerQuestionType(paymentQuestionType({ client, pollMs: 1, ...extra }));
    const target = document.createElement("div");
    document.body.append(target);
    const model = createSurvey({ survey });
    renderSurvey(target, model);
    return { target, model, button: target.querySelector<HTMLButtonElement>(".kv-payment-pay")! };
  };

  it("shows the price and holds no answer until the payment is confirmed", async () => {
    const statuses: PaymentStatus[] = ["pending", "pending", "paid"];
    const open = vi.fn();
    const client: PaymentClient = { createCheckout: async () => ({ id: "cs_test_abcdefgh", url: "https://pay.test/1" }), status: async () => statuses.shift() ?? "paid" };
    const { target, model, button } = mount(client, { open });
    expect(target.querySelector(".kv-payment-amount")!.textContent).toMatch(/15/);
    button.click();
    await tick(2);
    expect(open).toHaveBeenCalledWith("https://pay.test/1");
    expect(model.getValue("fee")).toBeUndefined(); // still waiting: nothing to forge
    expect(target.querySelector(".kv-payment-status")!.textContent).toMatch(/Waiting/);
    await tick(30);
    expect(model.getValue("fee")).toBe("cs_test_abcdefgh");
    expect(target.querySelector(".kv-payment-status")!.textContent).toMatch(/Paid/);
    expect(button.hidden).toBe(true);
  });

  it("lets the respondent try again after a failed or expired payment, and after an error", async () => {
    const client: PaymentClient = { createCheckout: async () => ({ id: "cs_test_abcdefgh", url: "u" }), status: async () => "expired" };
    const { target, model, button } = mount(client, { open: () => {} });
    button.click();
    await tick(20);
    expect(model.getValue("fee")).toBeUndefined();
    expect(target.querySelector(".kv-payment-status")!.textContent).toMatch(/did not go through/);
    expect(button.disabled).toBe(false);
  });

  it("reports a checkout that could not be started", async () => {
    const { target, button } = mount({ createCheckout: async () => { throw new Error("down"); }, status: async () => "pending" });
    button.click();
    await tick(10);
    expect(target.querySelector(".kv-payment-status")!.textContent).toMatch(/could not be started/);
  });

  it("says so when no client is set up", () => {
    const { target, button } = mount(undefined);
    expect(button.disabled).toBe(true);
    expect(target.querySelector(".kv-payment-status")!.textContent).toMatch(/not set up/);
  });

  it("is required: an empty answer fails, a made-up one fails the shape check", () => {
    registerQuestionType(paymentQuestionType());
    expect(validateAnswers(survey, {}).issues).toHaveLength(1);
    expect(validateAnswers(survey, { fee: "no" }).issues).toHaveLength(1);
    expect(validateAnswers(survey, { fee: "cs_test_abcdefgh" }).issues).toHaveLength(0);
  });

  it("the client asks the server's routes", async () => {
    const calls: { url: string; body?: string }[] = [];
    const fetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body as string | undefined });
      return Response.json(url.includes("/status/") ? { status: "paid" } : { id: "cs_test_abcdefgh", url: "u" });
    }) as unknown as typeof globalThis.fetch;
    const client = paymentsClient({ baseUrl: "/api/payments/", surveyId: "shop", fetch });
    await client.createCheckout({ id: "fee", type: "x-payment", title: "Fee" } as never);
    expect(await client.status("cs_test_abcdefgh")).toBe("paid");
    expect(calls).toEqual([{ url: "/api/payments/checkout", body: '{"surveyId":"shop","questionId":"fee"}' }, { url: "/api/payments/status/cs_test_abcdefgh", body: undefined }]);
  });
});
