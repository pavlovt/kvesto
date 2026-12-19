import { describe, expect, it } from "vitest";
import { SurveySchema, completionStats, quizScores, summarizeResponses, type SurveyResponse } from "../src/index.js";
import { advancedSurvey, feedbackSurvey } from "./fixtures.js";

const r = (answers: SurveyResponse["answers"], i: number): SurveyResponse => ({
  id: String(i),
  surveyId: "feedback",
  createdAt: new Date(i).toISOString(),
  answers,
});

describe("summarizeResponses", () => {
  it("counts choices, averages ratings and samples text", () => {
    const survey = SurveySchema.parse(feedbackSurvey);
    const summary = summarizeResponses(survey, [
      r({ email: "a@x.io", role: "dev", score: 8 }, 1),
      r({ email: "b@x.io", role: "dev", score: 10, comment: "Great" }, 2),
      r({ email: "c@x.io", role: "pm" }, 3),
    ]);
    const byId = Object.fromEntries(summary.map((s) => [s.question.id, s]));

    expect(byId.role!.counts).toEqual([
      { value: "dev", label: "Developer", count: 2 },
      { value: "pm", label: "Product manager", count: 1 },
    ]);
    expect(byId.score!.answered).toBe(2);
    expect(byId.score!.average).toBe(9);
    expect(byId.comment!.samples).toEqual(["Great"]);
  });
});

describe("summarizeResponses for new types", () => {
  it("counts matrix cells, averages ranks and lists files", () => {
    const survey = SurveySchema.parse(advancedSurvey);
    const file = { name: "a.png", type: "image/png", size: 3, url: "u" };
    const summary = summarizeResponses(survey, [
      r({ role: "dev", quality: { speed: "good", support: "ok" }, priorities: ["speed", "docs", "price"], screenshot: [file] }, 1),
      r({ role: "dev", quality: { speed: "good" }, priorities: ["docs", "speed", "price"] }, 2),
      r({ role: "dev", quality: { speed: "poor" }, priorities: ["speed", "price", "docs"], screenshot: [file, file] }, 3),
    ]);
    const byId = Object.fromEntries(summary.map((s) => [s.question.id, s]));

    expect(byId.quality!.matrix![0]).toEqual({
      value: "speed",
      label: "Speed",
      answered: 3,
      counts: [
        { value: "poor", label: "Poor", count: 1 },
        { value: "ok", label: "OK", count: 0 },
        { value: "good", label: "Good", count: 2 },
      ],
    });
    expect(byId.quality!.matrix![1]!.answered).toBe(1);

    const ranking = byId.priorities!.ranking!;
    expect(ranking.map((x) => x.value)).toEqual(["speed", "docs", "price"]);
    expect(ranking[0]).toMatchObject({ averageRank: 4 / 3, firstPlace: 2 });

    expect(byId.screenshot!.fileCount).toBe(3);
    expect(byId.screenshot!.answered).toBe(2);
  });
});

describe("score presets", () => {
  const metricOf = (min: number, max: number, metric: string, values: number[]) => {
    const survey = SurveySchema.parse({ schemaVersion: 1, id: "s", title: "S", pages: [{ id: "p", elements: [{ id: "q", type: "rating", title: "Q", min, max, metric }] }] });
    return summarizeResponses(survey, values.map((v, i) => r({ q: v }, i + 1)))[0]!.metric!;
  };

  it("NPS is the share of promoters (9–10) minus the share of detractors (0–6)", () => {
    const m = metricOf(0, 10, "nps", [10, 9, 9, 8, 7, 6, 3, 0, 10, 5]);
    expect(m.parts).toEqual([
      { key: "promoters", count: 4, percent: 40 },
      { key: "passives", count: 2, percent: 20 },
      { key: "detractors", count: 4, percent: 40 },
    ]);
    expect(m.score).toBe(0);
    expect(metricOf(0, 10, "nps", [10, 10, 9, 7]).score).toBe(75);
    expect(metricOf(0, 10, "nps", [0, 1, 2, 8]).score).toBe(-75);
  });

  it("CSAT is the share of the top two points", () => {
    const m = metricOf(1, 5, "csat", [5, 4, 4, 3, 2, 1, 5, 5]);
    expect(m.score).toBe(62.5);
    expect(m.unit).toBe("%");
    expect(m.parts.map((p) => p.count)).toEqual([5, 1, 2]);
  });

  it("CES is the average, with the share agreeing", () => {
    const m = metricOf(1, 7, "ces", [7, 6, 5, 2, 1, 7]);
    expect(m.score).toBe(4.7);
    expect(m.unit).toBe("avg");
    expect(m.parts[0]).toEqual({ key: "agree", count: 3, percent: 50 });
  });

  it("Likert reports who agrees and who disagrees, on any scale of three points or more", () => {
    const m = metricOf(1, 7, "likert", [7, 6, 4, 2, 1, 1]);
    expect(m.score).toBe(33.3);
    expect(m.parts.map((p) => p.key)).toEqual(["top", "middle", "bottom"]);
    expect(m.parts[2]!.count).toBe(3);
  });

  it("has no score without answers, and the schema checks the scale", () => {
    const survey = SurveySchema.parse({ schemaVersion: 1, id: "s", title: "S", pages: [{ id: "p", elements: [{ id: "q", type: "rating", title: "Q", min: 0, max: 10, metric: "nps" }] }] });
    expect(summarizeResponses(survey, [r({}, 1)])[0]!.metric).toBeUndefined();
    const bad = SurveySchema.safeParse({ schemaVersion: 1, id: "s", title: "S", pages: [{ id: "p", elements: [{ id: "q", type: "rating", title: "Q", min: 1, max: 5, metric: "nps" }] }] });
    expect(bad.success).toBe(false);
    const two = SurveySchema.safeParse({ schemaVersion: 1, id: "s", title: "S", pages: [{ id: "p", elements: [{ id: "q", type: "rating", title: "Q", min: 1, max: 2, metric: "likert" }] }] });
    expect(two.success).toBe(false);
  });
});

