// @vitest-environment happy-dom
import { get } from "svelte/store";
import { describe, expect, it, vi } from "vitest";
import { survey, surveyStore } from "../src/index.js";

const definition = { schemaVersion: 1, id: "s", title: "Svelte", pages: [{ id: "p", elements: [{ id: "name", type: "text", title: "Name" }] }] };
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("@kvesto/svelte", () => {
  it("the survey action renders the survey, applies render options and calls oncomplete", async () => {
    const node = document.createElement("div");
    const oncomplete = vi.fn();
    const action = survey(node, { survey: definition, render: { theme: "dark", classes: { "kv-title": "big" } }, oncomplete });
    expect(node.querySelector(".kv-title")!.textContent).toBe("Svelte");
    expect(node.querySelector("form")!.getAttribute("data-kv-theme")).toBe("dark");
    expect(node.querySelector(".kv-title")!.classList.contains("big")).toBe(true);
    node.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    await tick();
    expect(oncomplete).toHaveBeenCalledOnce();
    action.destroy();
    expect(node.querySelector("form")).toBeNull();
  });

  it("renders again when the theme changes, and not when nothing it depends on does", () => {
    const node = document.createElement("div");
    const action = survey(node, { survey: definition, render: { theme: "light" } });
    const first = node.querySelector("form");
    action.update({ survey: definition, render: { theme: "light" } });
    expect(node.querySelector("form")).toBe(first);
    action.update({ survey: definition, render: { theme: "dark" } });
    expect(node.querySelector("form")).not.toBe(first);
    expect(node.querySelector("form")!.getAttribute("data-kv-theme")).toBe("dark");
    action.destroy();
  });

  it("stops the time limit of the models it replaces or destroys", async () => {
    vi.useFakeTimers();
    try {
      const timed = { ...definition, settings: { quiz: { timeLimit: 60 } } };
      const oncomplete = vi.fn();
      const node = document.createElement("div");
      const action = survey(node, { survey: timed, render: { theme: "light" }, oncomplete });
      action.update({ survey: timed, render: { theme: "dark" }, oncomplete });
      action.destroy();
      await vi.advanceTimersByTimeAsync(61_000);
      expect(oncomplete).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("takes a model made elsewhere and leaves it running", () => {
    const store = surveyStore({ survey: definition });
    const node = document.createElement("div");
    const action = survey(node, { model: store.model });
    expect(node.querySelector(".kv-title")).not.toBeNull();
    action.destroy();
    store.model.setValue("name", "Ana");
    expect(get(store).answers.name).toBe("Ana");
    store.destroy();
  });

  it("surveyStore is a store of the state that updates on every change", () => {
    const store = surveyStore({ survey: definition });
    const seen: unknown[] = [];
    const stop = store.subscribe((s) => seen.push(s.answers.name));
    store.model.setValue("name", "Ivo");
    stop();
    expect(seen).toEqual([undefined, "Ivo"]);
    expect(get(store).pageIndex).toBe(0);
    store.destroy();
  });

  it("compares theme and classes by value, and reads options and callbacks when called", async () => {
    const node = document.createElement("div");
    const first = vi.fn();
    const second = vi.fn();
    const onComplete1 = vi.fn();
    const onComplete2 = vi.fn();
    const action = survey(node, { survey: definition, render: { theme: { accent: "#123456" }, classes: { "kv-title": "big" } }, options: { onComplete: onComplete1 }, oncomplete: first });
    const form = node.querySelector("form");
    const input = node.querySelector("input")!;
    input.value = "Ana";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    action.update({ survey: definition, render: { theme: { accent: "#123456" }, classes: { "kv-title": "big" } }, options: { onComplete: onComplete2 }, oncomplete: second });
    expect(node.querySelector("form")).toBe(form);
    expect(node.querySelector("input")!.value).toBe("Ana");
    node.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    await tick();
    expect(first).not.toHaveBeenCalled();
    expect(onComplete1).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
    expect(onComplete2).toHaveBeenCalledOnce();
    action.destroy();
  });

  it("the survey action in kiosk mode starts over after a response", async () => {
    const node = document.createElement("div");
    const oncomplete = vi.fn();
    const action = survey(node, { survey: definition, render: { mode: "kiosk", kiosk: { restartSeconds: 0.02 } }, oncomplete });
    node.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    await new Promise((r) => setTimeout(r, 80));
    expect(oncomplete).toHaveBeenCalledOnce();
    expect(node.querySelector("form [data-question=name] input")).not.toBeNull();
    action.destroy();
  });
});
