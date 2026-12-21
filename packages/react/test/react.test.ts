// @vitest-environment happy-dom
import { act, createElement, StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { Survey, useSurvey } from "../src/index.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const survey = { schemaVersion: 1, id: "r", title: "React", pages: [{ id: "p", elements: [{ id: "name", type: "text", title: "Name" }] }] };

describe("@kvesto/react", () => {
  it("<Survey> renders the survey and reports completion", async () => {
    const target = document.createElement("div");
    document.body.append(target);
    const onComplete = vi.fn();
    const root = createRoot(target);
    await act(async () => root.render(createElement(Survey, { survey, onComplete, theme: "dark", className: "box" })));
    expect(target.querySelector("div.box .kv-title")!.textContent).toBe("React");
    expect(target.querySelector("form")!.getAttribute("data-kv-theme")).toBe("dark");
    await act(async () => {
      target.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    });
    expect(onComplete).toHaveBeenCalledOnce();
    await act(async () => root.unmount());
    target.remove();
  });

  it("useSurvey re-renders a custom UI as answers change", async () => {
    const target = document.createElement("div");
    let set: (v: string) => void = () => {};
    function Custom() {
      const { model, state } = useSurvey({ survey });
      set = (v) => model.setValue("name", v);
      return createElement("p", null, `Hello ${String(state.answers.name ?? "")}`);
    }
    const root = createRoot(target);
    await act(async () => root.render(createElement(Custom)));
    expect(target.textContent).toBe("Hello ");
    await act(async () => set("Ana"));
    expect(target.textContent).toBe("Hello Ana");
    await act(async () => root.unmount());
  });

  it("stops the time limit of the model it replaces or unmounts", async () => {
    vi.useFakeTimers();
    try {
      const timed = { ...survey, settings: { quiz: { timeLimit: 60 } } };
      const onComplete = vi.fn();
      const target = document.createElement("div");
      const root = createRoot(target);
      await act(async () => root.render(createElement(Survey, { survey: timed, onComplete, theme: "light" })));
      await act(async () => root.render(createElement(Survey, { survey: timed, onComplete, theme: "dark" })));
      await act(async () => root.unmount());
      await act(async () => vi.advanceTimersByTimeAsync(61_000));
      expect(onComplete).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("useSurvey stops the time limit when it unmounts", async () => {
    vi.useFakeTimers();
    try {
      const timed = { ...survey, settings: { quiz: { timeLimit: 60 } } };
      const onComplete = vi.fn();
      function Custom() {
        useSurvey({ survey: timed, onComplete });
        return null;
      }
      const root = createRoot(document.createElement("div"));
      await act(async () => root.render(createElement(Custom)));
      await act(async () => root.unmount());
      await act(async () => vi.advanceTimersByTimeAsync(61_000));
      expect(onComplete).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("useSurvey keeps a working model under StrictMode", async () => {
    vi.useFakeTimers();
    try {
      const timed = { ...survey, settings: { quiz: { timeLimit: 60 } } };
      const onComplete = vi.fn();
      let live: ReturnType<typeof useSurvey>["model"] | undefined;
      function Custom() {
        const { model, state } = useSurvey({ survey: timed, onComplete });
        live = model;
        return createElement("p", null, state.status);
      }
      const target = document.createElement("div");
      const root = createRoot(target);
      await act(async () => root.render(createElement(StrictMode, null, createElement(Custom))));
      await act(async () => vi.advanceTimersByTimeAsync(1_000));
      await act(async () => live!.setValue("name", "Ana"));
      expect(onComplete).not.toHaveBeenCalled();
      // The model on screen still runs its time limit.
      await act(async () => vi.advanceTimersByTimeAsync(60_000));
      expect(target.textContent).toBe("completed");
      await act(async () => root.unmount());
    } finally {
      vi.useRealTimers();
    }
  });

  it("rebuilds when the survey changes", async () => {
    const target = document.createElement("div");
    let swap: () => void = () => {};
    function App() {
      const [s, setS] = useState<object>(survey);
      swap = () => setS({ ...survey, title: "Second" });
      return createElement(Survey, { survey: s });
    }
    const root = createRoot(target);
    await act(async () => root.render(createElement(App)));
    await act(async () => swap());
    expect(target.querySelector(".kv-title")!.textContent).toBe("Second");
    await act(async () => root.unmount());
  });

  it("forwards classes and other render/model options without leaking them onto the wrapper div", async () => {
    const target = document.createElement("div");
    const root = createRoot(target);
    await act(async () => root.render(createElement(Survey, { survey, classes: { "kv-title": "custom-title" }, seed: "s1" })));
    const wrapper = target.firstElementChild as HTMLDivElement;
    expect(wrapper.getAttribute("classes")).toBeNull();
    expect(wrapper.getAttribute("seed")).toBeNull();
    expect(target.querySelector(".kv-title")!.classList.contains("custom-title")).toBe(true);
    await act(async () => root.unmount());
  });

  it("calls the latest callbacks, not the ones of the first render", async () => {
    const target = document.createElement("div");
    const root = createRoot(target);
    const first = vi.fn();
    const second = vi.fn();
    await act(async () => root.render(createElement(Survey, { survey, onComplete: first })));
    await act(async () => root.render(createElement(Survey, { survey, onComplete: second })));
    await act(async () => {
      target.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
    await act(async () => root.unmount());

    const hookFirst = vi.fn();
    const hookSecond = vi.fn();
    let live: ReturnType<typeof useSurvey>["model"] | undefined;
    function Custom({ cb }: { cb: () => void }) {
      live = useSurvey({ survey, onComplete: cb }).model;
      return null;
    }
    const root2 = createRoot(document.createElement("div"));
    await act(async () => root2.render(createElement(Custom, { cb: hookFirst })));
    await act(async () => root2.render(createElement(Custom, { cb: hookSecond })));
    await act(async () => {
      live!.complete();
    });
    expect(hookFirst).not.toHaveBeenCalled();
    expect(hookSecond).toHaveBeenCalledOnce();
    await act(async () => root2.unmount());
  });

  it("<Survey> in kiosk mode starts over after a response", async () => {
    const target = document.createElement("div");
    document.body.append(target);
    const onComplete = vi.fn();
    const root = createRoot(target);
    await act(async () => root.render(createElement(Survey, { survey, onComplete, mode: "kiosk", kiosk: { restartSeconds: 0.02 } })));
    await act(async () => {
      target.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    });
    expect(onComplete).toHaveBeenCalledOnce();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 80));
    });
    expect(target.querySelector("form [data-question=name] input")).not.toBeNull();
    await act(async () => root.unmount());
    target.remove();
  });
});
