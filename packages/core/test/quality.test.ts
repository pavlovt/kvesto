import { describe, expect, it } from "vitest";
import { SurveySchema, medianSeconds, qualityFlags, qualityReport, storedFlags, type SurveyResponse } from "../src/index.js";

const survey = SurveySchema.parse({
  schemaVersion: 1,
  id: "q",
  title: "Q",
  settings: { quality: { straightlineRows: 4, duplicateWindowMinutes: 30 } },
  pages: [
    {
      id: "p",
      elements: [
        {
          id: "grid",
          type: "matrix",
          title: "Rate",
          rows: ["a", "b", "c", "d", "e"].map((v) => ({ value: v, label: v })),
          columns: [{ value: "1", label: "1" }, { value: "2", label: "2" }, { value: "3", label: "3" }],
        },
        { id: "why", type: "comment", title: "Why" },
        { id: "more", type: "text", title: "More" },
        { id: "check", type: "single-choice", title: "Pick the third", attentionCheck: { expected: "third" }, choices: [{ value: "first", label: "First" }, { value: "third", label: "Third" }] },
      ],
    },
  ],
});

let n = 0;
const make = (answers: SurveyResponse["answers"], seconds?: number, at = "2026-03-01T10:00:00Z", extra: Partial<SurveyResponse> = {}): SurveyResponse => ({
  id: `r${++n}`,
  surveyId: "q",
  createdAt: at,
  answers: { check: "third", ...answers },
  ...(seconds !== undefined ? { meta: { timings: { p: seconds } } } : {}),
  ...extra,
});
const varied = { grid: { a: "1", b: "2", c: "3", d: "1", e: "2" }, why: "Quite good", more: "Fine" };

describe("quality flags (M79)", () => {
  it("flags a speeder against the median, and not a normal time", () => {
    const others = [60, 62, 58, 65, 61].map((s) => make(varied, s));
    expect(medianSeconds(survey, others)).toBe(61);
    expect(qualityFlags(survey, make(varied, 10), { median: 61 }).flags).toEqual(["speeder"]);
    expect(qualityFlags(survey, make(varied, 50), { median: 61 }).flags).toEqual([]);
    // Too few timings: no median, so no speeder.
    expect(medianSeconds(survey, others.slice(0, 3))).toBeNull();
    expect(qualityFlags(survey, make(varied, 1), { median: null }).flags).toEqual([]);
  });

  it("flags the same column in every row, and not a varied matrix or too few rows", () => {
    expect(qualityFlags(survey, make({ ...varied, grid: { a: "2", b: "2", c: "2", d: "2", e: "2" } })).flags).toEqual(["straightline"]);
    expect(qualityFlags(survey, make(varied)).flags).toEqual([]);
    expect(qualityFlags(survey, make({ ...varied, grid: { a: "2", b: "2", c: "2" } })).flags).toEqual([]);
  });

  it("flags a duplicate inside the window only", () => {
    const first = make(varied, undefined, "2026-03-01T10:00:00Z");
    const soon = make({ ...varied }, undefined, "2026-03-01T10:20:00Z");
    const late = make({ ...varied }, undefined, "2026-03-01T12:00:00Z");
    const different = make({ ...varied, more: "Other" }, undefined, "2026-03-01T10:05:00Z");
    const all = [first, soon, late, different];
    expect(qualityFlags(survey, first, { others: all }).flags).toEqual([]);
    expect(qualityFlags(survey, soon, { others: all }).flags).toEqual(["duplicate"]);
    expect(qualityFlags(survey, late, { others: all }).flags).toEqual([]);
    expect(qualityFlags(survey, different, { others: all }).flags).toEqual([]);
  });

  it("flags low-effort text: repeated characters, identical answers, or nothing but a few letters", () => {
    expect(qualityFlags(survey, make({ ...varied, why: "aaaaaa" })).flags).toEqual(["lowEffort"]);
    expect(qualityFlags(survey, make({ ...varied, why: "same", more: "SAME" })).flags).toEqual(["lowEffort"]);
    expect(qualityFlags(survey, make({ ...varied, why: "ok", more: "no" })).flags).toEqual(["lowEffort"]);
    expect(qualityFlags(survey, make({ ...varied, why: "Thoughtful reply", more: "Another one" })).flags).toEqual([]);
    expect(qualityFlags(survey, make({ grid: varied.grid, why: "ok" })).flags).toEqual([]);
  });

  it("flags a failed attention check, not a passed one", () => {
    expect(qualityFlags(survey, make({ ...varied, check: "first" })).flags).toEqual(["attentionFailed"]);
    expect(qualityFlags(survey, make({ ...varied, check: "third" })).flags).toEqual([]);
    const skipped = make(varied);
    delete skipped.answers.check;
    expect(qualityFlags(survey, skipped).flags).toEqual(["attentionFailed"]);
  });

  it("reports for a list, and reads what is stored", () => {
    const list = [...[60, 61, 62, 63, 64].map((s, i) => make(varied, s, `2026-03-0${i + 1}T10:00:00Z`)), make({ ...varied, grid: { a: "1", b: "1", c: "1", d: "1", e: "1" }, check: "first", more: "x" }, 5, "2026-03-09T10:00:00Z")];
    const report = qualityReport(survey, list);
    expect(report.get(list[5]!.id)!.flags).toEqual(["speeder", "straightline", "attentionFailed"]);
    expect(report.get(list[0]!.id)!.flags).toEqual([]);
    expect(storedFlags({ ...list[0]!, meta: { quality: { flags: ["speeder", "bogus"] } } })).toEqual(["speeder"]);
    expect(storedFlags(list[0]!)).toEqual([]);
  });
});
