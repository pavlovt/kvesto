import { describe, expect, it } from "vitest";
import { findUnknownKeys } from "../src/index.js";

const survey = (...elements: unknown[]) => ({ schemaVersion: 1, id: "a", title: "A", pages: [{ id: "p1", elements }] });
const text = (extra: Record<string, unknown>) => ({ id: "q1", type: "text", title: "Q", ...extra });
/** The unknown keys as `path: suggestion` (or `path:` without one). */
const found = (doc: unknown) => findUnknownKeys(doc).map((k) => `${k.path.join(".")}: ${k.suggestion ?? ""}`);

describe("findUnknownKeys", () => {
  it("reports a property the format drops, with the path as an array and a did-you-mean", () => {
    const [k] = findUnknownKeys(survey(text({ isRequired: true })));
    expect(k).toEqual({
      path: ["pages", 0, "elements", 0, "isRequired"],
      key: "isRequired",
      suggestion: "required",
      message: 'unknown property "isRequired" (ignored): did you mean "required"?',
    });
  });

  it("ends the message at (ignored) when nothing is close", () => {
    const [k] = findUnknownKeys(survey(text({ zzzqqq: 1 })));
    expect(k!.suggestion).toBeUndefined();
    expect(k!.message).toBe('unknown property "zzzqqq" (ignored)');
  });

  it("suggests for the common mistakes", () => {
    expect(found({ ...survey(), pages: [{ id: "p", questions: [] }] })).toEqual(["pages.0.questions: elements"]);
    expect(found(survey(text({ placeholderr: "x" })))).toEqual(["pages.0.elements.0.placeholderr: placeholder"]);
    expect(found(survey(text({ Required: true })))).toEqual(["pages.0.elements.0.Required: required"]);
    expect(found(survey({ id: "q", type: "single-choice", title: "Q", choices: [{ value: "a", text: "A" }] }))).toEqual(["pages.0.elements.0.choices.0.text: label"]);
    expect(found(survey({ id: "q", type: "rating", title: "Q", rateMax: 5 }))).toEqual(["pages.0.elements.0.rateMax: max"]);
  });

  it("goes into panels, validators, a choice list reference and quiz settings", () => {
    expect(found(survey({ id: "g", type: "panel", elements: [text({ placeholderr: "x" })] }))).toEqual(["pages.0.elements.0.elements.0.placeholderr: placeholder"]);
    expect(found(survey(text({ validators: [{ type: "email", msg: "no" }] })))).toEqual(["pages.0.elements.0.validators.0.msg: message"]);
    expect(found(survey({ id: "q", type: "single-choice", title: "Q", choices: { list: "x", extra: 1 } }))).toEqual(["pages.0.elements.0.choices.extra: "]);
    expect(found({ ...survey(), settings: { quiz: { bogus: 1 } } })).toEqual(["settings.quiz.bogus: "]);
  });

  it("reports nothing where the format accepts any key", () => {
    expect(found(survey({ id: "q", type: "x-sig", title: "Q", isRequired: true, anything: 1 }))).toEqual([]);
    expect(found({ ...survey(), settings: { custom: 1 } })).toEqual([]);
    expect(found({ ...survey(), settings: { theme: { whatever: "red" } } })).toEqual([]);
    expect(found(survey(text({ defaultValue: { a: 1 } })))).toEqual([]);
  });

  it("leaves a strict condition and an unknown type to the validation that already reports them", () => {
    expect(found(survey(text({ visibleIf: { question: "a", op: "eq", value: 1, extra: 1 } })))).toEqual([]);
    expect(found(survey({ id: "q", type: "radio", title: "Q", isRequired: true }))).toEqual([]);
  });

  it("does not throw on a key named like something on Object.prototype", () => {
    for (const key of ["constructor", "toString", "hasOwnProperty", "valueOf"]) {
      expect(() => findUnknownKeys(survey(text({ [key]: 1 })))).not.toThrow();
      expect(found(survey(text({ [key]: 1 })))).toHaveLength(1);
    }
  });

  it("still walks a survey that is not valid", () => {
    expect(found({ id: "a", pages: [{ id: "p", elements: [text({ isRequired: true, title: 5 })] }] })).toEqual(["pages.0.elements.0.isRequired: required"]);
  });

  it("returns nothing for what is not an object, and for a valid survey", () => {
    for (const v of [undefined, null, 3, "x", [], [{ isRequired: 1 }]]) expect(findUnknownKeys(v)).toEqual([]);
    expect(findUnknownKeys(survey(text({ required: true })))).toEqual([]);
  });

  it("copes with very deep nesting", () => {
    let deep: unknown = { id: "q", type: "text", title: "Q" };
    for (let i = 0; i < 5000; i++) deep = { id: "g", type: "panel", elements: [deep] };
    expect(() => findUnknownKeys(survey(deep))).not.toThrow();
  });
});
