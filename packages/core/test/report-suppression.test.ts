import { describe, expect, it } from "vitest";
import { SurveySchema, buildReport, crossTab, summarizeResponses, type Report, type SurveyResponse } from "../src/index.js";

// Audit S25 (M93): a shared report hides a count under its minimum, but the question's total, the other counts, the
// average or a cross-tab's totals and percentages must not give it back by subtraction.

const survey = SurveySchema.parse({
  schemaVersion: 1,
  id: "s25",
  title: "S25",
  pages: [
    {
      id: "p1",
      elements: [
        { id: "team", type: "single-choice", title: "Team", choices: ["a", "b", "c", "d"].map((v) => ({ value: v, label: v.toUpperCase() })) },
        { id: "score", type: "rating", title: "Score", min: 1, max: 5 },
        { id: "nps", type: "rating", title: "NPS", min: 0, max: 10, metric: "nps" },
        { id: "site", type: "single-choice", title: "Site", choices: ["x", "y", "z"].map((v) => ({ value: v, label: v.toUpperCase() })) },
        { id: "mood", type: "single-choice", title: "Mood", choices: [{ value: "up", label: "Up" }, { value: "down", label: "Down" }] },
      ],
    },
  ],
});

let seq = 0;
const respond = (answers: Record<string, unknown>, n = 1): SurveyResponse[] =>
  Array.from({ length: n }, () => ({ id: `r${seq++}`, surveyId: "s25", createdAt: "2026-01-01T00:00:00Z", answers }));
/** Responses that answer one question only, `counts[value]` times each. */
const answering = (question: string, counts: Record<string, number>, numeric = false) =>
  Object.entries(counts).flatMap(([value, n]) => respond({ [question]: numeric ? Number(value) : value }, n));
/** Responses for a site × mood table, given as rows of [up, down]. */
const table = (rows: [number, number][]) =>
  rows.flatMap(([up, down], i) => [...respond({ site: "xyz"[i], mood: "up" }, up), ...respond({ site: "xyz"[i], mood: "down" }, down)]);

type ReportTable = Exclude<Report["crossTabs"][number], { hidden: true }>;

/**
 * Every value the hidden count of `target` can have, given only what the report shows of the question: its
 * `answered`, the counts left visible (a hidden count is at least 1, since a 0 is shown), and the average if it is
 * there. More than one value means the count cannot be worked out.
 */
function possibleCounts(q: Report["questions"][number], target: string): Set<number> {
  const counts = q.counts!;
  const unknown = counts.filter((c) => c.count === null);
  const known = counts.filter((c) => c.count !== null).reduce((a, c) => a + c.count!, 0);
  const found = new Set<number>();
  const walk = (i: number, values: number[], left: number) => {
    if (i === unknown.length) {
      if (left !== 0) return;
      if (q.average !== undefined) {
        const all = counts.map((c) => (c.count === null ? values[unknown.indexOf(c)]! : c.count));
        const mean = all.reduce((a, n, k) => a + n * Number(counts[k]!.value), 0) / q.answered;
        if (Math.abs(mean - q.average) > 1e-9) return;
      }
      found.add(values[unknown.findIndex((c) => c.value === target)]!);
      return;
    }
    for (let v = 1; v <= left; v++) walk(i + 1, [...values, v], left - v);
  };
  walk(0, [], q.answered - known);
  return found;
}

/**
 * Every value cell `[row, column]` of a shared cross-tab can have, given only what the report shows: a hidden cell
 * is at least 1, a total shown as 0 next to a hidden cell is hidden, and every visible total, percentage and expected
 * count must come out of the cells as `crossTab` computes it.
 */
