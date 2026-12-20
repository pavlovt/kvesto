import { describe, expect, it, vi } from "vitest";
import type { Survey } from "@kvesto/core";
import { bookingVerifier, calendly, memoryBookingStore } from "../src/index.js";

// A booking question inside a repeating panel (one call per person), and one inside a panel repeated inside it.
const survey = {
  schemaVersion: 1,
  id: "call",
  title: "Call",
  pages: [
    {
      id: "p",
      elements: [
        {
          id: "people",
          type: "panel",
          repeat: { min: 0 },
          elements: [
            { id: "slot", type: "x-booking", title: "Pick a time", url: "https://calendly.com/me/30min" },
            { id: "followups", type: "panel", repeat: { min: 0 }, elements: [{ id: "again", type: "x-booking", title: "Again", url: "https://calendly.com/me/15min" }] },
          ],
        },
      ],
    },
  ],
} as unknown as Survey;

const A = "AAAAAAAA-1111-2222-3333-444444444444";
const B = "BBBBBBBB-1111-2222-3333-444444444444";
const C = "CCCCCCCC-1111-2222-3333-444444444444";
const FORGED = "ZZZZZZZZ-forged";

function setup() {
  const store = memoryBookingStore();
  const check = vi.fn(async (id: string) => id !== FORGED);
  return { store, check, v: bookingVerifier({ provider: { ...calendly(), verify: check }, store }) };
}

describe("bookings inside repeating panels (S1)", () => {
  it("refuses a forged booking in an item, with the item's key", async () => {
    const { v, check } = setup();
    expect(await v.verify(survey, { people: [{}, { slot: FORGED }] })).toEqual([{ questionId: "people.1.slot", message: "This booking could not be found." }]);
    expect(check).toHaveBeenCalledWith(FORGED, expect.objectContaining({ id: "slot" }));
    // Without a token, Calendly can't check one: refused, as at the top.
    expect(await bookingVerifier({ provider: calendly() }).verify(survey, { people: [{ slot: A }] })).toHaveLength(1);
  });

  it("accepts a booking in an item and uses it up once", async () => {
    const { v, store } = setup();
    const answers = { people: [{ slot: A }] };
    expect(await v.verify(survey, answers)).toEqual([]);
    expect(await v.commit(survey, answers)).toEqual([]);
    expect(await v.commit(survey, answers)).toEqual([{ questionId: "people.0.slot", message: "This booking was already used." }]);
    expect(await store.claim("call", A)).toBe(false);
  });

  it("refuses one booking used in two items, and gives back what it took", async () => {
    const { v, store } = setup();
    const answers = { people: [{ slot: A }, { slot: A }] };
    expect(await v.verify(survey, answers)).toEqual([{ questionId: "people.1.slot", message: "This booking was already used." }]);
    expect(await v.commit(survey, answers)).toEqual([{ questionId: "people.1.slot", message: "This booking was already used." }]);
    expect(await store.claim("call", A)).toBe(true); // given back
  });

  it("checks bookings in panels repeated inside items", async () => {
    const { v, store, check } = setup();
    expect(await v.verify(survey, { people: [{ followups: [{}, { again: FORGED }] }] })).toEqual([
      { questionId: "people.0.followups.1.again", message: "This booking could not be found." },
    ]);
    expect(check).toHaveBeenCalledWith(FORGED, expect.objectContaining({ id: "again" }));
    const answers = { people: [{ slot: A, followups: [{ again: B }] }] };
    expect(await v.verify(survey, answers)).toEqual([]);
    expect(await v.commit(survey, answers)).toEqual([]);
    expect(await store.claim("call", B)).toBe(false);
    // The same booking in an item and in a panel inside it.
    expect(await v.commit(survey, { people: [{ slot: C, followups: [{ again: C }] }] })).toEqual([
      { questionId: "people.0.followups.0.again", message: "This booking was already used." },
    ]);
    expect(await store.claim("call", C)).toBe(true);
  });

  it("keeps an edited response's unchanged item, and checks a new or moved one", async () => {
    const { v, store, check } = setup();
    const stored = { people: [{ slot: A }] };
    expect(await v.commit(survey, stored)).toEqual([]);
    check.mockClear();
    // The same booking in the same item: kept, not checked or used up again, never given back.
    expect(await v.verify(survey, stored, stored)).toEqual([]);
    expect(check).not.toHaveBeenCalled();
    expect(await v.commit(survey, stored, stored)).toEqual([]);
    await v.release(survey, stored, stored);
    expect(await store.claim("call", A)).toBe(false);
    // A forged booking in a new item is checked.
    expect(await v.verify(survey, { people: [{ slot: A }, { slot: FORGED }] }, stored)).toEqual([
      { questionId: "people.1.slot", message: "This booking could not be found." },
    ]);
    // The kept booking copied into a new item, or moved to another item, is used already.
    expect(await v.commit(survey, { people: [{ slot: A }, { slot: A }] }, stored)).toEqual([{ questionId: "people.1.slot", message: "This booking was already used." }]);
    expect(await v.commit(survey, { people: [{}, { slot: A }] }, stored)).toEqual([{ questionId: "people.1.slot", message: "This booking was already used." }]);
    // A new booking in a new item is used up, and only that one is given back.
    const more = { people: [{ slot: A }, { slot: B }] };
    expect(await v.commit(survey, more, stored)).toEqual([]);
    await v.release(survey, more, stored);
    expect(await store.claim("call", B)).toBe(true);
    expect(await store.claim("call", A)).toBe(false);
  });

  it("gives back on release every booking the commit took, at any depth", async () => {
    const { v, store } = setup();
    const answers = { people: [{ slot: A, followups: [{ again: B }] }] };
    expect(await v.commit(survey, answers)).toEqual([]);
    expect(await v.commit(survey, { people: [{ slot: A }] })).toHaveLength(1); // both are used up
    expect(await v.commit(survey, { people: [{ followups: [{ again: B }] }] })).toHaveLength(1);
    await v.release(survey, answers);
    expect(await store.claim("call", A)).toBe(true);
    expect(await store.claim("call", B)).toBe(true);
  });
});
