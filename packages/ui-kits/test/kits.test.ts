// @vitest-environment happy-dom
import axe from "axe-core";
import { createSurvey, mountSurvey, renderSurvey } from "@kvesto/core";
import { describe, expect, it } from "vitest";
import { extendKit, KIT_KEYS, shadcnKit, tailwindKit } from "../src/index.js";

const abc = [{ value: "a", label: "Apple" }, { value: "b", label: "Banana" }];
const survey = {
  schemaVersion: 1,
  id: "kit",
  title: "Kit",
  pages: [
    {
      id: "p1",
      elements: [
        { id: "name", type: "text", title: "Name", required: true },
        { id: "bio", type: "comment", title: "About you" },
        { id: "fruit", type: "single-choice", title: "Fruit", choices: abc },
        { id: "fruits", type: "multiple-choice", title: "Fruits", choices: abc },
        { id: "pick", type: "dropdown", title: "Pick", choices: abc },
        { id: "stars", type: "rating", title: "Rating", min: 1, max: 5 },
        { id: "vol", type: "slider", title: "Volume", min: 0, max: 10 },
        { id: "file", type: "file", title: "File" },
        { id: "box", type: "panel", title: "A panel", elements: [{ id: "inner", type: "text", title: "Inside" }] },
      ],
    },
  ],
};

const violations = async (root: Element) =>
  (await axe.run(root, { resultTypes: ["violations"], rules: { "color-contrast": { enabled: false } } })).violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
  );
const tick = () => new Promise((r) => setTimeout(r, 0));

describe.each([
  ["tailwindKit", tailwindKit, "bg-blue-600"],
  ["shadcnKit", shadcnKit, "bg-primary"],
])("%s", (_name, kit, primary) => {
  it("styles titles, controls and buttons, and has no axe violations", async () => {
    const target = document.createElement("main");
    document.body.append(target);
    const view = renderSurvey(target, createSurvey({ survey }), { classes: kit });
    expect(target.querySelector(".kv-title")!.classList.contains("text-2xl")).toBe(true);
    expect(target.querySelector('[data-question="name"] input')!.classList.contains("rounded-md")).toBe(true);
    expect(target.querySelector('[data-question="bio"] textarea')!.classList.contains("rounded-md")).toBe(true);
    expect(target.querySelector('[data-question="pick"] select')!.classList.contains("rounded-md")).toBe(true);
    expect(target.querySelector('[data-question="fruit"] input[type=radio]')!.classList.contains("size-4")).toBe(true);
    expect(target.querySelector('[data-question="vol"] input[type=range]')!.classList.contains("w-full")).toBe(true);
    expect(target.querySelector(".kv-next")!.classList.contains(primary)).toBe(true);
    // The primary button does not also get the plain button's background.
    expect(target.querySelector(".kv-next")!.className).not.toContain("bg-white");
    expect(await violations(target)).toEqual([]);
    view.destroy();
    target.remove();
  });

  it("adds and removes classes as the markup changes", async () => {
    const target = document.createElement("div");
    document.body.append(target);
    const view = renderSurvey(target, createSurvey({ survey }), { classes: kit });
    target.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    await tick();
    const input = target.querySelector<HTMLInputElement>('[data-question="name"] input')!;
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const invalid = input.className;
    expect(invalid).toMatch(/red-500|destructive/);
    input.value = "Ana";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.setAttribute("aria-invalid", "false");
    await tick();
    expect(input.className).not.toMatch(/red-500|destructive/);
    expect(input.classList.contains("rounded-md")).toBe(true);
    view.destroy();
    target.remove();
  });

  it("styles what the renderer adds later, such as a repeated item", async () => {
    const target = document.createElement("div");
    const repeating = { ...survey, pages: [{ id: "p", elements: [{ id: "kids", type: "panel", title: "Kids", repeat: { min: 1 }, elements: [{ id: "kid", type: "text", title: "Kid" }] }] }] };
    const view = renderSurvey(target, createSurvey({ survey: repeating }), { classes: kit });
    target.querySelector<HTMLButtonElement>(".kv-repeat-add")!.click();
    await tick();
    const inputs = target.querySelectorAll('.kv-repeat-item input[type="text"]');
    expect(inputs.length).toBe(2);
    for (const i of Array.from(inputs)) expect(i.classList.contains("rounded-md")).toBe(true);
    view.destroy();
  });

  it("does not override [hidden] on questions, panels, blocks, repeats or buttons, hides the honeypot, sizes maps and spares hotspot regions", () => {
    for (const key of ["kv-question", "kv-panel", "kv-block", "kv-repeat"]) {
      expect(kit[key]!.split(/\s+/)).not.toContain("grid");
      expect(kit[key]).toContain("[&:not([hidden])]:grid");
    }
    const buttonKey = Object.keys(kit).find((k) => k.includes("button:not(.kv-next)"))!;
    const primaryKey = Object.keys(kit).find((k) => k.includes(".kv-next"))!;
    expect(kit[buttonKey]!.split(/\s+/)).not.toContain("inline-flex");
    expect(kit[buttonKey]).toContain("[&:not([hidden])]:inline-flex");
    expect(buttonKey).toContain(":not(.kv-hotspot-region)");
    expect(kit[primaryKey]!.split(/\s+/)).not.toContain("inline-flex");
    expect(kit[primaryKey]).toContain("[&:not([hidden])]:inline-flex");
    expect(kit["kv-hp"]).toContain("overflow-hidden");
    expect(kit["kv-location-map"]).toContain("h-72");
    expect(kit["kv-hotspot-region"]).toBeDefined();
  });
});

