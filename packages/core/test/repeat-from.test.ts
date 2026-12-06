// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { SurveySchema, createSurvey, generateResponses, mountSurvey, validateAnswers, type SurveyInput } from "../src/index.js";

const input = (repeat: Record<string, unknown> = {}): SurveyInput =>
  ({
    schemaVersion: 1,
    id: "brands",
    title: "Brands",
    pages: [
      {
        id: "p",
        elements: [
          {
            id: "brands",
            type: "multiple-choice",
            title: "Which brands do you know?",
            choices: [
              { value: "acme", label: "Acme" },
              { value: "globex", label: "Globex" },
              { value: "initech", label: "Initech" },
            ],
          },
          {
            id: "each",
            type: "panel",
            repeat: { from: "brands", itemTitle: "About {$choice}", ...repeat },
            elements: [{ id: "rate", type: "rating", title: "Rate {$choice}", min: 1, max: 5, required: true }],
          },
        ],
      },
    ],
  }) as SurveyInput;

const make = () => createSurvey({ survey: SurveySchema.parse(input()) });
const itemsOf = (m: ReturnType<typeof make>) => m.getItems("each");

describe("a panel that repeats from a choice question (M44)", () => {
  it("has one item per picked choice, in the order picked", () => {
    const m = make();
    expect(itemsOf(m)).toEqual([]);
    m.setValue("brands", ["globex", "acme"]);
    expect(itemsOf(m).map((i) => i.$choice)).toEqual(["globex", "acme"]);
  });

  it("keeps an item's answers when other choices are added or removed", () => {
    const m = make();
    m.setValue("brands", ["acme", "globex"]);
    m.setItemValue("each", 1, "rate", 4);
    m.setValue("brands", ["initech", "globex"]);
    expect(itemsOf(m)).toEqual([{ $choice: "initech" }, { $choice: "globex", rate: 4 }]);
    m.setValue("brands", ["globex"]);
    expect(itemsOf(m)).toEqual([{ $choice: "globex", rate: 4 }]);
    m.setValue("brands", ["globex", "acme"]);
    expect(itemsOf(m)[0]).toEqual({ $choice: "globex", rate: 4 });
  });

  it("cannot add or remove items by hand, and stops at max", () => {
    const m = createSurvey({ survey: SurveySchema.parse(input({ max: 2 })) });
    m.setValue("brands", ["acme", "globex", "initech"]);
    expect(itemsOf(m).map((i) => i.$choice)).toEqual(["acme", "globex"]);
    expect(m.addItem("each")).toBe(false);
    expect(m.removeItem("each", 0)).toBe(false);
  });

  it("pipes the choice's label into the item's texts", () => {
    const m = make();
    m.setValue("brands", ["globex"]);
    expect(m.text("About {$choice}", { panel: "each", index: 0 })).toBe("About Globex");
    expect(m.text("{$choice}")).toBe("");
  });

  it("validates that the items match the picked choices", () => {
    const survey = SurveySchema.parse(input());
    const ok = validateAnswers(survey, { brands: ["acme"], each: [{ $choice: "acme", rate: 5 }] }).issues;
    expect(ok).toEqual([]);
    const wrong = validateAnswers(survey, { brands: ["acme"], each: [{ $choice: "globex", rate: 5 }] }).issues;
    expect(wrong.map((i) => i.questionId)).toContain("each");
    const missing = validateAnswers(survey, { brands: ["acme", "globex"], each: [{ $choice: "acme", rate: 5 }] }).issues;
    expect(missing.map((i) => i.questionId)).toContain("each");
    const unrated = validateAnswers(survey, { brands: ["acme"], each: [{ $choice: "acme" }] }).issues;
    expect(unrated.map((i) => i.questionId)).toContain("each.0.rate");
  });

  it("is refused for a bad source, or together with count", () => {
    const bad = (repeat: Record<string, unknown>, mutate?: (d: SurveyInput) => void) => {
      const doc = input(repeat);
      mutate?.(doc);
      const r = SurveySchema.safeParse(doc);
      return r.success ? [] : r.error.issues.map((i) => i.message);
    };
    expect(bad({ from: "nope" })[0]).toMatch(/not an earlier question/);
    expect(bad({ count: "{brands}" })[0]).toMatch(/either `count` or `from`/);
    expect(bad({}, (d) => void ((d.pages[0]!.elements[0] as { type: string }).type = "text"))[0]).toMatch(/no choices/);
  });

  it("generates valid random responses", () => {
    const survey = SurveySchema.parse(input());
    const rs = generateResponses(survey, { count: 20, seed: 3 });
    expect(rs.length).toBe(20);
    for (const a of rs) expect(validateAnswers(survey, a).issues).toEqual([]);
  });

  it("shows no add or remove buttons and the choice in the item title", () => {
    const target = document.createElement("div");
    const { model } = mountSurvey(target, { survey: SurveySchema.parse(input()) });
    model.setValue("brands", ["acme", "initech"]);
    const titles = [...target.querySelectorAll(".kv-repeat-item-title")].map((e) => e.textContent);
    expect(titles).toEqual(["About Acme", "About Initech"]);
    expect([...target.querySelectorAll<HTMLElement>(".kv-repeat-add, .kv-repeat-remove")].every((b) => b.hidden)).toBe(true);
  });
});
