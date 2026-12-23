// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSurvey, registerQuestionType, renderSurvey, unregisterQuestionType, validateAnswers, type Survey } from "@kvesto/core";
import { bookingQuestionType, bookingVerifier, calendly, memoryBookingStore } from "../src/index.js";

const survey = {
  schemaVersion: 1,
  id: "call",
  title: "Call",
  pages: [{ id: "p", elements: [{ id: "slot", type: "x-booking", title: "Pick a time", url: "https://calendly.com/me/30min", required: true }] }],
} as unknown as Survey;

const BOOKING = "AAAAAAAA-1111-2222-3333-444444444444";
/** A meeting's end long after any run of these tests. */
const FUTURE = "2999-01-01T10:30:00.000000Z";
const scheduled = (id = BOOKING) => ({ event: "calendly.event_scheduled", payload: { event: { uri: `https://api.calendly.com/scheduled_events/${id}` }, invitee: { uri: "x" } } });

afterEach(() => unregisterQuestionType("x-booking"));

describe("the Calendly provider", () => {
  it("reads only the scheduled event, and a real-looking id", () => {
    const p = calendly();
    expect(p.read(scheduled())).toBe(BOOKING);
    expect(p.read({ event: "calendly.profile_page_viewed" })).toBeNull();
    expect(p.read({ event: "calendly.event_scheduled", payload: { event: { uri: "https://api.calendly.com/scheduled_events/a b" } } })).toBeNull();
    expect(p.read("calendly.event_scheduled")).toBeNull();
    expect(p.read(null)).toBeNull();
    expect(p.embedUrl("https://calendly.com/me/30min", "app.test")).toBe("https://calendly.com/me/30min?embed_domain=app.test&embed_type=Inline");
  });

  it("checks a booking with the API when it has a token", async () => {
    const reply = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ resource: { status: "active", event_type: "https://api.calendly.com/event_types/T1", end_time: FUTURE } }));
    const fetch = reply as unknown as typeof globalThis.fetch;
    const p = calendly({ token: "tok", fetch, eventTypes: ["https://api.calendly.com/event_types/T1"] });
    expect(await p.verify!(BOOKING, {} as never)).toBe(true);
    expect(reply.mock.calls[0]![0]).toBe(`https://api.calendly.com/scheduled_events/${BOOKING}`);
    expect((reply.mock.calls[0]![1].headers as Record<string, string>).authorization).toBe("Bearer tok");
    expect(await calendly({ token: "tok", fetch, eventTypes: ["https://api.calendly.com/event_types/OTHER"] }).verify!(BOOKING, {} as never)).toBe(false);
    reply.mockResolvedValueOnce(Response.json({ resource: { status: "canceled" } }));
    expect(await p.verify!(BOOKING, {} as never)).toBe(false);
    reply.mockResolvedValueOnce(new Response("no", { status: 404 }));
    expect(await p.verify!(BOOKING, {} as never)).toBe(false);
  });

  it("refuses a booking that has already ended, or says nothing of its end (M93)", async () => {
    const now = Date.parse("2026-12-21T12:00:00.000Z");
    const reply = vi.fn(async () => Response.json({ resource: { status: "active", end_time: "2026-12-21T11:59:00.000000Z" } }));
    const p = calendly({ token: "tok", fetch: reply as unknown as typeof globalThis.fetch, now: () => now });
    // Calendly keeps a past meeting `active`: only its end time says it is over.
    expect(await p.verify!(BOOKING, {} as never)).toBe(false);
    reply.mockResolvedValueOnce(Response.json({ resource: { status: "active", end_time: "2026-12-21T12:30:00.000000Z" } }));
    expect(await p.verify!(BOOKING, {} as never)).toBe(true);
    reply.mockResolvedValueOnce(Response.json({ resource: { status: "active" } }));
    expect(await p.verify!(BOOKING, {} as never)).toBe(false);
    reply.mockResolvedValueOnce(Response.json({ resource: { status: "active", end_time: "soon" } }));
    expect(await p.verify!(BOOKING, {} as never)).toBe(false);
  });

  it("takes only a booking of the event type the question names (M93)", async () => {
    const T1 = "https://api.calendly.com/event_types/T1";
    const reply = vi.fn(async () => Response.json({ resource: { status: "active", event_type: T1, end_time: FUTURE } }));
    const p = calendly({ token: "tok", fetch: reply as unknown as typeof globalThis.fetch });
    const question = (eventType?: string) => ({ id: "slot", type: "x-booking", url: "https://calendly.com/me/30min", ...(eventType ? { eventType } : {}) }) as never;
    expect(await p.verify!(BOOKING, question(T1))).toBe(true);
    // A cheaper or older event of the same account does not book this question.
    expect(await p.verify!(BOOKING, question("https://api.calendly.com/event_types/T2"))).toBe(false);
    expect(await p.verify!(BOOKING, question())).toBe(true); // the question names none: any event type of the account
    reply.mockResolvedValueOnce(Response.json({ resource: { status: "active", end_time: FUTURE } }));
    expect(await p.verify!(BOOKING, question(T1))).toBe(false); // no event type said
    // The question's own field is checked for its shape.
    const type = bookingQuestionType({ provider: calendly() });
    expect(type.schema!.safeParse({ id: "s", type: "x-booking", title: "S", url: "https://calendly.com/me/x", eventType: T1 }).success).toBe(true);
    expect(type.schema!.safeParse({ id: "s", type: "x-booking", title: "S", url: "https://calendly.com/me/x", eventType: "T1" }).success).toBe(false);
  });

  it("refuses every booking without a token, unless told to trust unchecked ones (M89)", async () => {
    const reply = vi.fn();
    const fetch = reply as unknown as typeof globalThis.fetch;
    expect(await calendly({ fetch }).verify!(BOOKING, {} as never)).toBe(false);
    expect(await calendly({ fetch, trustUnverifiedBookings: true }).verify!(BOOKING, {} as never)).toBe(true);
    expect(reply).not.toHaveBeenCalled();
  });
});

