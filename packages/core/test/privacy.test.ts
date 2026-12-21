// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { createSurvey, mapAnswerPaths, maskAnswers, maskResponse, mountSurvey, piiPaths, SurveySchema, validateAnswers, type SurveyInput } from "../src/index.js";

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

describe("piiPaths", () => {
  it("lists where the personal answers are stored: question ids, other texts, and the repeating panels around them", () => {
    const s = surveyOf(
      { id: "email", type: "text", title: "Email", pii: true },
      { id: "color", type: "single-choice", title: "Colour", pii: true, other: {}, choices: [{ value: "red", label: "Red" }] },
      { id: "age", type: "rating", title: "Age", min: 0, max: 18 },
      panelOf("kids", { id: "kidName", type: "text", title: "Name", pii: true }, { id: "toy", type: "text", title: "Toy" }),
      panelOf("teams", panelOf("members", { id: "phone", type: "text", title: "Phone", pii: true })),
      { id: "plain", type: "panel", elements: [{ id: "tax", type: "text", title: "Tax", pii: true }] },
    );
    expect(piiPaths(s)).toEqual(["color", "color.other", "email", "kids/kidName", "tax", "teams/members/phone"]);
  });

  it("gives nothing for a survey without pii, or a stored definition without pages", () => {
    expect(piiPaths(surveyOf({ id: "a", type: "text", title: "A" }))).toEqual([]);
    expect(piiPaths({ schemaVersion: 1, id: "old", title: "Old" } as never)).toEqual([]);
  });
});

describe("mapAnswerPaths", () => {
  const mask = (v: unknown) => (v === "" ? v : "[x]");

  it("maps the value at each kind of path and leaves the rest", () => {
    const answers = { email: "a@b.test", "color.other": "teal", kids: [{ kidName: "Mia", toy: "car" }, { kidName: "" }], teams: [{ members: [{ phone: "1", n: 2 }] }, "odd"], age: 7 };
    expect(mapAnswerPaths(answers, ["email", "color.other", "kids/kidName", "teams/members/phone"], mask)).toEqual({
      email: "[x]",
      "color.other": "[x]",
      kids: [{ kidName: "[x]", toy: "car" }, { kidName: "" }],
      teams: [{ members: [{ phone: "[x]", n: 2 }] }, "odd"],
      age: 7,
    });
  });

  it("removes a key when the function gives undefined", () => {
    expect(mapAnswerPaths({ a: 1, kids: [{ kidName: "Mia", toy: "car" }] }, ["a", "kids/kidName"], () => undefined)).toEqual({ kids: [{ toy: "car" }] });
  });

  it("never enters a value it was not told is a list of items, and skips null and undefined", () => {
    const file = { name: "a.png", url: "/f/1" };
    const answers = { kids: "text", teams: { members: [{ phone: "1" }] }, doc: [file], kidName: "top", nothing: null };
    expect(mapAnswerPaths(answers, ["kids/kidName", "teams/members/phone", "nothing", "gone"], mask)).toEqual(answers);
    expect(mapAnswerPaths({ doc: [file], kidName: "top" }, ["kids/kidName"], mask)).toEqual({ doc: [file], kidName: "top" });
  });

  it("returns the same object when there is nothing to do, and works with an id called __proto__", () => {
    const answers = { a: 1 };
    expect(mapAnswerPaths(answers, [], mask)).toBe(answers);
    const proto = JSON.parse('{"__proto__": "secret", "kids": [{"__proto__": "kid"}]}');
    const out = mapAnswerPaths(proto, ["__proto__", "kids/__proto__"], mask);
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(Object.keys(out)).toEqual(["__proto__", "kids"]);
    expect(Object.getOwnPropertyDescriptor(out, "__proto__")?.value).toBe("[x]");
    expect(Object.getOwnPropertyDescriptor((out.kids as Record<string, unknown>[])[0], "__proto__")?.value).toBe("[x]");
  });
});

describe("maskResponse with the response's own record", () => {
  const base = { id: "r", surveyId: "s", createdAt: "t", status: "complete" as const };
  const stored = { email: "a@b.test", kids: [{ kidName: "Mia", age: 7 }], name: "Ana" };
  const record = ["email", "kids/kidName", "name"];

  it("masks what the response recorded when the survey has no pii any more", () => {
    const none = surveyOf({ id: "email", type: "text", title: "E" }, { id: "name", type: "text", title: "N" }, panelOf("kids", { id: "kidName", type: "text", title: "K" }, { id: "age", type: "rating", title: "A", min: 0, max: 18 }));
    expect(maskResponse(none, { ...base, answers: stored, piiKeys: record }).answers).toEqual({ email: "[redacted]", kids: [{ kidName: "[redacted]", age: 7 }], name: "[redacted]" });
  });

  it("masks it when the question, or the whole panel, is gone", () => {
    const empty = surveyOf({ id: "other", type: "text", title: "O" });
    expect(maskResponse(empty, { ...base, answers: stored, piiKeys: record }).answers).toEqual({ email: "[redacted]", kids: [{ kidName: "[redacted]", age: 7 }], name: "[redacted]" });
  });

  it("masks the items of a panel whose id is a text question now, without guessing from the survey", () => {
    const text = surveyOf({ id: "kids", type: "text", title: "Kids" });
    expect(maskResponse(text, { ...base, answers: { kids: [{ kidName: "Mia", age: 7 }] }, piiKeys: ["kids/kidName"] }).answers).toEqual({ kids: [{ kidName: "[redacted]", age: 7 }] });
  });

  it("also masks by the live survey, keeps empty answers, and ignores a piiKeys that is not a list", () => {
    const live = surveyOf({ id: "email", type: "text", title: "E", pii: true }, { id: "name", type: "text", title: "N" });
    expect(maskResponse(live, { ...base, answers: { email: "a@b.test", name: "" }, piiKeys: ["name"] }).answers).toEqual({ email: "[redacted]", name: "" });
    const response = { ...base, answers: { email: "x" }, piiKeys: "email" as never };
    expect(maskResponse(surveyOf({ id: "email", type: "text", title: "E" }), response)).toBe(response);
  });

  it("guard: without a record it gives what it gave", () => {
    const live = surveyOf({ id: "email", type: "text", title: "E", pii: true }, { id: "name", type: "text", title: "N" });
    expect(maskResponse(live, { ...base, answers: { email: "a", name: "b" } }).answers).toEqual({ email: "[redacted]", name: "b" });
    const plain = { ...base, answers: { name: "b" } };
    expect(maskResponse(surveyOf({ id: "name", type: "text", title: "N" }), plain)).toBe(plain);
  });
});