function possibleCells(t: ReportTable, target: [number, number]): Set<number> {
  const R = t.rows.length;
  const C = t.columns.length;
  const hiddenCells: [number, number][] = [];
  t.cells.forEach((line, i) => line.forEach((c, j) => c.hidden && hiddenCells.push([i, j])));
  const rowHidden = (i: number) => t.rowTotals[i] === 0 && t.cells[i]!.some((c) => c.hidden);
  const colHidden = (j: number) => t.columnTotals[j] === 0 && t.cells.some((line) => line[j]!.hidden);
  const round1 = (x: number) => Math.round(x * 10) / 10;
  const found = new Set<number>();
  const grid = t.cells.map((line) => line.map((c) => (c.hidden ? 0 : c.count)));
  const check = () => {
    const rt = grid.map((line) => line.reduce((a, b) => a + b, 0));
    const ct = Array.from({ length: C }, (_, j) => grid.reduce((a, line) => a + line[j]!, 0));
    const grand = rt.reduce((a, b) => a + b, 0);
    if (grand !== t.base) return;
    for (let i = 0; i < R; i++) if (!rowHidden(i) && rt[i] !== t.rowTotals[i]) return;
    for (let j = 0; j < C; j++) if (!colHidden(j) && ct[j] !== t.columnTotals[j]) return;
    for (let i = 0; i < R; i++)
      for (let j = 0; j < C; j++) {
        const c = t.cells[i]![j]!;
        if (c.hidden) continue;
        if (c.rowPercent !== undefined && c.rowPercent !== (rt[i] ? round1((c.count / rt[i]!) * 100) : 0)) return;
        if (c.columnPercent !== undefined && c.columnPercent !== (ct[j] ? round1((c.count / ct[j]!) * 100) : 0)) return;
        if (c.expected !== undefined && c.expected !== Math.round(((rt[i]! * ct[j]!) / grand) * 100) / 100) return;
      }
    found.add(grid[target[0]]![target[1]]!);
  };
  const walk = (k: number, used: number) => {
    if (k === hiddenCells.length) return check();
    const [i, j] = hiddenCells[k]!;
    for (let v = 1; used + v <= t.base; v++) {
      grid[i]![j] = v;
      // Prune: once a row's last hidden cell is set, its visible total must already match.
      const lastInRow = !hiddenCells.slice(k + 1).some(([r]) => r === i);
      const sum = grid[i]!.reduce((a, b) => a + b, 0);
      if (lastInRow && !rowHidden(i) && sum !== t.rowTotals[i]) {
        if (sum > t.rowTotals[i]!) break;
        continue;
      }
      walk(k + 1, used + v);
    }
    grid[i]![j] = 0;
  };
  walk(0, 0);
  return found;
}

/** Each row (its cells and total), column, and line of totals hides none of its figures or at least two. */
function linesHideNoneOrTwo(t: ReportTable) {
  const hiddenTotal = (n: number, cells: { hidden?: true }[]) => n === 0 && cells.some((c) => c.hidden);
  const rows = t.cells.map((line, i) => line.filter((c) => c.hidden).length + (hiddenTotal(t.rowTotals[i]!, line) ? 1 : 0));
  const columns = t.columns.map((_, j) => {
    const line = t.cells.map((l) => l[j]!);
    return line.filter((c) => c.hidden).length + (hiddenTotal(t.columnTotals[j]!, line) ? 1 : 0);
  });
  const rowTotals = t.rowTotals.filter((n, i) => hiddenTotal(n, t.cells[i]!)).length;
  const columnTotals = t.columnTotals.filter((n, j) => hiddenTotal(n, t.cells.map((l) => l[j]!))).length;
  for (const n of [...rows, ...columns, rowTotals, columnTotals]) expect(n === 0 || n >= 2).toBe(true);
}

