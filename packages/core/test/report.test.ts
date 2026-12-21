import { describe, expect, it } from "vitest";
import { SurveySchema, buildReport, type SurveyResponse } from "../src/index.js";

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

  it("returns nothing but the base when a filter leaves fewer responses than the minimum", () => {
    const filtered = buildReport(survey, responses, { where: { question: "team", op: "eq", value: "b" } });
    expect(filtered).toMatchObject({ suppressed: true, base: 2, questions: [], crossTabs: [] });
    expect(buildReport(survey, responses, { from: "2030-01-01" }).suppressed).toBe(true);
  });

  it("takes the minimum from the survey, with 5 as the default, and lets a caller raise it", () => {
    const plain = SurveySchema.parse({ ...survey, settings: undefined });
    expect(buildReport(plain, responses).minimum).toBe(5);
    expect(buildReport(survey, responses, {}, 7).questions[0]!.counts![0]!.count).toBeNull();
  });
});