describe("completionStats", () => {
  const survey = SurveySchema.parse({
    schemaVersion: 1,
    id: "s",
    title: "S",
    pages: [
      {
        id: "p",
        elements: [
          { id: "score", type: "rating", title: "Score" },
          { id: "email", type: "text", title: "Email", visibleIf: { question: "score", op: "lt", value: 3 } },
          { id: "comment", type: "text", title: "Comment" },
        ],
      },
    ],
  });
  const done = (answers: SurveyResponse["answers"], i: number): SurveyResponse => ({ ...r(answers, i), status: "complete" });
  const counts = (stats: ReturnType<typeof completionStats>) => Object.fromEntries(stats.reached.map((q) => [q.id, q.count]));

  it("does not count a question that was hidden for a response as reached by it", () => {
    const stats = completionStats(survey, [done({ score: 5, comment: "a" }, 1), done({ score: 5 }, 2), done({ score: 2, email: "c@x.io" }, 3)]);
    expect(stats.completed).toBe(3);
    expect(counts(stats)).toEqual({ score: 3, email: 1, comment: 3 });
  });

  it("counts a partial response up to its last answer, and only the questions it could see", () => {
    const stats = completionStats(survey, [
      { ...r({ score: 2 }, 1), status: "partial" },
      { ...r({ score: 5, comment: "x" }, 2), status: "partial" },
      { ...r({}, 3), status: "partial" },
      { ...r({ score: 1, email: "d@x.io" }, 4), status: "partial" },
    ]);
    expect(counts(stats)).toEqual({ score: 3, email: 1, comment: 1 });
  });
});

describe("completionStats with a repeating panel", () => {
  const survey = SurveySchema.parse({
    schemaVersion: 1,
    id: "s",
    title: "S",
    pages: [{ id: "p", elements: [{ id: "kids", type: "panel", repeat: { min: 0 }, elements: [{ id: "name", type: "text", title: "Name" }] }] }],
  });

  it("counts the questions inside it as shown with the panel", () => {
    const stats = completionStats(survey, [{ ...r({ kids: [{ name: "A" }] }, 1), status: "complete" }, { ...r({}, 2), status: "complete" }]);
    expect(stats.reached.map((q) => [q.id, q.count])).toEqual([["name", 2]]);
  });
});

describe("quizScores", () => {
  const scored = (score: number, passed: boolean, i: number): SurveyResponse => ({ ...r({}, i), meta: { quiz: { score, max: 4, passed } } });

  it("averages the scores, the pass rate and counts each score", () => {
    expect(quizScores([scored(2, true, 1), scored(4, true, 2), scored(1, false, 3), r({}, 4)])).toEqual({
      n: 3,
      average: 58,
      passRate: 67,
      distribution: [
        { score: 1, count: 1 },
        { score: 2, count: 1 },
        { score: 4, count: 1 },
      ],
    });
  });

  it("is null when no response has a score", () => {
    expect(quizScores([])).toBeNull();
    expect(quizScores([r({}, 1)])).toBeNull();
  });
});