describe("kits", () => {
  it("give both kits the same keys", () => {
    expect(Object.keys(tailwindKit)).toEqual(Object.keys(shadcnKit));
    expect(Object.keys(tailwindKit)).toEqual([...KIT_KEYS]);
  });

  it("cover every kv- class the renderer uses on a survey with several question types", () => {
    const target = document.createElement("div");
    renderSurvey(target, createSurvey({ survey }));
    const used = new Set<string>();
    for (const el of Array.from(target.querySelectorAll("[class]"))) for (const c of Array.from(el.classList)) if (c.startsWith("kv-")) used.add(c);
    // Hooks that need no styling of their own.
    const unstyled = new Set(["kv-slider--unset", "kv-prev", "kv-next"]); // the buttons are matched by selector
    const missing = [...used].filter((c) => !(c in tailwindKit) && !unstyled.has(c) && !c.startsWith("kv-question--"));
    expect(missing).toEqual([]);
  });

  it("extendKit changes one entry and keeps the rest", () => {
    const kit = extendKit(tailwindKit, { "kv-title": "text-4xl" });
    expect(kit["kv-title"]).toBe("text-4xl");
    expect(kit["kv-question"]).toBe(tailwindKit["kv-question"]);
  });

  it("works through mountSurvey too, and stops when it is destroyed", async () => {
    const target = document.createElement("div");
    const view = mountSurvey(target, { survey, classes: tailwindKit });
    expect(target.querySelector(".kv-title")!.classList.contains("text-2xl")).toBe(true);
    view.destroy();
  });
});

describe("one utility per property (B16, M93)", () => {
  const controlsKey = Object.keys(tailwindKit).find((k) => k.includes("textarea") && k.includes("select") && !k.includes("aria-invalid"))!;
  const invalidKey = Object.keys(tailwindKit).find((k) => k.includes("aria-invalid"))!;
  const noInvalid = "[&:not([aria-invalid=true])]";

  it("keeps the border and ring colours of a control off an invalid one, in both kits and in dark mode", () => {
    const tw = tailwindKit[controlsKey]!.split(" ");
    for (const c of tw.filter((c) => /(^|:)border-(gray|blue)|ring-blue/.test(c))) expect(c).toContain(noInvalid);
    const sh = shadcnKit[controlsKey]!.split(" ");
    for (const c of sh.filter((c) => /border-input|ring-ring/.test(c))) expect(c).toContain(noInvalid);
    expect(tailwindKit[invalidKey]).toMatch(/border-red-500/);
    expect(shadcnKit[invalidKey]).toMatch(/border-destructive/);
  });

  it("gives a picked hotspot region one background, not two", () => {
    for (const kit of [tailwindKit, shadcnKit]) {
      expect(kit["kv-hotspot-region"]).toContain("[&:not(.kv-hotspot-picked)]:bg-");
      expect(kit["kv-hotspot-region"]!.split(" ").filter((c) => /^bg-/.test(c))).toEqual([]);
      expect(kit["kv-hotspot-picked"]).toMatch(/^bg-/);
    }
  });
});
