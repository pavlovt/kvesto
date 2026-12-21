import { describe, expect, it } from "vitest";
import { SurveySchema, answerFacts, fileUrlsIn, mapAnswersAt, mapFileAnswers, type SurveyInput } from "../src/index.js";

const input: SurveyInput = {
  schemaVersion: 1,
  id: "facts",
  title: "Facts",
  pages: [
    {
      id: "p",
      elements: [
        { id: "intro", type: "content", markdown: "Hello" },
        { id: "who", type: "text", title: "Who" },
        { id: "pick", type: "single-choice", title: "Pick", other: {}, choices: [{ value: "a", label: "A" }] },
        { id: "box", type: "panel", elements: [{ id: "inbox", type: "text", title: "In the box" }] },
        { id: "shot", type: "file", title: "Shot" },
        {
          id: "links",
          type: "panel",
          repeat: {},
          elements: [
            { id: "url", type: "text", title: "Url" },
            { id: "ssn", type: "text", title: "SSN", pii: true },
            { id: "proof", type: "file", title: "Proof" },
            {
              id: "inner",
              type: "panel",
              repeat: {},
              elements: [
                { id: "sig", type: "signature", title: "Sign" },
                { id: "rec", type: "recording", title: "Record" },
              ],
            },
          ],
        },
        { id: "fields", type: "multi-text", title: "Fields", items: [{ value: "url", label: "Url" }] },
      ],
    },
  ],
};
const survey = SurveySchema.parse(input);
const facts = answerFacts(survey);
const file = (id: string) => ({ name: "a.png", type: "image/png", size: 1, url: `/surveys/facts/files/${id}` });
const mask = (v: unknown) => (v === "" ? v : "[x]");

describe("answerFacts", () => {
  it("lists the question keys, repeating panels and file questions", () => {
    expect([...facts.questions].sort()).toEqual(["fields", "inbox", "pick", "pick.other", "proof", "rec", "shot", "sig", "ssn", "url", "who"]);
    expect([...facts.repeats].sort()).toEqual(["inner", "links"]);
    expect([...facts.files].sort()).toEqual(["proof", "rec", "shot", "sig"]);
  });

  it("has a plain panel and a content block in no set", () => {
    for (const id of ["box", "intro"]) {
      expect(facts.questions.has(id) || facts.repeats.has(id) || facts.files.has(id)).toBe(false);
    }
  });

  it("gives three empty sets for no survey", () => {
    for (const none of [null, undefined]) {
      const empty = answerFacts(none);
      expect([empty.questions.size, empty.repeats.size, empty.files.size]).toEqual([0, 0, 0]);
    }
  });
});

describe("mapAnswersAt", () => {
  const ids = new Set(["ssn", "who"]);
  it("keeps what is under a key the survey does not have, with keep", () => {
    const answers = { removed: [{ ssn: "1", name: "x" }], gone: { who: "me" }, who: "me" };
    expect(mapAnswersAt(answers, ids, facts, mask, "keep")).toEqual({ removed: [{ ssn: "1", name: "x" }], gone: { who: "me" }, who: "[x]" });
  });

  it("walks a key the survey does not have to any depth, with deep", () => {
    const answers = { removed: [{ ssn: "1", name: "x", more: { ssn: "2" } }], gone: { who: "me" }, empty: { ssn: "" } };
    expect(mapAnswersAt(answers, ids, facts, mask, "deep")).toEqual({
      removed: [{ ssn: "[x]", name: "x", more: { ssn: "[x]" } }],
      gone: { who: "[x]" },
      empty: { ssn: "" },
    });
  });

  it("enters the items of repeating panels, also inside one another, and leaves other answers alone", () => {
    const answers = { links: [{ url: "u", ssn: "1", inner: [{ ssn: "2" }] }, "text", null], fields: { ssn: "kept" } };
    expect(mapAnswersAt(answers, ids, facts, mask, "keep")).toEqual({
      links: [{ url: "u", ssn: "[x]", inner: [{ ssn: "[x]" }] }, "text", null],
      fields: { ssn: "kept" },
    });
  });

  it("does not call fn for null or undefined", () => {
    expect(mapAnswersAt({ who: null, links: [{ ssn: undefined }] }, ids, facts, mask, "keep")).toEqual({ who: null, links: [{ ssn: undefined }] });
  });
});

describe("mapFileAnswers and fileUrlsIn", () => {
  it("finds the files under a file question, at the top and in an item", () => {
    const answers = { shot: [file("A")], links: [{ proof: [file("B")], inner: [{ sig: [file("C")] }] }] };
    expect(fileUrlsIn(answers, facts)).toEqual(["/surveys/facts/files/A", "/surveys/facts/files/B", "/surveys/facts/files/C"]);
  });

  it("does not take a url in a text question, a multi-text field or a custom answer for a file", () => {
    const answers = {
      links: [{ url: "/surveys/facts/files/A", ssn: "1" }],
      fields: { url: "/surveys/facts/files/B" },
      who: [{ url: "/surveys/facts/files/C" }],
    };
    expect(fileUrlsIn(answers, facts)).toEqual([]);
  });

  it("takes a record with a url for a file under a key the survey does not have", () => {
    expect(fileUrlsIn({ old: [{ nested: file("A") }], older: file("B") }, facts)).toEqual(["/surveys/facts/files/A", "/surveys/facts/files/B"]);
  });

  it("replaces the files by what fn returns and keeps the rest", () => {
    const answers = { shot: [file("A")], who: "me", links: [{ url: "x", proof: [file("B")] }] };
    const out = mapFileAnswers(answers, facts, (f) => ({ ...f, url: `${f.url}?s=1` }));
    expect(out).toEqual({ shot: [{ ...file("A"), url: "/surveys/facts/files/A?s=1" }], who: "me", links: [{ url: "x", proof: [{ ...file("B"), url: "/surveys/facts/files/B?s=1" }] }] });
  });
});
