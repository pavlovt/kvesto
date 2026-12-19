import { describe, expect, it } from "vitest";
import { SurveySchema } from "../src/index.js";

const survey = (...elements: unknown[]) => ({ schemaVersion: 1, id: "a", title: "A", pages: [{ id: "p1", elements }] });

/** The issues of a survey that must fail, as `path: message` lines. */
function problems(doc: unknown): string[] {
  const r = SurveySchema.safeParse(doc);
  if (r.success) throw new Error("the survey should not be valid");
  return r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
}

describe("validation messages", () => {
  it("names an unknown question type and suggests the real one", () => {
    const [issue] = problems(survey({ id: "q1", type: "radio", title: "Pick", choices: ["a", "b"] }));
    expect(issue).toMatch(/^pages\.0\.elements\.0: /);
    expect(issue).toContain('unknown type "radio"');
    expect(issue).toContain('"single-choice"');
  });

  it("suggests a close spelling", () => {
    const [issue] = problems(survey({ id: "q1", type: "singel-choice", title: "Pick" }));
    expect(issue).toContain('did you mean "single-choice"');
  });

  it("lists the types when nothing is close", () => {
    const [issue] = problems(survey({ id: "q1", type: "zzzzzzzzzz", title: "Pick" }));
    expect(issue).toContain("single-choice");
    expect(issue).toContain("rating");
  });

  it("says when the type is missing", () => {
    const [issue] = problems(survey({ id: "q1", title: "Pick" }));
    expect(issue).toContain('"type" is missing');
  });

  it("names the missing field of a known type", () => {
    const [issue] = problems(survey({ id: "q2", type: "single-choice", title: "Pick" }));
    expect(issue).toMatch(/^pages\.0\.elements\.0\.choices: .*choice/);
  });

  it("names the missing title of a known type", () => {
    const [issue] = problems(survey({ id: "q2", type: "text" }));
    expect(issue).toContain('text "q2"');
    expect(issue).toContain("title: Required: text, or an object");
  });

  it("names the bad field of a known type", () => {
    const [issue] = problems(survey({ id: "q3", type: "rating", title: "Score", min: "one" }));
    expect(issue).toContain('rating "q3"');
    expect(issue).toContain("min");
  });

  it("explains a condition written as text", () => {
    const [issue] = problems(survey({ id: "q1", type: "text", title: "Name", visibleIf: "{q0} = 'x'" }));
    expect(issue).toContain('text "q1": visibleIf: a condition is an object');
    expect(issue).toContain(`{ "expr": "{q0} = 'x'" }`);
  });

  it("names the bad part of a comparison", () => {
    const [issue] = problems(survey({ id: "q1", type: "text", title: "Name", visibleIf: { question: "q0", op: "equals", value: 1 } }));
    expect(issue).toContain("op");
    expect(issue).toContain("eq");
  });

  it("looks inside all / any / not", () => {
    const [issue] = problems(survey({ id: "q1", type: "text", title: "Name", visibleIf: { all: [{ question: "q0" }] } }));
    expect(issue).toContain("op");
  });

  it("explains an unknown type inside a panel at the panel's child", () => {
    const [issue] = problems(survey({ id: "g", type: "panel", elements: [{ id: "q1", type: "radio", title: "Pick" }] }));
    expect(issue).toContain('unknown type "radio"');
  });

  it("explains a custom question type that is not spelled x-name", () => {
    const [issue] = problems(survey({ id: "q1", type: "x-Bad Name", title: "Pick" }));
    expect(issue).toContain("x-");
  });

  it("says a choice is an object when it is written as text, at the choices and in error.issues", () => {
    const [issue] = problems(survey({ id: "q1", type: "single-choice", title: "Pick", choices: ["Espresso", "Latte"] }));
    expect(issue).toMatch(/^pages\.0\.elements\.0: single-choice "q1": choices: 0: a choice is an object: \{ "value": "espresso", "label": "Espresso" \}, not the text "Espresso"/);
  });

  it("never leaves a bare 'Invalid input' on an element", () => {
    const docs = [
      survey({ id: "q1", type: "radio", title: "Pick" }),
      survey({ id: "q1", title: "Pick" }),
      survey({ id: "q1", type: "single-choice", title: "Pick" }),
      survey({ id: "q1", type: "text", title: "T", visibleIf: 3 }),
      survey({ id: "g", type: "panel", elements: [{ id: "q1", type: "nope" }] }),
      survey("text"),
      survey({ type: "image", id: "i" }),
      survey({ type: "text", id: "q1", title: 5 }),
    ];
    for (const doc of docs) for (const line of problems(doc)) expect(line, JSON.stringify(doc)).not.toMatch(/: Invalid input$/);
  });
});
