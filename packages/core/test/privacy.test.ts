// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { createSurvey, maskAnswers, mountSurvey, SurveySchema, validateAnswers, type SurveyInput } from "../src/index.js";

const input: SurveyInput = {
  schemaVersion: 1,
  id: "consent",
  title: "Consent",
  pages: [
    {
      id: "p",
      elements: [
        { id: "email", type: "text", title: "Email", pii: true },
        { id: "kids", type: "panel", repeat: {}, elements: [{ id: "kidName", type: "text", title: "Name", pii: true }, { id: "age", type: "rating", title: "Age", min: 0, max: 18 }] },
        { id: "agree", type: "boolean", title: "I agree to the terms", consent: true },
      ],
    },
  ],
};
const survey = SurveySchema.parse(input);

describe("consent questions", () => {
  it("must be ticked, but only when submitting", () => {
    expect(validateAnswers(survey, {}).issues.map((i) => [i.questionId, i.message])).toEqual([["agree", "Please agree to continue."]]);
    expect(validateAnswers(survey, { agree: false }).issues[0]?.message).toBe("Please agree to continue.");
    expect(validateAnswers(survey, { agree: true }).issues).toEqual([]);
    expect(validateAnswers(survey, {}, { partial: true }).issues).toEqual([]);
  });

  it("render as one checkbox labelled by the question", async () => {
    const target = document.createElement("div");
    const { model } = mountSurvey(target, { survey: input });
    const box = target.querySelector<HTMLInputElement>('[data-question="agree"] input[type="checkbox"]')!;
    expect(target.querySelector(`#${box.getAttribute("aria-labelledby")}`)?.textContent).toContain("I agree to the terms");
    expect(target.querySelectorAll('[data-question="agree"] input[type="radio"]')).toHaveLength(0);
    box.checked = true;
    box.dispatchEvent(new Event("change"));
    expect(model.snapshot.answers.agree).toBe(true);
    box.checked = false;
    box.dispatchEvent(new Event("change"));
    expect(model.snapshot.answers.agree).toBeUndefined();
    expect(await createSurvey({ survey: input }).complete()).toBeNull();
  });
});

describe("maskAnswers", () => {
  it("masks pii answers, also inside repeat items", () => {
    expect(maskAnswers(survey, { email: "a@b.test", kids: [{ kidName: "Mia", age: 7 }], agree: true })).toEqual({
      email: "[redacted]",
      kids: [{ kidName: "[redacted]", age: 7 }],
      agree: true,
    });
  });

  it("masks the .other free text of a pii choice question", () => {
    const withOther = SurveySchema.parse({
      schemaVersion: 1,
      id: "other-pii",
      title: "Other PII",
      pages: [
        {
          id: "p",
          elements: [
            {
              id: "contact",
              type: "single-choice",
              title: "How to reach you",
              pii: true,
              other: {},
              choices: [{ value: "none", label: "None" }],
            },
          ],
        },
      ],
    });
    expect(maskAnswers(withOther, { contact: "__other__", "contact.other": "secret@example.test" })).toEqual({
      contact: "[redacted]",
      "contact.other": "[redacted]",
    });
  });
});

/** A survey of one page with these elements. */
const surveyOf = (...elements: SurveyInput["pages"][number]["elements"]) =>
  SurveySchema.parse({ schemaVersion: 1, id: "s", title: "S", pages: [{ id: "p", elements }] });
const panelOf = (id: string, ...elements: SurveyInput["pages"][number]["elements"]) => ({ id, type: "panel" as const, repeat: {}, elements });

describe("maskAnswers reads the shape from the survey", () => {
  const links = surveyOf(panelOf("links", { id: "url", type: "text", title: "Url" }, { id: "ssn", type: "text", title: "SSN", pii: true }));

  it("masks a repeating panel's pii answers when a question is called url", () => {
    expect(maskAnswers(links, { links: [{ url: "x", ssn: "1" }, { url: "y", ssn: "" }] })).toEqual({
      links: [
        { url: "x", ssn: "[redacted]" },
        { url: "y", ssn: "" },
      ],
    });
  });

  it("masks inside a repeating panel inside a repeating panel", () => {
    const nested = surveyOf(panelOf("outer", { id: "n", type: "text", title: "N" }, panelOf("inner", { id: "url", type: "text", title: "Url" }, { id: "ssn", type: "text", title: "SSN", pii: true })));
    expect(maskAnswers(nested, { outer: [{ n: "a", inner: [{ url: "u", ssn: "1" }] }] })).toEqual({ outer: [{ n: "a", inner: [{ url: "u", ssn: "[redacted]" }] }] });
  });

  it("masks a pii file question whole, and keeps the name of a file that is not pii", () => {
    const file = { name: "a.png", type: "image/png", size: 1, url: "/surveys/s/files/F" };
    const pii = surveyOf({ id: "shot", type: "file", title: "Shot", pii: true });
    expect(maskAnswers(pii, { shot: [file] })).toEqual({ shot: "[redacted]" });
    const plain = surveyOf({ id: "name", type: "text", title: "Name", pii: true }, { id: "doc", type: "file", title: "Doc" });
    expect(maskAnswers(plain, { name: "Mia", doc: [file] })).toEqual({ name: "[redacted]", doc: [file] });
  });

  it("does not enter another question's answer", () => {
    const leaves = surveyOf(
      { id: "ssn", type: "text", title: "SSN", pii: true },
      { id: "grid", type: "matrix", title: "Grid", rows: [{ value: "ssn", label: "S" }], columns: [{ value: "good", label: "G" }] },
      { id: "fields", type: "multi-text", title: "Fields", items: [{ value: "ssn", label: "S" }] },
      { id: "geo", type: "x-geo", title: "Geo" },
    );
    const answers = { ssn: "1", grid: { ssn: "good" }, fields: { ssn: "keep" }, geo: [{ ssn: "keep" }] };
    expect(maskAnswers(leaves, answers)).toEqual({ ssn: "[redacted]", grid: { ssn: "good" }, fields: { ssn: "keep" }, geo: [{ ssn: "keep" }] });
  });

  it("masks the items of a panel an older version of the survey had, or that is a plain panel now", () => {
    const old = { kids: [{ kidName: "Mia", age: 7 }] };
    const removed = surveyOf({ id: "kidName", type: "text", title: "Name", pii: true });
    expect(maskAnswers(removed, old)).toEqual({ kids: [{ kidName: "[redacted]", age: 7 }] });
    const plain = surveyOf({ id: "kids", type: "panel", elements: [{ id: "kidName", type: "text", title: "Name", pii: true }] });
    expect(maskAnswers(plain, old)).toEqual({ kids: [{ kidName: "[redacted]", age: 7 }] });
  });
});
