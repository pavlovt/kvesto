import { describe, expect, it } from "vitest";
import type { Survey } from "@kvesto/core";
import { createPayments, memoryPaymentStore, type PaymentProvider } from "../src/index.js";

// A payment question inside a repeating panel (one ticket per guest), and one inside a panel repeated inside it.
const survey = {
  schemaVersion: 1,
  id: "shop",
  title: "Shop",
  pages: [
    {
      id: "p",
      elements: [
        {
          id: "guests",
          type: "panel",
          repeat: { min: 0 },
          elements: [
            { id: "name", type: "text", title: "Name" },
            { id: "ticket", type: "x-payment", title: "Ticket", amount: 1500, currency: "eur" },
            { id: "extras", type: "panel", repeat: { min: 0 }, elements: [{ id: "extra", type: "x-payment", title: "Extra", amount: 500, currency: "eur" }] },
          ],
        },
      ],
    },
  ],
} as unknown as Survey;

const FORGED = "cs_test_forged_123";

function setup() {
  const store = memoryPaymentStore();
  const provider: PaymentProvider = { createCheckout: async () => ({ id: "x", url: "x" }), readWebhook: async () => null };
  const payments = createPayments({ provider, store, loadSurvey: () => survey });
  const paid = (id: string, questionId = "ticket", amount = 1500) =>
    store.create({ id, surveyId: "shop", questionId, amount, currency: "eur", status: "paid", claimed: false, createdAt: "2026-01-01T00:00:00.000Z" });
  return { store, v: payments.verifier, paid };
}

describe("payments inside repeating panels (S1)", () => {
  it("refuses a forged payment in an item, with the item's key", async () => {
    const { v } = setup();
    const answers = { guests: [{ name: "Ann", ticket: FORGED }] };
    expect(await v.verify(survey, answers)).toEqual([{ questionId: "guests.0.ticket", message: "This payment is not for this question." }]);
    expect(await v.commit(survey, answers)).toHaveLength(1);
  });

  it("accepts a paid payment in an item and uses it up once", async () => {
    const { v, store, paid } = setup();
    paid("cs_paid_a1");
    const answers = { guests: [{ name: "Ann" }, { name: "Bob", ticket: "cs_paid_a1" }] };
    expect(await v.verify(survey, answers)).toEqual([]);
    expect(await v.commit(survey, answers)).toEqual([]);
    expect((await store.get("cs_paid_a1"))!.claimed).toBe(true);
    expect(await v.verify(survey, answers)).toEqual([{ questionId: "guests.1.ticket", message: "This payment was already used." }]);
    expect(await v.commit(survey, answers)).toEqual([{ questionId: "guests.1.ticket", message: "This payment was already used." }]);
  });

  it("refuses one payment used in two items, and gives back what it took", async () => {
    const { v, store, paid } = setup();
    paid("cs_paid_b1");
    const answers = { guests: [{ ticket: "cs_paid_b1" }, { ticket: "cs_paid_b1" }] };
    expect(await v.verify(survey, answers)).toEqual([{ questionId: "guests.1.ticket", message: "This payment was already used." }]);
    expect(await v.commit(survey, answers)).toEqual([{ questionId: "guests.1.ticket", message: "This payment was already used." }]);
    expect((await store.get("cs_paid_b1"))!.claimed).toBe(false);
  });

  it("checks payments in panels repeated inside items", async () => {
    const { v, store, paid } = setup();
    paid("cs_paid_c1", "extra", 500);
    expect(await v.verify(survey, { guests: [{}, { extras: [{}, { extra: FORGED }] }] })).toEqual([
      { questionId: "guests.1.extras.1.extra", message: "This payment is not for this question." },
    ]);
    const answers = { guests: [{ extras: [{ extra: "cs_paid_c1" }] }] };
    expect(await v.verify(survey, answers)).toEqual([]);
    expect(await v.commit(survey, answers)).toEqual([]);
    expect((await store.get("cs_paid_c1"))!.claimed).toBe(true);
    // A ticket's payment is not an extra's.
    paid("cs_paid_c2");
    expect(await v.verify(survey, { guests: [{ extras: [{ extra: "cs_paid_c2" }] }] })).toEqual([
      { questionId: "guests.0.extras.0.extra", message: "This payment is not for this question." },
    ]);
  });

  it("keeps an edited response's unchanged item, and checks a new or moved one", async () => {
    const { v, store, paid } = setup();
    paid("cs_paid_d1");
    const stored = { guests: [{ name: "Ann", ticket: "cs_paid_d1" }] };
    expect(await v.commit(survey, stored)).toEqual([]);
    // The same payment in the same item: kept, not checked or used up again, never given back.
    const edit = { guests: [{ name: "Anna", ticket: "cs_paid_d1" }] };
    expect(await v.verify(survey, edit, stored)).toEqual([]);
    expect(await v.commit(survey, edit, stored)).toEqual([]);
    await v.release(survey, edit, stored);
    expect((await store.get("cs_paid_d1"))!.claimed).toBe(true);
    // A new item with a forged payment is checked.
    expect(await v.verify(survey, { guests: [...edit.guests, { ticket: FORGED }] }, stored)).toEqual([
      { questionId: "guests.1.ticket", message: "This payment is not for this question." },
    ]);
    // The kept payment copied into a new item, or moved to another item, is used already.
    expect(await v.verify(survey, { guests: [...edit.guests, { ticket: "cs_paid_d1" }] }, stored)).toEqual([
      { questionId: "guests.1.ticket", message: "This payment was already used." },
    ]);
    expect(await v.verify(survey, { guests: [{ name: "Zed" }, { ticket: "cs_paid_d1" }] }, stored)).toEqual([
      { questionId: "guests.1.ticket", message: "This payment was already used." },
    ]);
    // A genuine new one in a new item is used up, and only that one is given back.
    paid("cs_paid_d2");
    const more = { guests: [...edit.guests, { ticket: "cs_paid_d2" }] };
    expect(await v.verify(survey, more, stored)).toEqual([]);
    expect(await v.commit(survey, more, stored)).toEqual([]);
    expect((await store.get("cs_paid_d2"))!.claimed).toBe(true);
    await v.release(survey, more, stored);
    expect((await store.get("cs_paid_d2"))!.claimed).toBe(false);
    expect((await store.get("cs_paid_d1"))!.claimed).toBe(true);
  });

  it("gives back on release every payment the commit took, at any depth", async () => {
    const { v, store, paid } = setup();
    paid("cs_paid_e1");
    paid("cs_paid_e2", "extra", 500);
    const answers = { guests: [{ ticket: "cs_paid_e1", extras: [{ extra: "cs_paid_e2" }] }] };
    expect(await v.commit(survey, answers)).toEqual([]);
    expect((await store.get("cs_paid_e1"))!.claimed).toBe(true);
    expect((await store.get("cs_paid_e2"))!.claimed).toBe(true);
    await v.release(survey, answers);
    expect((await store.get("cs_paid_e1"))!.claimed).toBe(false);
    expect((await store.get("cs_paid_e2"))!.claimed).toBe(false);
  });

  it("still reports a top-level payment under the question's id", async () => {
    const top = { ...survey, pages: [{ id: "p", elements: [{ id: "fee", type: "x-payment", title: "Fee", amount: 1500, currency: "eur" }] }] } as unknown as Survey;
    const { v } = setup();
    expect(await v.verify(top, { fee: FORGED })).toEqual([{ questionId: "fee", message: "This payment is not for this question." }]);
  });
});