describe("the booking question", () => {
  const mount = (url = "https://calendly.com/me/30min") => {
    registerQuestionType(bookingQuestionType({ provider: calendly() }));
    const target = document.createElement("div");
    document.body.append(target);
    const el = { ...survey.pages[0]!.elements[0]!, url };
    const model = createSurvey({ survey: { ...survey, pages: [{ id: "p", elements: [el] }] } as unknown as Survey });
    renderSurvey(target, model);
    const frame = target.querySelector<HTMLIFrameElement>("iframe.kv-booking-frame")!;
    return { target, model, frame };
  };
  const post = (data: unknown, origin: string, source: unknown) => window.dispatchEvent(new MessageEvent("message", { data, origin, source: source as Window }));

  it("embeds the widget and stores the booking its widget reports", () => {
    const { target, model, frame } = mount();
    expect(frame.src).toContain("https://calendly.com/me/30min");
    expect(frame.title).toBe("Pick a time");
    expect(model.getValue("slot")).toBeUndefined();
    post(scheduled(), "https://calendly.com", frame.contentWindow);
    expect(model.getValue("slot")).toBe(BOOKING);
    expect(target.querySelector(".kv-booking-status")!.textContent).toMatch(/Booked/);
  });

  it("ignores messages from another origin, another window, or about something else", () => {
    const { model, frame } = mount();
    post(scheduled(), "https://evil.test", frame.contentWindow);
    post(scheduled(), "https://calendly.com", window);
    post({ event: "calendly.profile_page_viewed" }, "https://calendly.com", frame.contentWindow);
    expect(model.getValue("slot")).toBeUndefined();
  });

  it("takes the booking from the origin of its own widget, on a subdomain too (M89)", () => {
    const { model, frame } = mount("https://team.calendly.com/me/30min");
    expect(frame.src).toContain("https://team.calendly.com/me/30min");
    post(scheduled(), "https://calendly.com", frame.contentWindow);
    expect(model.getValue("slot")).toBeUndefined();
    post(scheduled(), "https://team.calendly.com", frame.contentWindow);
    expect(model.getValue("slot")).toBe(BOOKING);
  });

  it("stops listening for the widget's messages when its view is destroyed (G4)", () => {
    const setValue = vi.fn();
    const view = bookingQuestionType({ provider: calendly() }).render!({ question: survey.pages[0]!.elements[0] as never, value: undefined, setValue, document, id: "q", labelId: "t" });
    document.body.append(view.element);
    const frame = view.element.querySelector("iframe")!;
    view.destroy!();
    post(scheduled(), "https://calendly.com", frame.contentWindow);
    expect(setValue).not.toHaveBeenCalled();
    view.element.remove();
  });

  it("refuses a survey whose widget is on another site, and checks the answer's shape", () => {
    const type = bookingQuestionType({ provider: calendly() });
    const q = (url: string) => ({ id: "s", type: "x-booking", title: "S", url });
    expect(type.schema!.safeParse(q("https://calendly.com/me/x")).success).toBe(true);
    expect(type.schema!.safeParse(q("https://team.calendly.com/me/x")).success).toBe(true);
    expect(type.schema!.safeParse(q("http://calendly.com/me/x")).success).toBe(false);
    expect(type.schema!.safeParse(q("https://calendly.com.evil.test/x")).success).toBe(false);
    expect(type.schema!.safeParse(q("javascript:alert(1)")).success).toBe(false);
    registerQuestionType(type);
    expect(validateAnswers(survey, {}).issues).toHaveLength(1);
    expect(validateAnswers(survey, { slot: BOOKING }).issues).toHaveLength(0);
  });

  it("stays required when a time limit ran out (M93)", () => {
    expect(bookingQuestionType({ provider: calendly() }).requiredOnTimeout).toBe(true);
  });
});

