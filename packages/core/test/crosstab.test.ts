import { describe, expect, it } from "vitest";
import { SurveySchema, createSurvey, chiSquareP, crossTab, crossTabQuestions, funnel, metricTrend, normalCdf, timingSummary, twoSidedP, type SurveyResponse } from "../src/index.js";

const choices = (...values: string[]) => values.map((v) => ({ value: v, label: v.toUpperCase() }));

const survey = SurveySchema.parse({
  schemaVersion: 1,
  id: "x",
  title: "X",
  pages: [
    {
      id: "p1",
      title: "One",
      elements: [
        { id: "collar", type: "single-choice", title: "Collar", choices: choices("white", "blue", "none") },
        { id: "hood", type: "dropdown", title: "Neighbourhood", choices: choices("a", "b", "c", "d") },
        { id: "likes", type: "multiple-choice", title: "Likes", choices: choices("x", "y") },
        { id: "tag", type: "tags", title: "Tags", choices: choices("t1", "t2") },
      ],
    },
    {
      id: "p2",
      title: "Two",
      elements: [
        { id: "pic", type: "image-choice", title: "Pic", choices: [{ value: "c1", label: "Cat", imageUrl: "/a.png" }, { value: "c2", label: "Dog", imageUrl: "/b.png" }] },
        { id: "yes", type: "boolean", title: "Yes?" },
        { id: "nps", type: "rating", title: "NPS", min: 0, max: 10, metric: "nps" },
        { id: "free", type: "text", title: "Free" },
      ],
    },
  ],
});

const resp = (i: number, answers: SurveyResponse["answers"], extra: Partial<SurveyResponse> = {}): SurveyResponse => ({
  id: String(i),
  surveyId: "x",
  createdAt: new Date(Date.UTC(2026, 0, i)).toISOString(),
  answers,
  ...extra,
});

describe("statistics against published values", () => {
  it("matches the chi-square critical values at 5%", () => {
    for (const [statistic, df] of [
      [3.841, 1],
      [5.991, 2],
      [11.07, 5],
      [18.307, 10],
    ] as const) {
      expect(chiSquareP(statistic, df)).toBeCloseTo(0.05, 3);
    }
    expect(chiSquareP(0, 3)).toBe(1);
  });

  it("matches the normal distribution", () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 6);
    expect(normalCdf(1.96)).toBeCloseTo(0.975, 4);
    expect(twoSidedP(1.96)).toBeCloseTo(0.05, 3);
    expect(twoSidedP(2.5758)).toBeCloseTo(0.01, 4);
  });

  it("reproduces the worked chi-square example (collar by neighbourhood)", () => {
    // The standard textbook table: χ² = 24.5712 with 6 degrees of freedom, p = 0.000413.
    const table: Record<string, number[]> = { white: [90, 60, 104, 95], blue: [30, 50, 51, 20], none: [30, 40, 45, 35] };
    const hoods = ["a", "b", "c", "d"];
    const responses: SurveyResponse[] = [];
    for (const [collar, counts] of Object.entries(table)) counts.forEach((n, h) => { for (let k = 0; k < n; k++) responses.push(resp(responses.length + 1, { collar, hood: hoods[h]! })); });
    const t = crossTab(survey, responses, "collar", "hood")!;
    expect(t.base).toBe(650);
    expect(t.rowTotals).toEqual([349, 151, 150]);
    expect(t.columnTotals).toEqual([150, 150, 200, 150]);
    expect(t.chiSquare!.df).toBe(6);
    expect(t.chiSquare!.statistic).toBeCloseTo(24.5712, 3);
    expect(t.chiSquare!.p).toBeCloseTo(0.000413, 5);
    expect(t.cells[0]![0]!.expected).toBeCloseTo(80.54, 2);
    expect(t.cells[0]![0]!.rowPercent).toBeCloseTo(25.8, 1);
  });
});

