import { describe, expect, it } from "vitest";
import { SurveySchema, buildReport, failedAttention, isStraightlining, personalKeys, qualityFlags, reportPersonalData, scoringReadsPersonal, withoutPersonalAnswers, type Survey, type SurveyResponse } from "../src/index.js";

const survey = SurveySchema.parse({
  schemaVersion: 1,
  id: "r",
  title: "R",
  settings: { reportMinimum: 3 },
  pages: [
    {
      id: "p1",
      elements: [
        { id: "team", type: "single-choice", title: "Team", choices: [{ value: "a", label: "A" }, { value: "b", label: "B" }, { value: "c", label: "C" }] },
        { id: "mood", type: "single-choice", title: "Mood", choices: [{ value: "up", label: "Up" }, { value: "down", label: "Down" }] },
        { id: "name", type: "text", title: "Name", pii: true },
        { id: "why", type: "comment", title: "Why" },
        { id: "pin", type: "single-choice", title: "Pin", pii: true, choices: [{ value: "x", label: "X" }, { value: "y", label: "Y" }] },
      ],
    },
  ],
});

const make = (n: number, team: string, mood: string): SurveyResponse[] =>
  Array.from({ length: n }, (_, i) => ({ id: `${team}${mood}${i}`, surveyId: "r", createdAt: "2026-01-01T00:00:00Z", answers: { team, mood, name: "Ann", why: "secret", pin: "x" } }));

describe("buildReport", () => {
  const responses = [...make(6, "a", "up"), ...make(2, "b", "down"), ...make(1, "c", "up")];

  it("shows counts but never answers, text or personal data", () => {
    const report = buildReport(survey, responses, { crossTabs: [{ row: "team", column: "mood" }, { row: "team", column: "pin" }] });
    expect(report.minimum).toBe(3);
    expect(report.base).toBe(9);
    expect(report.questions.map((q) => q.id)).toEqual(["team", "mood"]);
    expect(report.hiddenQuestions).toBe(3);
    // Groups of 2 and 1 are under the minimum of 3: their counts are hidden, the 6 is shown.
    expect(report.questions[0]!.counts).toEqual([
      { value: "a", label: "A", count: 6 },
      { value: "b", label: "B", count: null },
      { value: "c", label: "C", count: null },
    ]);
    const text = JSON.stringify(report);
    expect(text).not.toContain("secret");
    expect(text).not.toContain("Ann");
    // A cross-tab with a personal-data question is not built.
    expect(report.crossTabs[1]).toEqual({ row: "team", column: "pin", hidden: true });
  });

  it("hides small cells and totals in a cross-tab", () => {
    const table = buildReport(survey, responses, { crossTabs: [{ row: "team", column: "mood" }] }).crossTabs[0] as { cells: { count: number; hidden?: true }[][]; rowTotals: number[]; columnTotals: number[] };
    expect(table.cells[1]![1]).toMatchObject({ count: 0, hidden: true });
    expect(table.cells[2]![0]).toMatchObject({ count: 0, hidden: true });
    // The "up" column (7) minus A's 6 would give back C's 1, so the 6 and then the totals that follow are hidden too (S25).
    expect(table.cells[0]![0]).toMatchObject({ count: 0, hidden: true });
    expect(table.rowTotals).toEqual([0, 0, 0]);
    expect(table.columnTotals).toEqual([0, 0]);
  });

  it("returns nothing, not even the size of the group, when a filter leaves fewer responses than the minimum", () => {
    const filtered = buildReport(survey, responses, { where: { question: "team", op: "eq", value: "b" } });
    expect(filtered).toMatchObject({ suppressed: true, questions: [], crossTabs: [] });
    expect(filtered).not.toHaveProperty("base");
    expect(buildReport(survey, responses, { from: "2030-01-01" }).suppressed).toBe(true);
  });

  it("takes the minimum from the survey, with 5 as the default, and lets a caller raise it", () => {
    const plain = SurveySchema.parse({ ...survey, settings: undefined });
    expect(buildReport(plain, responses).minimum).toBe(5);
    expect(buildReport(survey, responses, {}, 7).questions[0]!.counts![0]!.count).toBeNull();
  });
});

