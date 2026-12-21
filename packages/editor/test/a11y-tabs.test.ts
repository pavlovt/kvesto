import { flushSync } from "svelte";
import { afterEach, describe, expect, it } from "vitest";
import { mountEditor } from "../src/lib/index.js";

let cleanup: (() => void) | undefined;
afterEach(() => cleanup?.());

function mount() {
  const target = document.createElement("main");
  document.body.append(target);
  const editor = mountEditor(target, { preview: false });
  flushSync();
  cleanup = () => {
    editor.destroy();
    target.remove();
  };
  return target;
}
const tabs = (root: Element) => [...root.querySelectorAll<HTMLButtonElement>('.kv-editor-tabs [role="tab"]')];
const press = (el: Element, key: string) => {
  el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  flushSync();
};

describe("editor tabs accessibility", () => {
  it("links every tab to the tab panel and the panel back to the selected tab", () => {
    const root = mount();
    for (const tab of tabs(root)) {
      tab.click();
      flushSync();
      const panelId = tab.getAttribute("aria-controls");
      expect(panelId).toBeTruthy();
      const panel = root.querySelector(`#${CSS.escape(panelId!)}`)!;
      expect(panel.getAttribute("role")).toBe("tabpanel");
      expect(panel.getAttribute("aria-labelledby")).toBe(tab.id);
      expect(tab.id).toBeTruthy();
    }
  });

  it("uses a roving tabindex: only the selected tab is in the tab order", () => {
    const root = mount();
    tabs(root)[3].click();
    flushSync();
    expect(tabs(root).map((t) => t.tabIndex)).toEqual(tabs(root).map((_, i) => (i === 3 ? 0 : -1)));
  });

  it("moves and selects with the arrow keys, Home and End", async () => {
    const root = mount();
    const list = root.querySelector(".kv-editor-tabs")!;
    const selected = () => tabs(root).findIndex((t) => t.getAttribute("aria-selected") === "true");
    const last = tabs(root).length - 1;
    tabs(root)[0].focus();
    press(tabs(root)[0], "ArrowRight");
    expect(selected()).toBe(1);
    await new Promise((r) => setTimeout(r));
    expect(document.activeElement).toBe(tabs(root)[1]);
    press(tabs(root)[1], "ArrowLeft");
    expect(selected()).toBe(0);
    press(tabs(root)[0], "ArrowLeft");
    expect(selected()).toBe(last);
    press(tabs(root)[last], "ArrowRight");
    expect(selected()).toBe(0);
    press(list.querySelector('[role="tab"]')!, "End");
    expect(selected()).toBe(last);
    press(tabs(root)[last], "Home");
    expect(selected()).toBe(0);
  });
});

describe("theme panel labels", () => {
  it("gives every control exactly one label, and no label wraps two controls", () => {
    const root = mount();
    tabs(root).find((t) => t.textContent === "Theme")!.click();
    flushSync();
    const panel = root.querySelector(".kv-theme")!;
    const controls = [...panel.querySelectorAll<HTMLElement>("input, select, textarea")];
    expect(controls.length).toBeGreaterThan(10);
    for (const c of controls) {
      const labels = c.labels ? c.labels.length : 0;
      const named = labels + (c.getAttribute("aria-label") ? 1 : 0);
      expect(named, c.outerHTML).toBe(1);
    }
    for (const label of panel.querySelectorAll("label")) {
      expect(label.querySelectorAll("input, select, textarea").length, label.outerHTML).toBeLessThanOrEqual(1);
    }
  });
});
