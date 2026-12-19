import { describe, expect, it } from "vitest";
import { SurveySchema, surveyIssues } from "../src/index.js";

const survey = (...elements: unknown[]) => ({ schemaVersion: 1, id: "a", title: "A", pages: [{ id: "p1", elements }] });

/** The issues of a survey that must fail, as `path: message` lines. */
function lines(doc: unknown): string[] {
  const r = SurveySchema.safeParse(doc);
  if (r.success) throw new Error("the survey should not be valid");
  return surveyIssues(r.error).map((i) => `${i.path.join(".")}: ${i.message}`);
}

describe("surveyIssues", () => {
  it("reports a bad condition of a known type at the condition, not at the element", () => {
    const doc = survey({ id: "q1", type: "text", title: "T", visibleIf: "a == 1" });
    const [issue, ...rest] = lines(doc);
    expect(rest).toEqual([]);
    expect(issue).toMatch(/^pages\.0\.elements\.0\.visibleIf: a condition is an object/);
    // error.issues keeps the element-level issue.
    const r = SurveySchema.safeParse(doc);
    expect(!r.success && r.error.issues.map((i) => i.path.join("."))).toEqual(["pages.0.elements.0"]);
  });

  it("goes into the elements of a panel and the parts of a condition", () => {
    const bad = { question: "a", op: "zz", value: 1 };
    expect(lines(survey({ id: "g", type: "panel", elements: [{ id: "q1", type: "text", title: "T", visibleIf: bad }] }))[0]).toMatch(
      /^pages\.0\.elements\.0\.elements\.0\.visibleIf\.op: /,
    );
    expect(lines(survey({ id: "q1", type: "text", title: "T", visibleIf: { all: [{ any: [bad] }] } }))[0]).toMatch(
      /^pages\.0\.elements\.0\.visibleIf\.all\.0\.any\.0\.op: /,
    );
  });

  it("reports a missing field of a known type at the field", () => {
    const [issue] = lines(survey({ id: "q2", type: "single-choice", title: "Pick" }));
    expect(issue).toMatch(/^pages\.0\.elements\.0\.choices: .*choice/);
  });

  it("reports a bad field of a panel, a content block and a custom type at the field", () => {
    expect(lines(survey({ id: "g", type: "panel", elements: "x" }))[0]).toMatch(/^pages\.0\.elements\.0\.elements: /);
    expect(lines(survey({ id: "c", type: "content", visibleIf: 3 }))[0]).toMatch(/^pages\.0\.elements\.0\.visibleIf: /);
    expect(lines(survey({ id: "x1", type: "x-sig", title: 5 }))[0]).toMatch(/^pages\.0\.elements\.0\.title: /);
  });

  it("keeps an unknown or missing type at the element, with its explanation", () => {
    expect(lines(survey({ id: "q1", type: "radio", title: "Pick" }))).toEqual([expect.stringMatching(/^pages\.0\.elements\.0: unknown type "radio".*"single-choice"/)]);
    expect(lines(survey({ id: "q1", title: "Pick" }))[0]).toMatch(/^pages\.0\.elements\.0: "type" is missing/);
    expect(lines(survey({ id: "q1", type: "x-Bad Name", title: "T" }))[0]).toMatch(/^pages\.0\.elements\.0: .*"x-"/);
    expect(lines(survey("text"))[0]).toMatch(/^pages\.0\.elements\.0: an element must be an object/);
  });

  it("passes the other issues through, in order", () => {
    expect(lines({ ...survey(), pages: [] })).toEqual([expect.stringMatching(/^pages: /)]);
    expect(lines({ id: "x" }).every((l) => /^[a-zA-Z]+: /.test(l))).toBe(true);
  });

  it("reports a choice written as text at the choice, with the fix", () => {
    const choices = lines(survey({ id: "q0", type: "text", title: "T" }, { id: "q1", type: "single-choice", title: "Pick", choices: ["Espresso", "Latte"] }));
    expect(choices).toEqual([
      'pages.0.elements.1.choices.0: a choice is an object: { "value": "espresso", "label": "Espresso" }, not the text "Espresso"',
      'pages.0.elements.1.choices.1: a choice is an object: { "value": "latte", "label": "Latte" }, not the text "Latte"',
    ]);
    expect(lines(survey({ id: "m", type: "matrix", title: "M", rows: ["Speed"], columns: [{ value: "a", label: "A" }] }))[0]).toMatch(/^pages\.0\.elements\.0\.rows\.0: a choice is an object/);
  });

  it("says what a choice is missing or has the wrong kind of", () => {
    const at = (choice: unknown) => lines(survey({ id: "q1", type: "dropdown", title: "Pick", choices: [choice] }));
    expect(at({ value: "a" })).toEqual([expect.stringMatching(/^pages\.0\.elements\.0\.choices\.0\.label: Required: text/)]);
    expect(at({ label: "A" })).toEqual([expect.stringMatching(/^pages\.0\.elements\.0\.choices\.0\.value: Required: .*"a"/)]);
    expect(at(5)[0]).toContain("a choice is an object");
    expect(at(null)[0]).toContain("not null");
  });

  it("never leaves a bare 'Invalid input' where a branch could say more", () => {
    const bad = { question: "a", op: "zz", value: 1 };
    for (const doc of [survey({ id: "q1", type: "text", title: "T", visibleIf: bad }), survey({ id: "q1", type: "text", title: 5 })]) {
      for (const l of lines(doc)) expect(l).not.toMatch(/: Invalid input$/);
    }
  });
});
