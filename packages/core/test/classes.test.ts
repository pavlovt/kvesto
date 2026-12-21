// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { applyClassMap, createSurvey, renderSurvey } from "../src/index.js";

const tick = () => new Promise((r) => setTimeout(r, 0));
const survey = { schemaVersion: 1, id: "c", title: "Classes", pages: [{ id: "p", elements: [{ id: "name", type: "text", title: "Name", required: true }] }] };

describe("class maps", () => {
  it("adds classes by kv- class name and by selector, to what is there and to what is added later", async () => {
    const root = document.createElement("div");
    root.className = "kv-survey";
    root.innerHTML = `<h1 class="kv-title">T</h1><input type="text">`;
    const stop = applyClassMap(root, { "kv-survey": "grid", "kv-title": "text-xl bold", "input[type=text]": "rounded" });
    expect(root.className).toBe("kv-survey grid");
    expect(root.querySelector("h1")!.className).toBe("kv-title text-xl bold");
    expect(root.querySelector("input")!.className).toBe("rounded");
    const later = document.createElement("p");
    later.innerHTML = `<span class="kv-title">x</span>`;
    root.append(later);
    await tick();
    expect(later.querySelector("span")!.classList.contains("text-xl")).toBe(true);
    stop();
    const after = document.createElement("h2");
    after.className = "kv-title";
    root.append(after);
    await tick();
    expect(after.className).toBe("kv-title");
  });

  it("ignores a class named like something on Object.prototype", () => {
    const root = document.createElement("div");
    root.className = "kv-survey constructor toString";
    expect(() => applyClassMap(root, { "kv-survey": "grid" })).not.toThrow();
    expect(root.className).toBe("kv-survey constructor toString grid");
  });

  it("takes a class away when its kv- class goes, and leaves classes it did not add alone", async () => {
    const root = document.createElement("div");
    const el = document.createElement("div");
    el.className = "kv-question kv-error mine";
    root.append(el);
    applyClassMap(root, { "kv-question": "grid", "kv-error": "text-red-600" });
    expect(el.classList.contains("text-red-600")).toBe(true);
    el.classList.remove("kv-error");
    await tick();
    expect(el.className).toBe("kv-question mine grid");
  });

  it("is applied by the renderer's classes option and removed when the view is destroyed", async () => {
    const target = document.createElement("div");
    const view = renderSurvey(target, createSurvey({ survey }), { classes: { "kv-title": "big", "input[type=text]": "field" } });
    expect(target.querySelector(".kv-title")!.classList.contains("big")).toBe(true);
    expect(target.querySelector("input")!.classList.contains("field")).toBe(true);
    view.destroy();
    expect(target.querySelector(".kv-title")).toBeNull();
  });
});