describe("shared reports: a hidden count cannot be worked out from the rest (audit S25, M93)", () => {
  it("hides the next-smallest count too when a question has exactly one small count", () => {
    const report = buildReport(survey, answering("team", { a: 8, b: 6, c: 2 }), {}, 5);
    const team = report.questions.find((q) => q.id === "team")!;
    expect(team.answered).toBe(16);
    expect(team.counts!.map((c) => c.count)).toEqual([8, null, null, 0]);
    // 16 answered, 8 visible: C and B share 8 between them, and C could be anything from 1 to 7.
    expect(possibleCounts(team, "c").size).toBeGreaterThan(1);
    expect(possibleCounts(team, "b").size).toBeGreaterThan(1);
  });

  it("leaves a question alone when two or more counts are already hidden", () => {
    const team = buildReport(survey, answering("team", { a: 9, b: 3, c: 2 }), {}, 5).questions.find((q) => q.id === "team")!;
    expect(team.counts!.map((c) => c.count)).toEqual([9, null, null, 0]);
    expect(possibleCounts(team, "c").size).toBeGreaterThan(1);
  });

  it("gives no average for a question with a hidden count, since the average would solve for it", () => {
    const report = buildReport(survey, answering("score", { 2: 2, 3: 6, 4: 9, 5: 8 }, true), {}, 5);
    const score = report.questions.find((q) => q.id === "score")!;
    expect(score.counts!.map((c) => c.count)).toEqual([0, null, null, 9, 8]);
    expect(score.average).toBeUndefined();
    expect(possibleCounts(score, "2").size).toBeGreaterThan(1);
  });

  it("gives no score (NPS, CSAT, …) for a question with a hidden count", () => {
    const report = buildReport(survey, answering("nps", { 0: 6, 3: 2, 7: 7, 9: 8, 10: 6 }, true), {}, 5);
    const nps = report.questions.find((q) => q.id === "nps")!;
    expect(nps.counts!.filter((c) => c.count === null).map((c) => c.value)).toEqual(["0", "3"]);
    expect(nps.metric).toBeUndefined();
    expect(nps.average).toBeUndefined();
  });

  it("hides cells of a cross-tab until no row or column gives a hidden one back", () => {
    const report = buildReport(survey, table([[6, 4], [5, 1], [3, 3]]), { crossTabs: [{ row: "site", column: "mood" }] }, 3);
    const t = report.crossTabs[0] as ReportTable;
    linesHideNoneOrTwo(t);
    expect(t.cells[0]!.map((c) => c.count)).toEqual([6, 4]);
    expect(t.cells[1]![1]!.hidden).toBe(true);
    // The 1 in row Y could be 1, 2 or 3 for all the report shows.
    expect(possibleCells(t, [1, 1]).size).toBeGreaterThan(1);
    expect(t.chiSquare).toBeUndefined();
  });

  it("leaves out a visible cell's percentages and expected count when its row or column total is hidden", () => {
    const report = buildReport(survey, table([[6, 4], [3, 3], [2, 0]]), { crossTabs: [{ row: "site", column: "mood" }] }, 3);
    const t = report.crossTabs[0] as ReportTable;
    linesHideNoneOrTwo(t);
    // Row Z's total (2) is hidden; its visible 0 must not carry an expected count of 2 × 7 / 18.
    const zero = t.cells[2]![1]!;
    expect(zero).toMatchObject({ count: 0 });
    expect(zero.hidden).toBeUndefined();
    expect(zero.expected).toBeUndefined();
    expect(zero.rowPercent).toBeUndefined();
    expect(zero.p).toBeUndefined();
    expect(possibleCells(t, [2, 0]).size).toBeGreaterThan(1);
    expect(t.chiSquare).toBeUndefined();
  });

  it("changes nothing in a report with no count under the minimum", () => {
    const responses = [
      ...respond({ team: "a", score: 4, nps: 9, site: "x", mood: "up" }, 6),
      ...respond({ team: "b", score: 2, nps: 3, site: "y", mood: "down" }, 5),
      ...respond({ team: "a", score: 5, nps: 10, site: "y", mood: "up" }, 7),
    ];
    const report = buildReport(survey, responses, { crossTabs: [{ row: "site", column: "mood" }] }, 5);
    const summaries = summarizeResponses(survey, responses, 0);
    for (const q of report.questions) {
      const s = summaries.find((x) => x.question.id === q.id)!;
      expect(q.counts).toEqual(s.counts);
      expect(q.average).toBe(s.average);
      expect(q.metric).toEqual(s.metric);
    }
    expect(report.questions.find((q) => q.id === "nps")!.metric).toBeDefined();
    expect(report.crossTabs[0]).toEqual(crossTab(survey, responses, "site", "mood", { status: "all" }));
  });
});
