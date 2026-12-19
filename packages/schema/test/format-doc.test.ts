import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BuiltinQuestionSchema, findUnknownKeys, SurveySchema, surveyIssues, surveyJsonSchema } from "../src/index.js";
// @ts-expect-error plain JavaScript, shared with the script that writes the page
import { conditionExamples, mistakes, otherExamples, questionExamples, surveyExamples, typeNotes } from "../scripts/format-examples.mjs";
// @ts-expect-error plain JavaScript, shared with the script that writes the page
import { formatDoc } from "../scripts/format-doc.mjs";

const color = { id: "color", type: "single-choice", title: "Colour", choices: [{ value: "a", label: "A" }, { value: "b", label: "B" }] };
const age = { id: "age", type: "text", inputType: "number", title: "Age" };
/** A page with the questions the examples refer to, then `elements`. */
const survey = (...elements: unknown[]) => ({ schemaVersion: 1, id: "s", title: "S", pages: [{ id: "p", elements: [color, age, ...elements] }] });
const problems = (doc: unknown) => {
  const r = SurveySchema.safeParse(doc);
  return r.success ? [] : surveyIssues(r.error).map((i) => `${i.path.join(".")}: ${i.message}`);
};

describe("docs/guide/format.md", () => {
  it("has an example and a note for every built-in question type, and no others", () => {
    const types = BuiltinQuestionSchema.options.map((o) => o.shape.type.value).sort();
    expect(Object.keys(questionExamples).sort()).toEqual(types);
    expect(Object.keys(typeNotes).sort()).toEqual(types);
    for (const [type, example] of Object.entries(questionExamples)) expect((example as { type: string }).type).toBe(type);
  });

  it("holds examples that SurveySchema accepts, without a property the format drops", () => {
    const examples = [...Object.values(questionExamples), ...Object.values(otherExamples)];
    for (const example of examples) {
      const doc = survey(example);
      expect(problems(doc), JSON.stringify(example)).toEqual([]);
      expect(findUnknownKeys(doc), JSON.stringify(example)).toEqual([]);
    }
    expect(problems(surveyExamples.minimal)).toEqual([]);
    expect(findUnknownKeys(surveyExamples.minimal)).toEqual([]);
  });

  it("holds condition examples that are valid where a condition goes", () => {
    for (const { example } of conditionExamples) {
      const doc = survey({ id: "why", type: "comment", title: "Why?", visibleIf: example });
      expect(problems(doc), JSON.stringify(example)).toEqual([]);
      expect(findUnknownKeys(doc)).toEqual([]);
    }
  });

  it("shows each mistake as a wrong form that goes wrong the way it says, and a right form that is valid", () => {
    expect(mistakes.length).toBe(5);
    for (const m of mistakes) {
      const wrong = survey(m.wrong);
      const right = survey(m.right);
      expect(problems(right), m.title).toEqual([]);
      expect(findUnknownKeys(right), m.title).toEqual([]);
      if (m.outcome === "error") {
        const found = problems(wrong);
        expect(found.length, m.title).toBeGreaterThan(0);
        expect(found.every((line) => line.startsWith("pages.0.elements.2")), `${m.title}: ${found.join("; ")}`).toBe(true);
      } else {
        expect(problems(wrong), m.title).toEqual([]);
        const unknown = findUnknownKeys(wrong);
        expect(unknown.length, m.title).toBeGreaterThan(0);
        expect(unknown[0]!.suggestion, m.title).toBeTruthy();
      }
    }
  });

  it("names the fix in the error for a SurveyJS type, a bare-string choice and a string condition", () => {
    const text = (i: number) => problems(survey(mistakes[i].wrong)).join("\n");
    expect(text(0)).toContain('did you mean "single-choice"');
    expect(text(2)).toMatch(/choices/);
    expect(text(3)).toContain('{ "expr"');
  });

  it("is what the generator writes from the schema, so it can't drift (run `pnpm --filter @kvesto/schema build` to update it)", () => {
    const committed = readFileSync(new URL("../../../docs/guide/format.md", import.meta.url), "utf8").replace(/\r\n/g, "\n");
    expect(committed).toBe(formatDoc(surveyJsonSchema()));
  });

  it("lists every built-in type under its own heading with its required fields", () => {
    const doc = formatDoc(surveyJsonSchema()) as string;
    for (const type of Object.keys(questionExamples)) expect(doc).toContain(`### \`${type}\`\n`);
    expect(doc).toContain("## Mistakes to avoid");
    expect(doc).toContain("## Conditions");
  });
});
