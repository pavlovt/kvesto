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
    const reply = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ resource: { status: "active", event_type: "https://api.calendly.com/event_types/T1" } }));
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
});

describe("the booking question", () => {
  const mount = () => {
    registerQuestionType(bookingQuestionType({ provider: calendly() }));
    const target = document.createElement("div");
    document.body.append(target);
    const model = createSurvey({ survey });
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
});

describe("the booking verifier", () => {
  it("refuses a booking the provider does not know, and a booking used twice", async () => {
    const fetch = (async (url: string) => (String(url).endsWith(BOOKING) ? Response.json({ resource: { status: "active" } }) : new Response("", { status: 404 }))) as unknown as typeof globalThis.fetch;
    const v = bookingVerifier({ provider: calendly({ token: "t", fetch }), store: memoryBookingStore() });
    expect(await v.verify(survey, { slot: "ZZZZZZZZ-forged" })).toEqual([{ questionId: "slot", message: "This booking could not be found." }]);
    expect(await v.verify(survey, { slot: BOOKING })).toEqual([]);
    expect(await v.commit(survey, { slot: BOOKING })).toEqual([]);
    expect(await v.commit(survey, { slot: BOOKING })).toEqual([{ questionId: "slot", message: "This booking was already used." }]);
    expect(await v.verify(survey, {})).toEqual([]); // nothing answered: nothing to check
  });

  it("treats a provider that throws as not found", async () => {
    const v = bookingVerifier({ provider: { ...calendly(), verify: async () => { throw new Error("down"); } } });
    expect(await v.verify(survey, { slot: BOOKING })).toHaveLength(1);
  });
});
