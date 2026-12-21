// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { SurveySchema, createSurvey, validateAnswers, type Survey } from "../src/index.js";

const survey = (elements: unknown[]): Survey => SurveySchema.parse({ schemaVersion: 1, id: "s", title: "S", pages: [{ id: "p", elements }] });

describe("input types of a text question", () => {
  const s = survey([
    { id: "site", type: "text", title: "Site", inputType: "url" },
    { id: "n", type: "text", title: "N", inputType: "number" },
  ]);
  const check = (answers: Record<string, unknown>) => validateAnswers(s, answers as never).issues.map((i) => i.questionId);

  it("refuses a url that is not http(s) and a number that is not a number", () => {
    expect(check({ site: "not a url" })).toEqual(["site"]);
    expect(check({ site: "javascript:alert(1)" })).toEqual(["site"]);
    expect(check({ n: "abc" })).toEqual(["n"]);
  });

  it("accepts good values", () => {
    expect(check({ site: "https://example.com/x", n: "12.5" })).toEqual([]);
  });
});

describe("input types inside multi-text", () => {
  const s = survey([
    {
      id: "mt",
      type: "multi-text",
      title: "MT",
      items: [
        { value: "u", label: "U", inputType: "url" },
        { value: "d", label: "D", inputType: "date" },
        { value: "t", label: "T", inputType: "tel" },
      ],
    },
  ]);
  const check = (mt: Record<string, string>) => validateAnswers(s, { mt }).issues.map((i) => i.questionId);

  it("refuses a bad url, date and phone number", () => {
    expect(check({ u: "nope" })).toEqual(["mt"]);
    expect(check({ d: "2026-02-31" })).toEqual(["mt"]);
    expect(check({ t: "abc" })).toEqual(["mt"]);
  });

  it("accepts good ones", () => {
    expect(check({ u: "http://a.bc", d: "2026-02-28", t: "+359 888 123 456" })).toEqual([]);
  });
});

describe("readOnly and enableIf inside a repeating panel", () => {
  const s = survey([
    { id: "lock", type: "boolean", title: "Lock" },
    {
      id: "kids",
      type: "panel",
      repeat: { min: 1 },
      elements: [
        { id: "name", type: "text", title: "Name" },
        { id: "ro", type: "text", title: "RO", readOnly: true },
        { id: "en", type: "text", title: "EN", enableIf: { question: "name", op: "eq", value: "Ana", scope: "item" } },
      ],
    },
  ]);

  it("the server refuses a changed read-only or disabled answer in an item", () => {
    const issues = validateAnswers(s, { kids: [{ name: "Bo", ro: "x", en: "y" }] }).issues.map((i) => i.questionId).sort();
    expect(issues).toEqual(["kids.0.en", "kids.0.ro"]);
  });

  it("accepts an enabled answer", () => {
    expect(validateAnswers(s, { kids: [{ name: "Ana", en: "y" }] }).issues).toEqual([]);
  });

  it("setItemValue refuses a read-only or disabled question", () => {
    const model = createSurvey({ survey: s });
    expect(() => model.setItemValue("kids", 0, "ro", "x")).toThrow(/read-only/);
    model.setItemValue("kids", 0, "name", "Bo");
    expect(() => model.setItemValue("kids", 0, "en", "y")).toThrow(/disabled/);
    model.setItemValue("kids", 0, "name", "Ana");
    model.setItemValue("kids", 0, "en", "y");
    expect(model.getItems("kids")[0]!.en).toBe("y");
  });
});
