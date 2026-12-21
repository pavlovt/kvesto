// @vitest-environment happy-dom
import { createApp, defineComponent, h, nextTick, ref } from "vue";
import { describe, expect, it, vi } from "vitest";
import { Survey, useSurvey } from "../src/index.js";

const survey = { schemaVersion: 1, id: "v", title: "Vue", pages: [{ id: "p", elements: [{ id: "name", type: "text", title: "Name" }] }] };

describe("@kvesto/vue", () => {
  it("<Survey> renders the survey, applies render options and emits complete", async () => {
    const target = document.createElement("div");
    document.body.append(target);
    const onComplete = vi.fn();
    const app = createApp({ render: () => h(Survey, { survey, render: { theme: "dark" }, onComplete }) });
    app.mount(target);
    await nextTick();
    expect(target.querySelector(".kv-title")!.textContent).toBe("Vue");
    expect(target.querySelector("form")!.getAttribute("data-kv-theme")).toBe("dark");
    target.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    await new Promise((r) => setTimeout(r, 0));
    expect(onComplete).toHaveBeenCalledOnce();
    app.unmount();
  });

  it("stops the time limit of the models it replaces or unmounts", async () => {
    vi.useFakeTimers();
    try {
      const timed = { ...survey, settings: { quiz: { timeLimit: 60 } } };
      const onComplete = vi.fn();
      const theme = ref<"light" | "dark">("light");
      const app = createApp({ render: () => h(Survey, { survey: timed, render: { theme: theme.value }, onComplete }) });
      app.mount(document.createElement("div"));
      await nextTick();
      theme.value = "dark";
      await nextTick();
      app.unmount();
      const Custom = defineComponent({
        setup() {
          useSurvey({ survey: timed, onComplete });
          return () => h("p");
        },
      });
      const custom = createApp(Custom);
      custom.mount(document.createElement("div"));
      custom.unmount();
      await vi.advanceTimersByTimeAsync(61_000);
      expect(onComplete).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("useSurvey keeps a custom UI up to date", async () => {
    const target = document.createElement("div");
    let set: (v: string) => void = () => {};
    const Custom = defineComponent({
      setup() {
        const { model, state } = useSurvey({ survey });
        set = (v) => model.setValue("name", v);
        return () => h("p", `Hello ${String(state.value.answers.name ?? "")}`);
      },
    });
    const app = createApp(Custom);
    app.mount(target);
    set("Ana");
    await nextTick();
    expect(target.textContent).toBe("Hello Ana");
    app.unmount();
  });

  it("rebuilds when the survey changes", async () => {
    const target = document.createElement("div");
    const current = ref<object>(survey);
    const app = createApp({ render: () => h(Survey, { survey: current.value }) });
    app.mount(target);
    await nextTick();
    current.value = { ...survey, title: "Second" };
    await nextTick();
    expect(target.querySelector(".kv-title")!.textContent).toBe("Second");
    app.unmount();
  });

  it("a new inline render or options object with the same values does not remount the form or empty it", async () => {
    const target = document.createElement("div");
    const tick = ref(0);
    const app = createApp({
      render: () => h(Survey, { survey, options: { locale: "en", n: tick.value } as never, render: { theme: { accent: "#123456" }, classes: { "kv-title": "big" } } }),
    });
    app.mount(target);
    await nextTick();
    const form = target.querySelector("form")!;
    const input = target.querySelector("input")!;
    input.value = "Ana";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    tick.value++;
    await nextTick();
    expect(target.querySelector("form")).toBe(form);
    expect(target.querySelector("input")!.value).toBe("Ana");
    app.unmount();
  });

  it("<Survey> with render.mode kiosk starts over after a response", async () => {
    const target = document.createElement("div");
    document.body.append(target);
    const onComplete = vi.fn();
    const app = createApp({ render: () => h(Survey, { survey, render: { mode: "kiosk", kiosk: { restartSeconds: 0.02 } }, onComplete }) });
    app.mount(target);
    await nextTick();
    target.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    await new Promise((r) => setTimeout(r, 80));
    expect(onComplete).toHaveBeenCalledOnce();
    expect(target.querySelector("form [data-question=name] input")).not.toBeNull();
    app.unmount();
  });
});
