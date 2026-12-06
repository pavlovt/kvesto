import { describe, expect, it } from "vitest";
import { SurveySchema, generateResponses, resolveLogic, validateAnswers, type Survey } from "../src/index.js";
import { advancedSurvey, feedbackSurvey, panelSurvey, repeatSurvey } from "./fixtures.js";

/** One question of nearly every type, with logic and rules the answers must respect. */
const everything = (): Survey =>
  SurveySchema.parse({
    schemaVersion: 1,
    id: "all",
    title: "All",
    pages: [
      {
        id: "p1",
        elements: [
          { id: "name", type: "text", title: "Name", required: true, validators: [{ type: "length", min: 3, max: 12 }] },
          { id: "mail", type: "text", inputType: "email", title: "Mail", required: true },
          { id: "age", type: "text", inputType: "number", title: "Age", validators: [{ type: "range", min: 18, max: 65 }] },
          { id: "born", type: "text", inputType: "date", title: "Born" },
          { id: "at", type: "text", inputType: "time", title: "At" },
          { id: "phone", type: "text", inputType: "phone", title: "Phone" },
          { id: "code", type: "text", title: "Code", mask: { type: "pattern", pattern: "99-aa" } },
          { id: "amount", type: "text", title: "Amount", mask: { type: "currency", currency: "EUR", decimals: 2 } },
          { id: "one", type: "single-choice", title: "One", required: true, choices: [{ value: "a", label: "A" }, { value: "b", label: "B" }] },
          { id: "many", type: "multiple-choice", title: "Many", choices: [{ value: "x", label: "X" }, { value: "y", label: "Y" }, { value: "none", label: "None", exclusive: true }] },
          { id: "rate", type: "rating", title: "Rate", min: 1, max: 5 },
          { id: "slide", type: "slider", title: "Slide", min: 0, max: 10, step: 2 },
          { id: "yes", type: "boolean", title: "Yes?" },
          { id: "agree", type: "boolean", title: "Agree", consent: true },
          { id: "m", type: "matrix", title: "M", rows: [{ value: "r", label: "R" }], columns: [{ value: "c", label: "C" }, { value: "d", label: "D" }] },
          { id: "rank", type: "ranking", title: "Rank", choices: [{ value: "1", label: "1" }, { value: "2", label: "2" }, { value: "3", label: "3" }] },
          { id: "tags", type: "tags", title: "Tags", choices: [{ value: "t", label: "T" }] },
          { id: "grid", type: "grid", title: "Grid", addRows: true, minRows: 1, columns: [{ value: "n", label: "N", cellType: "number" }, { value: "d", label: "D", cellType: "dropdown", choices: [{ value: "k", label: "K" }] }] },
          { id: "parts", type: "multi-text", title: "Parts", items: [{ value: "a", label: "A" }] },
          { id: "file", type: "file", title: "File" },
        ],
      },
      {
        id: "p2",
        visibleIf: { question: "one", op: "eq", value: "a" },
        elements: [
          { id: "only-a", type: "text", title: "Only A", required: true },
          { id: "kids", type: "panel", title: "Kids", repeat: { min: 1, max: 4 }, elements: [{ id: "kid", type: "text", title: "Kid", required: true }] },
        ],
      },
    ],
  });

const surveys: [string, Survey][] = [
  ["feedback", SurveySchema.parse(feedbackSurvey)],
  ["advanced", SurveySchema.parse(advancedSurvey)],
  ["panels", SurveySchema.parse(panelSurvey)],
  ["repeats", SurveySchema.parse(repeatSurvey)],
  ["every type", everything()],
];

describe("generateResponses", () => {
  for (const [name, survey] of surveys) {
    it(`makes responses the validator accepts: ${name}`, () => {
      const made = generateResponses(survey, { count: 40, seed: name });
      expect(made.length).toBeGreaterThan(30);
      for (const answers of made) expect(validateAnswers(survey, answers).issues).toEqual([]);
    });
  }

  it("is repeatable for a seed, and differs between seeds", () => {
    const s = everything();
    expect(generateResponses(s, { count: 5, seed: "a" })).toEqual(generateResponses(s, { count: 5, seed: "a" }));
    expect(generateResponses(s, { count: 5, seed: "a" })).not.toEqual(generateResponses(s, { count: 5, seed: "b" }));
  });

  it("follows the logic: answers only where the question is shown", () => {
    const s = everything();
    const made = generateResponses(s, { count: 60, seed: "logic" });
    const a = made.filter((r) => r.one === "a");
    const b = made.filter((r) => r.one === "b");
    expect(a.length).toBeGreaterThan(5);
    expect(b.length).toBeGreaterThan(5);
    for (const r of a) expect(r["only-a"]).toBeTruthy();
    for (const r of b) expect(r["only-a"] === undefined && r.kids === undefined).toBe(true);
    for (const r of made) expect(resolveLogic(s, r).visibleQuestions.has("name")).toBe(true);
  });

  it("respects ranges, lengths and masks", () => {
    for (const r of generateResponses(everything(), { count: 40, seed: "rules" })) {
      expect(String(r.name).length).toBeGreaterThanOrEqual(3);
      expect(String(r.name).length).toBeLessThanOrEqual(12);
      if (r.age !== undefined) expect(Number(r.age)).toBeGreaterThanOrEqual(18);
      expect(r.code).toMatch(/^\d\d[a-z]{2}$/);
    }
  });
});