describe("what evaluates personal answers", () => {
  const survey = (elements: unknown[]) => ({ schemaVersion: 1, id: "s", title: "S", pages: [{ id: "p", elements }] }) as Survey;
  const secret = { id: "secret", type: "text", title: "Secret", pii: true };

  it("makes no quality flag from them", () => {
    const rows = ["a", "b", "c"].map((value) => ({ value, label: value }));
    const asked = survey([{ ...secret, attentionCheck: { expected: "no" } }, { id: "grid", type: "matrix", title: "G", pii: true, rows, columns: rows }]);
    const answers = { secret: "yes", grid: { a: "a", b: "a", c: "a" } };
    expect(failedAttention(asked, answers)).toBe(false);
    expect(isStraightlining(asked, answers, 3)).toBe(false);
    // Also when only the response still knows that it was personal.
    const { pii: _pii, ...plain } = secret;
    const response = { id: "r", surveyId: "s", createdAt: "2026-01-01T00:00:00.000Z", answers: { secret: "yes" }, piiKeys: ["secret"] };
    expect(qualityFlags(survey([{ ...plain, attentionCheck: { expected: "no" } }]), response).flags).toEqual([]);
  });

  it("leaves them out of the answers, and tells whether a score rests on them", () => {
    const asked = survey([secret, { id: "copy", type: "computed", title: "C", expr: "{secret}" }, { id: "open", type: "text", title: "Open" }]);
    expect(withoutPersonalAnswers(asked, { secret: "x", copy: "x", open: "y" })).toEqual({ open: "y" });
    const quiz = (element: object) => survey([secret, { id: "q", type: "text", title: "Q", ...element }]);
    for (const [element, reads] of [[{ correctAnswer: "a" }, false], [{ visibleIf: { question: "secret", op: "eq", value: "x" } }, true]] as const) {
      const s = quiz(element);
      expect(scoringReadsPersonal(s, personalKeys([s]))).toBe(reads);
    }
  });
});

describe("reportPersonalData", () => {
  const survey: Survey = {
    schemaVersion: 1,
    id: "s",
    title: "S",
    hiddenFields: ["mail", "campaign"],
    variables: [{ name: "who", expr: "{mail}" }, { name: "domain", expr: "{email}" }],
    triggers: [{ when: { question: "email", op: "contains", value: "a" }, action: { type: "setValue", question: "flag", value: "yes" } }],
    pages: [
      {
        id: "p",
        elements: [
          { id: "plain", type: "single-choice", title: "Plain", choices: [{ value: "a", label: "A" }] },
          { id: "email", type: "text", title: "Email", pii: true, defaultExpr: "{who}" },
          { id: "picks", type: "multiple-choice", title: "Picks", pii: true, choices: [{ value: "a", label: "A" }], other: {} },
          { id: "carried", type: "dropdown", title: "Carried", choicesFrom: { question: "picks" } },
          { id: "copy", type: "computed", title: "Copy", expr: "{domain}" },
          { id: "flag", type: "text", title: "Flag" },
          { id: "people", type: "panel", repeat: {}, elements: [{ id: "name", type: "text", title: "Name", pii: true }, { id: "age", type: "text", inputType: "number", title: "Age" }] },
          { id: "ages", type: "computed", title: "Ages", expr: "sum({people.age})" },
        ],
      },
    ],
  };

  it("takes in what is worked out from a personal question, and the hidden field that fills one", () => {
    const { keys } = reportPersonalData([survey]);
    for (const key of ["email", "picks", "picks.other", "carried", "domain", "copy", "flag", "people", "name", "who"]) expect(keys.has(key), key).toBe(true);
    for (const key of ["plain", "age", "ages"]) expect(keys.has(key), key).toBe(false);
    expect(reportPersonalData([survey], { hidden: { mail: "x" } }).field).toBe("hidden");
    expect(reportPersonalData([survey], { hidden: { campaign: "x" } }).field).toBeNull();
    expect(reportPersonalData([survey], { where: { not: { any: [{ all: [{ expr: "{people.name} = 'x'" }] }] } } }).field).toBe("where");
    expect(reportPersonalData([survey], { where: { question: "plain", op: "eq", value: "a" } }).field).toBeNull();
  });

  it("keeps what was recorded or personal in another definition", () => {
    const none: Survey = { schemaVersion: 1, id: "s", title: "S", pages: [{ id: "p", elements: [{ id: "phone", type: "text", title: "Phone" }] }] };
    const marked: Survey = { ...none, pages: [{ id: "p", elements: [{ id: "phone", type: "text", title: "Phone", pii: true }] }] };
    const where = { question: "phone", op: "eq" as const, value: "1" };
    expect(reportPersonalData([none], { where }).field).toBeNull();
    expect(reportPersonalData([none, marked], { where }).field).toBe("where");
    expect(reportPersonalData([none], { where }, ["phone"]).field).toBe("where");
  });
});