describe("crossTab", () => {
  it("marks a column whose share differs from the others", () => {
    // Everyone in column A is white collar, everyone elsewhere is blue: a clear difference.
    const responses: SurveyResponse[] = [];
    for (let i = 0; i < 40; i++) responses.push(resp(i + 1, { collar: "white", hood: "a" }));
    for (let i = 0; i < 40; i++) responses.push(resp(i + 41, { collar: "blue", hood: "b" }));
    const t = crossTab(survey, responses, "collar", "hood")!;
    expect(t.cells[0]![0]!.differs).toBe("higher");
    expect(t.cells[0]![1]!.differs).toBe("lower");
    expect(t.cells[0]![0]!.p!).toBeLessThan(0.001);
    const same: SurveyResponse[] = [];
    for (let i = 0; i < 40; i++) same.push(resp(i + 1, { collar: i % 2 ? "white" : "blue", hood: i % 4 < 2 ? "a" : "b" }));
    const flat = crossTab(survey, same, "collar", "hood")!;
    expect(flat.cells.flat().every((c) => c.differs === undefined)).toBe(true);
  });

  it("counts every choice-like type, ignoring unanswered pairs and partial responses", () => {
    expect(crossTabQuestions(survey).map((q) => q.id)).toEqual(["collar", "hood", "likes", "tag", "pic", "yes", "nps"]);
    const responses = [
      resp(1, { collar: "white", hood: "a", likes: ["x", "y"], tag: ["t1"], pic: "c1", yes: true, nps: 9 }),
      resp(2, { collar: "blue", hood: "b", likes: ["y"], tag: [], pic: "c2", yes: false, nps: 3 }),
      resp(3, { collar: "white", likes: ["x"], yes: true }),
      resp(4, { collar: "white", hood: "a", yes: true }, { status: "partial" }),
    ];
    const count = (row: string, col: string) => crossTab(survey, responses, row, col)!;
    expect(count("collar", "hood").base).toBe(2);
    expect(count("collar", "hood").chiSquare).toMatchObject({ statistic: 2, df: 1, smallCells: 4 }); // a tiny table: every cell is flagged
    // Multiple choice: a response counts in each chosen column, and there is no chi-square.
    const m = count("collar", "likes");
    expect(m.cells[0]!.map((c) => c.count)).toEqual([2, 1]);
    expect(m.chiSquare).toBeUndefined();
    expect(count("tag", "collar").cells[0]!.map((c) => c.count)).toEqual([1, 0, 0]);
    expect(count("pic", "yes").cells.map((r) => r.map((c) => c.count))).toEqual([[1, 0], [0, 1]]);
    expect(count("nps", "collar").base).toBe(2);
    expect(count("nps", "collar").rows).toHaveLength(11);
    expect(count("yes", "collar").columns.map((c) => c.value)).toEqual(["white", "blue", "none"]);
    expect(crossTab(survey, responses, "collar", "hood", { status: "all" })!.base).toBe(3);
  });

  it("returns null for questions that are not cross-tabulated", () => {
    expect(crossTab(survey, [], "free", "collar")).toBeNull();
    expect(crossTab(survey, [], "nope", "collar")).toBeNull();
  });
});

describe("timing and funnel", () => {
  it("summarises seconds per page and ignores nonsense", () => {
    const times = (a: number, b: unknown) => ({ meta: { timings: { p1: a, p2: b } } });
    const rows = timingSummary(survey, [resp(1, {}, times(10, 20)), resp(2, {}, times(20, -1)), resp(3, {}, times(30, "x")), resp(4, {}, times(40, 5))]);
    const p1 = rows.find((r) => r.id === "p1")!;
    expect(p1).toMatchObject({ kind: "page", n: 4, mean: 25, median: 25 });
    expect(p1.p90).toBeCloseTo(37, 5);
    expect(rows.find((r) => r.id === "p2")).toMatchObject({ n: 2, mean: 12.5 });
  });

  it("counts where partial responses stopped", () => {
    const steps = funnel(survey, [resp(1, { collar: "white", yes: true }), resp(2, { collar: "blue" }, { status: "partial" }), resp(3, { yes: true }, { status: "partial" }), resp(4, {}, { status: "partial" })]);
    expect(steps.map((s) => s.reached)).toEqual([3, 2]);
    expect(steps[1]!.dropPercent).toBeCloseTo(33.3, 1);
  });

  it("records timings from the runner", async () => {
    let clock = 0;
    let sent: { meta?: Record<string, unknown> } | undefined;
    const model = createSurvey({ survey, now: () => new Date(clock), storage: { saveResponse: async (_id: string, r: never) => { sent = r; return undefined as never; } } as never });
    clock = 4000;
    model.next();
    clock = 10500;
    await model.complete();
    expect(sent!.meta!.timings).toEqual({ p1: 4, p2: 6.5 });
  });
});

describe("metricTrend", () => {
  it("groups an NPS question by day, week and month", () => {
    const responses = [resp(1, { nps: 10 }), resp(2, { nps: 9 }), resp(8, { nps: 2 }), resp(40, { nps: 7 })];
    const days = metricTrend(survey, responses, "nps", "day");
    expect(days.map((d) => d.period)).toEqual(["2026-01-01", "2026-01-02", "2026-01-08", "2026-02-09"]);
    const weeks = metricTrend(survey, responses, "nps", "week");
    expect(weeks.map((w) => [w.period, w.n])).toEqual([["2025-12-29", 2], ["2026-01-05", 1], ["2026-02-09", 1]]);
    const months = metricTrend(survey, responses, "nps", "month");
    expect(months.map((m) => [m.period, m.n])).toEqual([["2026-01", 3], ["2026-02", 1]]);
    expect(metricTrend(survey, responses, "collar", "day")).toEqual([]);
  });
});
