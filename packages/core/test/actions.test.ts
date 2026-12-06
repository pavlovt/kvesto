// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { SurveySchema, createSurvey, mountSurvey, type HostAction } from "../src/index.js";

const survey = (call: Record<string, unknown> = { type: "call", name: "lookup" }, extra: unknown[] = []) =>
  SurveySchema.parse({
    schemaVersion: 1,
    id: "s",
    title: "S",
    pages: [
      { id: "p1", elements: [{ id: "vat", type: "text", title: "VAT" }, { id: "company", type: "text", title: "Company" }, { id: "note", type: "text", title: "Note" }] },
      { id: "p2", elements: [{ id: "more", type: "text", title: "More" }] },
    ],
    triggers: [{ when: { question: "vat", op: "notEmpty" }, action: call }, ...extra],
  });
const settle = () => new Promise((r) => setTimeout(r, 5));

describe("host actions", () => {
  it("calls the registered function once the condition becomes true, and lets it set values that fire other triggers", async () => {
    const calls: unknown[] = [];
    const lookup: HostAction = async (ctx) => {
      calls.push({ answers: ctx.answers, locale: ctx.locale });
      ctx.setValue("company", "ACME Ltd");
    };
    const m = createSurvey({
      survey: survey({ type: "call", name: "lookup" }, [{ when: { question: "company", op: "eq", value: "ACME Ltd" }, action: { type: "setValue", question: "note", value: "known customer" } }]),
      actions: { lookup },
    });
    m.setValue("vat", "BG123");
    await settle();
    expect(calls).toEqual([{ answers: { vat: "BG123" }, locale: "en" }]);
    expect(m.snapshot.answers).toMatchObject({ company: "ACME Ltd", note: "known customer" });
    // The condition stays true: no second call until it becomes false and true again.
    m.setValue("vat", "BG124");
    await settle();
    expect(calls).toHaveLength(1);
    m.setValue("vat", undefined);
    m.setValue("vat", "BG125");
    await settle();
    expect(calls).toHaveLength(2);
  });

  it("can skip to a page and complete", async () => {
    const m = createSurvey({ survey: survey(), actions: { lookup: (ctx) => ctx.skipToPage("p2") } });
    m.setValue("vat", "x");
    await settle();
    expect(m.snapshot.pageIndex).toBe(1);
    const done = vi.fn();
    const n = createSurvey({ survey: survey(), actions: { lookup: (ctx) => ctx.complete() }, onComplete: done });
    n.setValue("vat", "x");
    await settle();
    expect(done).toHaveBeenCalled();
  });

  it("reports a function that throws or rejects, and carries on", async () => {
    const errors: [string, unknown][] = [];
    const m = createSurvey({ survey: survey(), actions: { lookup: () => Promise.reject(new Error("down")) }, onActionError: (n, e) => errors.push([n, e]) });
    m.setValue("vat", "x");
    await settle();
    expect(errors).toHaveLength(1);
    expect(errors[0]![0]).toBe("lookup");
    m.setValue("company", "still works");
    expect(m.snapshot.answers.company).toBe("still works");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const n = createSurvey({ survey: survey(), actions: { lookup: () => { throw new Error("sync"); } } });
    n.setValue("vat", "x");
    await settle();
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it("with wait, refuses Next and Complete until the call has settled", async () => {
    let finish!: () => void;
    const m = createSurvey({ survey: survey({ type: "call", name: "lookup", wait: true }), actions: { lookup: () => new Promise<void>((r) => (finish = r)) } });
    m.setValue("vat", "x");
    await settle();
    expect(m.snapshot.waiting).toBe(true);
    expect(m.next()).toBe(false);
    expect(await m.complete()).toBeNull();
    finish();
    await settle();
    expect(m.snapshot.waiting).toBe(false);
    expect(m.next()).toBe(true);
    // Without wait, the form is not held up.
    const free = createSurvey({ survey: survey(), actions: { lookup: () => new Promise<void>(() => {}) } });
    free.setValue("vat", "x");
    await settle();
    expect(free.snapshot.waiting).toBe(false);
    expect(free.next()).toBe(true);
  });

  it("stops a call when the survey is disposed: its later setValue does nothing, and the signal fires", async () => {
    let ctx!: Parameters<HostAction>[0];
    let finish!: () => void;
    const m = createSurvey({ survey: survey(), actions: { lookup: (c) => ((ctx = c), new Promise<void>((r) => (finish = r))) } });
    m.setValue("vat", "x");
    await settle();
    expect(ctx.signal.aborted).toBe(false);
    m.dispose();
    expect(ctx.signal.aborted).toBe(true);
    ctx.setValue("company", "late");
    finish();
    await settle();
    expect(m.snapshot.answers.company).toBeUndefined();
  });

  it("refuses a survey that calls an action nobody registered", () => {
    expect(() => createSurvey({ survey: survey() })).toThrow(/unknown actions: lookup/);
    expect(() => createSurvey({ survey: survey(), actions: { other: () => {} } })).toThrow(/Register them with createSurvey\(\{ actions \}\)/);
  });

  it("shows the busy state and holds the buttons while a call with wait runs", async () => {
    let finish!: () => void;
    const target = document.createElement("div");
    const view = mountSurvey(target, { survey: survey({ type: "call", name: "lookup", wait: true }), actions: { lookup: () => new Promise<void>((r) => (finish = r)) } });
    view.model.setValue("vat", "x");
    await settle();
    expect(target.querySelector("form")!.getAttribute("aria-busy")).toBe("true");
    expect(target.querySelector<HTMLButtonElement>(".kv-next")!.disabled).toBe(true);
    finish();
    await settle();
    expect(target.querySelector("form")!.getAttribute("aria-busy")).toBe("false");
    expect(target.querySelector<HTMLButtonElement>(".kv-next")!.disabled).toBe(false);
  });
});