describe("the booking verifier", () => {
  it("refuses a booking the provider does not know, and a booking used twice", async () => {
    const fetch = (async (url: string) => (String(url).endsWith(BOOKING) ? Response.json({ resource: { status: "active", end_time: FUTURE } }) : new Response("", { status: 404 }))) as unknown as typeof globalThis.fetch;
    const v = bookingVerifier({ provider: calendly({ token: "t", fetch }), store: memoryBookingStore() });
    expect(await v.verify(survey, { slot: "ZZZZZZZZ-forged" })).toEqual([{ questionId: "slot", message: "This booking could not be found." }]);
    expect(await v.verify(survey, { slot: BOOKING })).toEqual([]);
    expect(await v.commit(survey, { slot: BOOKING })).toEqual([]);
    expect(await v.commit(survey, { slot: BOOKING })).toEqual([{ questionId: "slot", message: "This booking was already used." }]);
    expect(await v.verify(survey, {})).toEqual([]); // nothing answered: nothing to check
  });

  it("lets one booking belong to one response of any survey, not one per survey (M93)", async () => {
    const store = memoryBookingStore();
    const v = bookingVerifier({ provider: { ...calendly(), verify: async () => true }, store });
    const other = { ...survey, id: "other" } as Survey;
    expect(await v.commit(survey, { slot: BOOKING })).toEqual([]);
    expect(await v.commit(other, { slot: BOOKING })).toEqual([{ questionId: "slot", message: "This booking was already used." }]);
    // Another survey's release does not give back a booking that is not its own.
    await v.release(other, { slot: BOOKING });
    expect(await store.claim("other", BOOKING)).toBe(false);
    await v.release(survey, { slot: BOOKING });
    expect(await v.commit(other, { slot: BOOKING })).toEqual([]);
  });

  it("gives a booking back on release, and when another booking of the response is refused", async () => {
    const store = memoryBookingStore();
    const v = bookingVerifier({ provider: { ...calendly(), verify: async () => true }, store });
    expect(await v.commit(survey, { slot: BOOKING })).toEqual([]);
    await v.release(survey, { slot: BOOKING });
    expect(await v.commit(survey, { slot: BOOKING })).toEqual([]); // usable again
    const OTHER = "BBBBBBBB-1111-2222-3333-444444444444";
    const two = { ...survey, pages: [{ id: "p", elements: [{ id: "a", type: "x-booking", title: "A", url: "https://calendly.com/me/30min" }, { id: "b", type: "x-booking", title: "B", url: "https://calendly.com/me/30min" }] }] } as unknown as Survey;
    expect(await v.commit(two, { a: OTHER, b: BOOKING })).toEqual([{ questionId: "b", message: "This booking was already used." }]);
    expect(await store.claim("call", OTHER)).toBe(true); // the first one was given back
  });

  it("lets an edited response keep its own booking, and never gives that back (M89)", async () => {
    const store = memoryBookingStore();
    const check = vi.fn(async () => true);
    const v = bookingVerifier({ provider: { ...calendly(), verify: check }, store });
    expect(await v.commit(survey, { slot: BOOKING })).toEqual([]);
    // The edit sends the same booking: it is the response's own, not checked or used up again.
    check.mockClear();
    expect(await v.verify(survey, { slot: BOOKING }, { slot: BOOKING })).toEqual([]);
    expect(check).not.toHaveBeenCalled();
    expect(await v.commit(survey, { slot: BOOKING }, { slot: BOOKING })).toEqual([]);
    await v.release(survey, { slot: BOOKING }, { slot: BOOKING });
    expect(await store.claim("call", BOOKING)).toBe(false); // still used
    // A new booking in the edit is checked and used up, and only that one is given back.
    const OTHER = "BBBBBBBB-1111-2222-3333-444444444444";
    expect(await v.verify(survey, { slot: OTHER }, { slot: BOOKING })).toEqual([]);
    expect(check).toHaveBeenCalledTimes(1);
    expect(await v.commit(survey, { slot: OTHER }, { slot: BOOKING })).toEqual([]);
    await v.release(survey, { slot: OTHER }, { slot: BOOKING });
    expect(await store.claim("call", OTHER)).toBe(true);
    expect(await store.claim("call", BOOKING)).toBe(false);
  });

  it("lets an edit keep a booking only on the question that holds it, never on another one (M89)", async () => {
    const store = memoryBookingStore();
    const check = vi.fn(async () => true);
    const v = bookingVerifier({ provider: { ...calendly(), verify: check }, store });
    const two = { ...survey, pages: [{ id: "p", elements: [{ id: "a", type: "x-booking", title: "A", url: "https://calendly.com/me/30min" }, { id: "b", type: "x-booking", title: "B", url: "https://calendly.com/me/60min" }] }] } as unknown as Survey;
    const stored = { a: BOOKING };
    expect(await v.commit(two, stored)).toEqual([]);
    // The same booking on a second question is checked against that question, and can't be used up twice.
    check.mockClear();
    expect(await v.verify(two, { a: BOOKING, b: BOOKING }, stored)).toEqual([]);
    expect(check).toHaveBeenCalledTimes(1);
    expect(check).toHaveBeenCalledWith(BOOKING, expect.objectContaining({ id: "b" }));
    expect(await v.commit(two, { a: BOOKING, b: BOOKING }, stored)).toEqual([{ questionId: "b", message: "This booking was already used." }]);
    // Nor be moved to it.
    check.mockClear();
    expect(await v.verify(two, { b: BOOKING }, stored)).toEqual([]);
    expect(check).toHaveBeenCalledWith(BOOKING, expect.objectContaining({ id: "b" }));
    expect(await v.commit(two, { b: BOOKING }, stored)).toEqual([{ questionId: "b", message: "This booking was already used." }]);
    expect(await store.claim("call", BOOKING)).toBe(false); // still the response's
    // A new booking on the other question is used up, and only that one is given back.
    const OTHER = "BBBBBBBB-1111-2222-3333-444444444444";
    expect(await v.commit(two, { a: BOOKING, b: OTHER }, stored)).toEqual([]);
    await v.release(two, { a: BOOKING, b: OTHER }, stored);
    expect(await store.claim("call", OTHER)).toBe(true);
    expect(await store.claim("call", BOOKING)).toBe(false);
  });

  it("refuses bookings when Calendly has no token to check them (M89)", async () => {
    const v = bookingVerifier({ provider: calendly() });
    expect(await v.verify(survey, { slot: BOOKING })).toEqual([{ questionId: "slot", message: "This booking could not be found." }]);
  });

  it("treats a provider that throws as not found", async () => {
    const v = bookingVerifier({ provider: { ...calendly(), verify: async () => { throw new Error("down"); } } });
    expect(await v.verify(survey, { slot: BOOKING })).toHaveLength(1);
  });

  it("warns once when bookings are kept in memory in production (M90)", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubEnv("NODE_ENV", "production");
    try {
      bookingVerifier({ provider: calendly(), store: memoryBookingStore() });
      expect(warn).not.toHaveBeenCalled();
      bookingVerifier({ provider: calendly() });
      bookingVerifier({ provider: calendly() });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]![0])).toContain("memory");
    } finally {
      vi.unstubAllEnvs();
      warn.mockRestore();
    }
  });
});

describe("editing a response back to a booking it held before", () => {
  const A = "AAAAAAAA-0000-0000-0000-000000000001";
  const B = "BBBBBBBB-0000-0000-0000-000000000002";

  it("takes it again without using it up twice, and never gives it back", async () => {
    const store = memoryBookingStore();
    const verifier = bookingVerifier({ provider: calendly({ trustUnverifiedBookings: true }), store });
    expect(verifier.claims).toEqual(["x-booking"]);
    expect(await verifier.commit(survey, { slot: A })).toEqual([]);
    expect(await verifier.commit(survey, { slot: B }, { slot: A })).toEqual([]);
    // What the server says an earlier edit of this response replaced.
    const heldBefore = (key: string, value: unknown) => key === "slot" && value === A;
    expect(await verifier.verify(survey, { slot: A }, { slot: B })).toEqual([]);
    expect(await verifier.commit(survey, { slot: A }, { slot: B }, heldBefore)).toEqual([]);
    await verifier.release(survey, { slot: A }, { slot: B }, heldBefore);
    expect(await verifier.commit(survey, { slot: A })).toEqual([{ questionId: "slot", message: "This booking was already used." }]);
  });
});
