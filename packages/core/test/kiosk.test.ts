// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountSurvey } from "../src/index.js";

const survey = { schemaVersion: 1, id: "k", title: "Kiosk", pages: [{ id: "p", elements: [{ id: "name", type: "text", title: "Name" }] }] } as never;

let target: HTMLElement;
beforeEach(() => {
  vi.useFakeTimers();
  target = document.createElement("div");
  document.body.append(target);
});
afterEach(() => {
  vi.useRealTimers();
  target.remove();
});

const type = (value: string) => {
  const input = target.querySelector<HTMLInputElement>("input[type=text], input:not([type])")!;
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

describe("kiosk mode", () => {
  it("starts over with an empty form after a response", async () => {
    const kiosk = mountSurvey(target, { survey, mode: "kiosk", kiosk: { restartSeconds: 3 } });
    type("Ana");
    expect(kiosk.model.snapshot.answers).toEqual({ name: "Ana" });
    target.querySelector("form")!.requestSubmit();
    await vi.advanceTimersByTimeAsync(0);
    expect(kiosk.model.snapshot.status).toBe("completed");
    await vi.advanceTimersByTimeAsync(3000);
    expect(kiosk.model.snapshot.status).toBe("running");
    expect(kiosk.model.snapshot.answers).toEqual({});
    expect(target.querySelector<HTMLInputElement>("input")!.value).toBe("");
    expect(target.querySelectorAll("form")).toHaveLength(1);
    kiosk.destroy();
  });

  it("warns before an idle form is cleared, and Keep going cancels it", async () => {
    const kiosk = mountSurvey(target, { survey, mode: "kiosk", kiosk: { idleSeconds: 60, warningSeconds: 10 } });
    type("Ana");
    await vi.advanceTimersByTimeAsync(50_000);
    const warning = target.querySelector(".kv-kiosk-warning")!;
    expect(warning.getAttribute("role")).toBe("alert");
    warning.querySelector("button")!.click();
    expect(target.querySelector(".kv-kiosk-warning")).toBeNull();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(kiosk.model.snapshot.answers).toEqual({ name: "Ana" });
    kiosk.destroy();
  });

  it("clears the answers when nobody answers the warning", async () => {
    const kiosk = mountSurvey(target, { survey, mode: "kiosk", kiosk: { idleSeconds: 60, warningSeconds: 10 } });
    type("Ana");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(kiosk.model.snapshot.answers).toEqual({});
    expect(target.querySelector(".kv-kiosk-warning")).toBeNull();
    expect(target.querySelector<HTMLInputElement>("input")!.value).toBe("");
    kiosk.destroy();
  });

  it("never resumes someone else's draft", () => {
    const kiosk = mountSurvey(target, {
      survey,
      mode: "kiosk",
      resume: { token: "x.y", answers: { name: "Previous person" }, pageIndex: 0 },
    });
    expect(kiosk.model.snapshot.answers).toEqual({});
    kiosk.destroy();
  });

  it("disposes the model of the form on destroy", () => {
    const kiosk = mountSurvey(target, { survey, mode: "kiosk" });
    const dispose = vi.spyOn(kiosk.model, "dispose");
    kiosk.destroy();
    expect(dispose).toHaveBeenCalledOnce();
  });
});
