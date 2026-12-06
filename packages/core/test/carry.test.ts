import { describe, expect, it } from "vitest";
import { SurveySchema, createSurvey, validateAnswers, type Survey } from "../src/index.js";

const survey = (elements: unknown[]): Survey => SurveySchema.parse({ schemaVersion: 1, id: "s", title: "S", pages: [{ id: "p", elements }] });
const brands = {
  id: "brands", type: "multiple-choice", title: "Which brands do you know?",
  choices: [{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }, { value: "c", label: "Gamma" }],
};
const carry = (filter?: string, extra: Record<string, unknown> = {}) =>
  survey([brands, { id: "fav", type: "single-choice", title: "Favourite?", choicesFrom: { question: "brands", ...(filter ? { filter } : {}) }, ...extra }]);

const shown = (model: ReturnType<typeof createSurvey>, id: string) => {
  const q = model.survey.pages[0]!.elements.find((e) => e.id === id) as { choices: { value: string }[] };
  const hidden = model.snapshot.logic.choiceStates[id]?.choices?.hidden;
  return q.choices.map((c) => c.value).filter((v) => !hidden?.has(v));
};
const offered = (s: Survey, answers: Record<string, unknown>) => shown(createSurvey({ survey: s, initialAnswers: answers as never }), "fav");
const issues = (s: Survey, answers: Record<string, unknown>) => validateAnswers(s, answers as never).issues.map((i) => i.questionId);

describe("choice carry-forward", () => {
  it("offers what the source picked, by default", () => {
    const s = carry();
    expect(offered(s, { brands: ["a", "c"] })).toEqual(["a", "c"]);
    expect(offered(s, { brands: ["b"] })).toEqual(["b"]);
    expect(offered(s, {})).toEqual([]);
  });

  it("offers what the source did not pick, or everything", () => {
    expect(offered(carry("unselected"), { brands: ["a"] })).toEqual(["b", "c"]);
    expect(offered(carry("unselected"), {})).toEqual(["a", "b", "c"]);
    expect(offered(carry("all"), { brands: ["a"] })).toEqual(["a", "b", "c"]);
  });

  it("keeps the labels and the order of the source, and ignores its conditions and flags", () => {
    const s = survey([
      { ...brands, choices: [{ value: "a", label: "Alpha", score: 3 }, { value: "none", label: "None", exclusive: true }, { value: "c", label: "Gamma" }] },
      { id: "fav", type: "multiple-choice", title: "F", choicesFrom: { question: "brands", filter: "all" } },
    ]);
    const fav = createSurvey({ survey: s }).survey.pages[0]!.elements[1] as { choices: { value: string; label: string; exclusive?: boolean; score?: number }[] };
    expect(fav.choices).toEqual([{ value: "a", label: "Alpha" }, { value: "none", label: "None" }, { value: "c", label: "Gamma" }]);
  });

  it("takes the rows of a matrix, answered or not", () => {
    const s = survey([
      { id: "m", type: "matrix", title: "Rate", rows: [{ value: "r1", label: "One" }, { value: "r2", label: "Two" }], columns: [{ value: "good", label: "Good" }] },
      { id: "fav", type: "single-choice", title: "F", choicesFrom: { question: "m", filter: "selected" } },
    ]);
    expect(offered(s, { m: { r2: "good" } })).toEqual(["r2"]);
    expect(offered(s, {})).toEqual([]);
    const unselected = survey([...s.pages[0]!.elements.slice(0, 1), { id: "fav", type: "single-choice", title: "F", choicesFrom: { question: "m", filter: "unselected" } }]);
    expect(offered(unselected, { m: { r2: "good" } })).toEqual(["r1"]);
  });

  it("works from a ranking and from a single-choice or dropdown question", () => {
    const base = { choices: [{ value: "a", label: "A" }, { value: "b", label: "B" }] };
    for (const type of ["ranking", "single-choice", "dropdown"]) {
      const s = survey([{ id: "src", type, title: "S", ...base }, { id: "fav", type: "dropdown", title: "F", choicesFrom: { question: "src" } }]);
      expect(offered(s, { src: type === "ranking" ? ["b", "a"] : "b" })).toEqual(type === "ranking" ? ["a", "b"] : ["b"]);
    }
  });

  it("offers nothing from a hidden source (its answer is dropped), and everything as unselected", () => {
    const s = survey([
      { id: "gate", type: "boolean", title: "G" },
      { ...brands, visibleIf: { question: "gate", op: "eq", value: true } },
      { id: "fav", type: "single-choice", title: "F", choicesFrom: { question: "brands" } },
      { id: "rest", type: "single-choice", title: "R", choicesFrom: { question: "brands", filter: "unselected" } },
    ]);
    const model = createSurvey({ survey: s, initialAnswers: { gate: false, brands: ["a"] } });
    expect(shown(model, "fav")).toEqual([]);
    expect(shown(model, "rest")).toEqual(["a", "b", "c"]);
  });

  it("refuses an answer that is not offered, in the runner and on the server's check", () => {
    const s = carry();
    expect(issues(s, { brands: ["a"], fav: "a" })).toEqual([]);
    expect(issues(s, { brands: ["a"], fav: "b" })).toEqual(["fav"]);
    expect(issues(s, { fav: "b" })).toEqual(["fav"]);
    const model = createSurvey({ survey: s });
    model.setValue("brands", ["a", "b"]);
    model.setValue("fav", "b");
    model.setValue("brands", ["a"]);
    expect(model.snapshot.logic.answers.fav).toBeUndefined();
  });

  it("is checked by the schema", () => {
    const parse = (elements: unknown[]) => SurveySchema.safeParse({ schemaVersion: 1, id: "s", title: "S", pages: [{ id: "p", elements }] });
    const message = (elements: unknown[]) => parse(elements).error?.issues[0]?.message;
    expect(message([{ id: "fav", type: "single-choice", title: "F", choicesFrom: { question: "brands" } }, brands])).toMatch(/not an earlier question/);
    expect(message([{ id: "t", type: "text", title: "T" }, { id: "fav", type: "single-choice", title: "F", choicesFrom: { question: "t" } }])).toMatch(/not a choice/);
    expect(message([brands, { id: "fav", type: "single-choice", title: "F", choices: [{ value: "x", label: "X" }], choicesFrom: { question: "brands" } }])).toMatch(/Leave choices out/);
    expect(message([{ id: "fav", type: "single-choice", title: "F" }])).toMatch(/at least one choice/);
    expect(parse([brands, { id: "fav", type: "single-choice", title: "F", choicesFrom: { question: "brands", filter: "unselected" } }]).success).toBe(true);
  });

  it("chains: a carried question can be the source of another", () => {
    const s = survey([brands, { id: "fav", type: "multiple-choice", title: "F", choicesFrom: { question: "brands" } }, { id: "best", type: "single-choice", title: "B", choicesFrom: { question: "fav" } }]);
    const model = createSurvey({ survey: s, initialAnswers: { brands: ["a", "b", "c"], fav: ["b", "c"] } });
    expect(shown(model, "best")).toEqual(["b", "c"]);
  });
});
