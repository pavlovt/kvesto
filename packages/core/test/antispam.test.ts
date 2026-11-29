// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { createSurvey, mountSurvey, type SurveyInput } from "../src/index.js";

const survey = (antiSpam: Record<string, unknown>): SurveyInput => ({
  schemaVersion: 1,
  id: "spam",
  title: "Spam",
  settings: { antiSpam },
  pages: [{ id: "p", elements: [{ id: "name", type: "text", title: "Name" }] }],
});

describe("anti-spam in the runner", () => {
  it("renders a honeypot people can't reach, and sends what a bot typed in it", async () => {
    const target = document.createElement("div");
    const onComplete = vi.fn();
    const { model } = mountSurvey(target, { survey: survey({ honeypot: true }), onComplete });
    const box = target.querySelector<HTMLElement>(".kv-hp")!;
    expect(box.getAttribute("aria-hidden")).toBe("true");
    const trap = box.querySelector("input")!;
    expect(trap.tabIndex).toBe(-1);
    trap.value = "http://spam.test";
    trap.dispatchEvent(new Event("input"));
    model.setValue("name", "Bot");
    const result = await model.complete();
    expect(result?.response.meta?.honeypot).toBe("http://spam.test");
  });

  it("has no honeypot unless the survey asks for one", () => {
    const target = document.createElement("div");
    mountSurvey(target, { survey: survey({}) });
    expect(target.querySelector(".kv-hp")).toBeNull();
  });

  it("asks the challenge hook for a token on submit", async () => {
    const model = createSurvey({ survey: survey({ challenge: true }), challenge: async () => "token-1" });
    model.setValue("name", "Ana");
    expect((await model.complete())?.response.meta?.challenge).toBe("token-1");
    const failing = createSurvey({ survey: survey({ challenge: true }), challenge: async () => Promise.reject(new Error("No CAPTCHA")) });
    expect(await failing.complete()).toBeNull();
    expect(failing.snapshot.submitError).toBe("No CAPTCHA");
  });

  it("submits once while the challenge is being solved", async () => {
    let solve: (token: string) => void = () => {};
    const onComplete = vi.fn();
    const model = createSurvey({ survey: survey({ challenge: true }), onComplete, challenge: () => new Promise<string>((r) => (solve = r)) });
    const first = model.complete();
    expect(model.snapshot.status).toBe("submitting");
    expect(await model.complete()).toBeNull();
    solve("token-1");
    expect((await first)?.response.meta?.challenge).toBe("token-1");
    expect(onComplete).toHaveBeenCalledOnce();
  });

  it("keeps the time limit running when the challenge fails", async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      const onComplete = vi.fn();
      const timed = { ...survey({ challenge: true }), settings: { antiSpam: { challenge: true }, quiz: { timeLimit: 60 } } };
      const model = createSurvey({
        survey: timed,
        onComplete,
        challenge: async () => (++calls === 1 ? Promise.reject(new Error("No CAPTCHA")) : "token-2"),
      });
      expect(await model.complete()).toBeNull();
      expect(model.snapshot.status).toBe("running");
      await vi.advanceTimersByTimeAsync(61_000);
      expect(onComplete).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});
