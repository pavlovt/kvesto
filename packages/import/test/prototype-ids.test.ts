import { describe, expect, it } from "vitest";
import { SurveySchema, validateAnswers } from "@kvesto/core";
import { fromQuestionList, fromXlsForm } from "../src/index.js";

/** Names that are also names on `Object.prototype` (S26) stay ordinary ids and texts. */
describe("ids and names that are Object.prototype names (S26)", () => {
  it("imports a question list with such ids", () => {
    const { survey } = fromQuestionList([
      ["id", "question", "type", "choices"],
      ["constructor", "Name", "text", ""],
      ["__proto__", "Pick", "single-choice", "toString, valueOf"],
      ["toString", "Note", "text", ""],
    ]);
    expect(SurveySchema.safeParse(survey).success).toBe(true);
    expect(survey.pages[0]!.elements.map((e) => e.id)).toEqual(["constructor", "__proto__", "toString"]);
    expect(validateAnswers(survey, JSON.parse('{"__proto__":"tostring"}')).issues).toEqual([]);
  });

  it("imports an XLSForm whose names and language are such words", () => {
    const sheets = new Map([
      ["survey", [["type", "name", "label::constructor", "label::English (en)", "label::French (fr)"], ["text", "constructor", "x", "Name", "Nom"], ["select_one hasOwnProperty", "__proto__", "x", "Pick", "Choix"]]],
      ["choices", [["list_name", "name", "label"], ["hasOwnProperty", "toString", "To string"], ["hasOwnProperty", "valueOf", "Value of"]]],
      ["settings", [["default_language"], ["constructor"]]],
    ]);
    const { survey } = fromXlsForm(sheets);
    expect(SurveySchema.safeParse(survey).success).toBe(true);
    expect(survey.locales).toEqual(["en", "fr"]);
    expect(survey.defaultLocale).toBe("en");
    expect(survey.pages.flatMap((p) => p.elements).map((e) => e.id)).toEqual(["constructor", "__proto__"]);
  });
});
