/**
 * The two-pass quality recount (step 4.6d) against a frozen copy of the array functions (`test/oracle/quality.ts`):
 * random responses with few distinct answers (so duplicates are common), times on and next to the window's edges,
 * ties, dates that don't parse, odd windows, empty answers, and both feed orders.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { SurveySchema, medianSeconds, qualityFlags, qualityRecount, qualityReport, type FeedOrder, type QualityResult, type Survey, type SurveyResponse } from "../src/index.js";
import * as oracle from "./oracle/quality.js";
import { everyType, responses as spoiled } from "./stream-fixtures.js";

const RUNS = Number(process.env.KVESTO_STREAM_RUNS ?? 60);

const base = SurveySchema.parse({
  schemaVersion: 1,
  id: "q",
  title: "Q",
  pages: [
    {
      id: "p",
      elements: [
        { id: "m", type: "matrix", title: "Rate", rows: ["a", "b", "c", "d", "e"].map((v) => ({ value: v, label: v })), columns: ["1", "2"].map((v) => ({ value: v, label: v })) },
        { id: "q", type: "text", title: "Why" },
        { id: "r", type: "comment", title: "More" },
        { id: "check", type: "single-choice", title: "Pick b", attentionCheck: { expected: "b" }, choices: ["a", "b"].map((v) => ({ value: v, label: v })) },
      ],
    },
    { id: "p2", elements: [{ id: "s", type: "rating", title: "Stars", min: 1, max: 5 }] },
  ],
});

/** The survey with a window (minutes) the schema would refuse too: the recount must do what the comparison did. */
const withWindow = (minutes: number | undefined): Survey => ({ ...base, settings: { ...base.settings, quality: minutes === undefined ? {} : { duplicateWindowMinutes: minutes } } }) as Survey;

/** Few distinct answers, some the same in another key order, some empty or with nothing but undefined. */
const ANSWERS: (() => SurveyResponse["answers"])[] = [
  () => ({}),
  () => ({ q: undefined }) as never,
  () => ({ q: "fine" }),
  () => ({ q: "fine", r: "ok" }),
  () => ({ r: "ok", q: "fine" }),
  () => ({ q: "aaaa", check: "a" }),
  () => ({ m: { a: "1", b: "1", c: "1", d: "1", e: "1" }, check: "b" }),
  () => ({ m: { e: "1", d: "1", c: "1", b: "1", a: "1" }, check: "b" }),
  () => ({ q: ["x", "y"] }) as never,
  () => ({ q: null }) as never,
  () => ({ q: "" }),
  () => ({ s: 3, q: { k: 1, j: [2, { z: 1, y: 2 }] } }) as never,
  () => ({ s: 3, q: { j: [2, { y: 2, z: 1 }], k: 1 } }) as never,
];
const T0 = Date.UTC(2026, 2, 1, 10);

interface Params {
  minutes: number | undefined;
  rows: { answers: number; offset: number; nudge: number; status: number; seconds: number | null; date: number; id: number; tie: number }[];
}

const params: fc.Arbitrary<Params> = fc.record({
  minutes: fc.constantFrom(undefined, 30, 1, 0.5, 0, -5, NaN, Infinity, 10080),
  rows: fc.array(
    fc.record({
      answers: fc.integer({ min: 0, max: ANSWERS.length - 1 }),
      // Where it falls, in windows of the survey's length: on a window edge or half-way, or anywhere; then moved by
      // a millisecond either way, or not.
      offset: fc.oneof(fc.constantFrom(0, 1, 2, 3, 0.5, 1.5, 0, 1), fc.double({ min: 0, max: 4, noNaN: true })),
      nudge: fc.constantFrom(0, 0, 0, 1, -1),
      status: fc.integer({ min: 0, max: 5 }),
      seconds: fc.option(fc.constantFrom(0, 1, 2, 2, 3, 10.5, 30, 60, 61), { nil: null }),
      // 0: canonical ISO; 1: the same time written without milliseconds (a tie by time, not by text); 2: no date.
      date: fc.constantFrom(0, 0, 0, 0, 0, 1, 2),
      id: fc.integer({ min: 0, max: 1000 }),
      tie: fc.integer(),
    }),
    { maxLength: 40 },
  ),
});

/** The window length the offsets are counted in: the survey's, or an hour when it has none that is usable. */
const spanOf = (minutes: number | undefined) => (minutes !== undefined && Number.isFinite(minutes) && minutes > 0 ? minutes : 60) * 60_000;

/** The responses of `p`; `uniqueIds` false gives some of them the same id. */
function make(p: Params, uniqueIds = true): SurveyResponse[] {
  const span = spanOf(p.minutes);
  return p.rows.map((row, i) => {
    const at = new Date(T0 + Math.round(row.offset * span) + row.nudge).toISOString();
    const status = row.status === 0 ? "partial" : row.status < 3 ? "complete" : undefined;
    return {
      id: uniqueIds ? `r${i}` : `r${row.id % 5}`,
      surveyId: "q",
      createdAt: row.date === 2 ? "not a date" : row.date === 1 ? at.replace(/\.\d{3}Z$/u, "Z") : at,
      ...(status ? { status } : {}),
      answers: ANSWERS[row.answers]!(),
      ...(row.seconds !== null ? { meta: { timings: { p: row.seconds, ...(row.status === 5 ? { p2: 1.5 } : {}) } } } : {}),
    } as SurveyResponse;
  });
}

/** `list` in `order` by time, ties in a random order (from `tie`), the times that don't parse anywhere. */
function ordered(list: SurveyResponse[], p: Params, order: FeedOrder): SurveyResponse[] {
  const keyed = list.map((r, i) => ({ r, at: Date.parse(r.createdAt), tie: p.rows[i]!.tie }));
  const valid = keyed.filter((k) => !Number.isNaN(k.at)).sort((a, b) => (order === "newest-first" ? b.at - a.at : a.at - b.at) || a.tie - b.tie);
  const out = valid.map((k) => k.r);
  for (const k of keyed) if (Number.isNaN(k.at)) out.splice(Math.abs(k.tie) % (out.length + 1), 0, k.r);
  return out;
}

const entries = (map: Map<string, QualityResult>) => [...map];
const same = (actual: unknown, expected: unknown) => {
  expect(actual).toEqual(expected);
  expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
};

/** The recount fed `list` in `order`, checked against the oracle over the same responses (ids unique). */
function expectRecount(survey: Survey, list: SurveyResponse[], order: FeedOrder) {
  const recount = qualityRecount(survey, { order });
  for (const r of list) recount.add(r);
  expect(recount.ordered).toBe(true);
  const pass = recount.finish();
  const expected = oracle.qualityReport(survey, list);
  expect(pass.median).toEqual(oracle.medianSeconds(survey, list));
  expect([...pass.duplicates].sort()).toEqual([...expected].filter(([, q]) => q.flags.includes("duplicate")).map(([id]) => id).sort());
  for (const r of list) if (r.status !== "partial") same(pass.check(r), expected.get(r.id));
  return pass;
}

describe("qualityReport and medianSeconds as wrappers (step 4.6d)", () => {
  it("give exactly what the old functions gave, also with ids that repeat", () => {
    fc.assert(
      fc.property(params, fc.boolean(), (p, uniqueIds) => {
        const survey = withWindow(p.minutes);
        const list = make(p, uniqueIds);
        same(entries(qualityReport(survey, list)), entries(oracle.qualityReport(survey, list)));
        same(medianSeconds(survey, list), oracle.medianSeconds(survey, list));
      }),
      { numRuns: RUNS * 4 },
    );
  });

  it("give the old result for the spoiled responses of the every-type survey", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 2 ** 31 - 1 }), fc.integer({ min: 0, max: 60 }), (seed, count) => {
        const list = spoiled(seed, count);
        same(entries(qualityReport(everyType, list)), entries(oracle.qualityReport(everyType, list)));
        same(medianSeconds(everyType, list), oracle.medianSeconds(everyType, list));
      }),
      { numRuns: RUNS },
    );
  });

  it("take the median as before for any minimum, including none, 0 and nonsense", () => {
    fc.assert(
      fc.property(fc.array(fc.option(fc.constantFrom(0, 1, 1, 2.5, 3, 7, 86_400, -1, 90_000), { nil: undefined }), { maxLength: 12 }), fc.constantFrom(5, 1, 0, -1, 3, NaN, Infinity, 2.5), (seconds, minimum) => {
        const list = seconds.map((s, i) => ({ id: `t${i}`, surveyId: "q", createdAt: new Date(T0).toISOString(), answers: {}, ...(s !== undefined ? { meta: { timings: { p: s } } } : {}) }) as SurveyResponse);
        same(medianSeconds(base, list, minimum), oracle.medianSeconds(base, list, minimum));
      }),
      { numRuns: RUNS * 2 },
    );
    expect(medianSeconds(base, [], 0)).toBeNaN();
  });
});

describe("qualityRecount (step 4.6d)", () => {
  for (const order of ["newest-first", "oldest-first"] as const) {
    it(`gives the old flags, median and duplicates fed ${order}, ties in any order`, () => {
      fc.assert(
        fc.property(params, (p) => {
          const survey = withWindow(p.minutes);
          expectRecount(survey, ordered(make(p), p, order), order);
        }),
        { numRuns: RUNS * 4 },
      );
    });

    it(`gives, after part of the responses fed ${order}, the old result over that part`, () => {
      fc.assert(
        fc.property(params, fc.integer({ min: 0, max: 40 }), (p, cut) => {
          const survey = withWindow(p.minutes);
          expectRecount(survey, ordered(make(p), p, order).slice(0, cut), order);
        }),
        { numRuns: RUNS * 2 },
      );
    });
  }

  it("with ids that repeat, flags the ids of the responses the old check flags, in either order", () => {
    fc.assert(
      fc.property(params, fc.constantFrom<FeedOrder>("newest-first", "oldest-first"), (p, order) => {
        const survey = withWindow(p.minutes);
        const list = ordered(make(p, false), p, order);
        const recount = qualityRecount(survey, { order });
        for (const r of list) recount.add(r);
        const completed = list.filter((r) => r.status !== "partial");
        const expected = new Set(completed.filter((r) => oracle.qualityFlags(survey, r, { others: completed }).flags.includes("duplicate")).map((r) => r.id));
        expect([...recount.finish().duplicates].sort()).toEqual([...expected].sort());
      }),
      { numRuns: RUNS * 4 },
    );
  });

  it("never makes a response the original of another with its id, however many in a row", () => {
    const r = (id: string, ms: number): SurveyResponse => ({ id, surveyId: "q", createdAt: new Date(T0 + ms).toISOString(), answers: { q: "x" } });
    for (const order of ["newest-first", "oldest-first"] as const) {
      for (const list of [[r("a", 0), r("a", 0), r("a", 0)], [r("b", 0), r("a", 5), r("a", 5), r("a", 5)], [r("a", 0), r("a", 1), r("a", 2), r("a", 3)]]) {
        const fed = order === "newest-first" ? [...list].reverse() : list;
        const recount = qualityRecount(withWindow(60), { order });
        for (const x of fed) recount.add(x);
        const expected = new Set(list.filter((x) => oracle.qualityFlags(withWindow(60), x, { others: list }).flags.includes("duplicate")).map((x) => x.id));
        expect([...recount.finish().duplicates].sort()).toEqual([...expected].sort());
      }
    }
  });

  it("gives the old flags for the spoiled responses of the every-type survey, newest first", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 2 ** 31 - 1 }), fc.integer({ min: 0, max: 60 }), (seed, count) => {
        const list = spoiled(seed, count);
        const p: Params = { minutes: undefined, rows: list.map((_, i) => ({ answers: 0, offset: 0, nudge: 0, status: 0, seconds: null, date: 0, id: i, tie: i })) };
        expectRecount(everyType, ordered(list, p, "newest-first"), "newest-first");
      }),
      { numRuns: RUNS },
    );
  });

  it("flags the later of two equal responses exactly one window apart, and neither one a millisecond further", () => {
    const survey = withWindow(30);
    const at = (ms: number) => new Date(T0 + ms).toISOString();
    const r = (id: string, ms: number): SurveyResponse => ({ id, surveyId: "q", createdAt: at(ms), answers: { q: "same" } });
    const edge = [r("late", 30 * 60_000), r("early", 0)];
    expect([...expectRecount(survey, edge, "newest-first").duplicates]).toEqual(["late"]);
    expect([...expectRecount(survey, [...edge].reverse(), "oldest-first").duplicates]).toEqual(["late"]);
    const past = [r("late", 30 * 60_000 + 1), r("early", 0)];
    expect(expectRecount(survey, past, "newest-first").duplicates.size).toBe(0);
    expect(expectRecount(survey, [...past].reverse(), "oldest-first").duplicates.size).toBe(0);
  });

  it("flags both of two equal responses at the same time, and a chain inside the window", () => {
    const survey = withWindow(10);
    const r = (id: string, minutes: number, answers: SurveyResponse["answers"] = { q: "x" }): SurveyResponse => ({ id, surveyId: "q", createdAt: new Date(T0 + minutes * 60_000).toISOString(), answers });
    // Each one is within 10 minutes of the next: all but the first are duplicates, though c is 18 minutes after a.
    const chain = [r("c", 18), r("tie1", 9), r("tie2", 9), r("b", 9), r("other", 5, { q: "y" }), r("a", 0), r("empty", 0, {})];
    expect([...expectRecount(survey, chain, "newest-first").duplicates].sort()).toEqual(["b", "c", "tie1", "tie2"]);
    expect([...expectRecount(survey, [...chain].reverse(), "oldest-first").duplicates].sort()).toEqual(["b", "c", "tie1", "tie2"]);
  });

  it("lets an empty response be the original of one with only undefined answers, but never flags it", () => {
    const survey = withWindow(60);
    const empty: SurveyResponse = { id: "e", surveyId: "q", createdAt: new Date(T0).toISOString(), answers: {} };
    const blank = { id: "u", surveyId: "q", createdAt: new Date(T0 + 1000).toISOString(), answers: { q: undefined } } as SurveyResponse;
    const empty2: SurveyResponse = { ...empty, id: "e2", createdAt: new Date(T0 + 2000).toISOString() };
    expect([...expectRecount(survey, [empty2, blank, empty], "newest-first").duplicates]).toEqual(["u"]);
    expect([...expectRecount(survey, [empty, blank, empty2], "oldest-first").duplicates]).toEqual(["u"]);
  });

  it("says when a response came out of order, and ignores the dates that don't parse", () => {
    const r = (id: string, at: string): SurveyResponse => ({ id, surveyId: "q", createdAt: at, answers: { q: "x" } });
    const recount = qualityRecount(base);
    recount.add(r("b", "2026-03-01T10:00:00.000Z"));
    recount.add(r("x", "not a date"));
    recount.add(r("a", "2026-03-01T09:00:00.000Z"));
    recount.add({ ...r("p", "2026-03-01T12:00:00.000Z"), status: "partial" });
    expect(recount.ordered).toBe(true);
    recount.add(r("c", "2026-03-01T11:00:00.000Z"));
    expect(recount.ordered).toBe(false);
    const oldest = qualityRecount(base, { order: "oldest-first" });
    oldest.add(r("b", "2026-03-01T10:00:00.000Z"));
    oldest.add(r("a", "2026-03-01T09:00:00.000Z"));
    expect(oldest.ordered).toBe(false);
  });

  it("can finish more than once, and a later add doesn't change a pass already returned", () => {
    const survey = withWindow(60);
    const r = (id: string, minutes: number, seconds: number): SurveyResponse => ({ id, surveyId: "q", createdAt: new Date(T0 + minutes * 60_000).toISOString(), answers: { q: "x", check: "b" }, meta: { timings: { p: seconds } } });
    const recount = qualityRecount(survey);
    for (const [i, s] of [50, 40, 30, 20, 10].entries()) recount.add(r(`r${5 - i}`, 50 - i * 10, s));
    const first = recount.finish();
    same(recount.finish().median, first.median);
    expect(first.median).toBe(30);
    expect([...first.duplicates].sort()).toEqual(["r2", "r3", "r4", "r5"]);
    recount.add(r("r0", -100, 1));
    const second = recount.finish();
    expect(first.median).toBe(30);
    expect(first.duplicates.size).toBe(4);
    expect(second.median).toBe(25);
    same(first.check(r("r1", 10, 30)), { flags: [], seconds: 30 });
    same(second.check(r("r5", 50, 1)), { flags: ["speeder", "duplicate"], seconds: 1 });
  });

  it("keeps only the window: a large feed of equal answers is linear, and every one but the first is flagged", () => {
    const survey = withWindow(1);
    const recount = qualityRecount(survey);
    const n = 20_000;
    for (let i = n - 1; i >= 0; i--) recount.add({ id: `r${i}`, surveyId: "q", createdAt: new Date(T0 + i * 1000).toISOString(), answers: { q: "yes" } });
    const pass = recount.finish();
    expect(pass.duplicates.size).toBe(n - 1);
    expect(pass.duplicates.has("r0")).toBe(false);
  });
});

/** The cases of `quality.test.ts`, through the two passes. */
describe("the existing quality cases through qualityRecount", () => {
  const survey = SurveySchema.parse({
    schemaVersion: 1,
    id: "q",
    title: "Q",
    settings: { quality: { straightlineRows: 4, duplicateWindowMinutes: 30 } },
    pages: [
      {
        id: "p",
        elements: [
          { id: "grid", type: "matrix", title: "Rate", rows: ["a", "b", "c", "d", "e"].map((v) => ({ value: v, label: v })), columns: [{ value: "1", label: "1" }, { value: "2", label: "2" }, { value: "3", label: "3" }] },
          { id: "why", type: "comment", title: "Why" },
          { id: "more", type: "text", title: "More" },
          { id: "check", type: "single-choice", title: "Pick the third", attentionCheck: { expected: "third" }, choices: [{ value: "first", label: "First" }, { value: "third", label: "Third" }] },
        ],
      },
    ],
  });
  let n = 0;
  const make = (answers: SurveyResponse["answers"], seconds?: number, at = "2026-03-01T10:00:00Z"): SurveyResponse => ({
    id: `r${++n}`,
    surveyId: "q",
    createdAt: at,
    answers: { check: "third", ...answers },
    ...(seconds !== undefined ? { meta: { timings: { p: seconds } } } : {}),
  });
  const varied = { grid: { a: "1", b: "2", c: "3", d: "1", e: "2" }, why: "Quite good", more: "Fine" };

  it("flags a duplicate inside the window only", () => {
    const first = make(varied, undefined, "2026-03-01T10:00:00Z");
    const soon = make({ ...varied }, undefined, "2026-03-01T10:20:00Z");
    const late = make({ ...varied }, undefined, "2026-03-01T12:00:00Z");
    const different = make({ ...varied, more: "Other" }, undefined, "2026-03-01T10:05:00Z");
    const recount = qualityRecount(survey);
    for (const r of [late, soon, different, first]) recount.add(r);
    const pass = recount.finish();
    expect(pass.check(first).flags).toEqual([]);
    expect(pass.check(soon).flags).toEqual(["duplicate"]);
    expect(pass.check(late).flags).toEqual([]);
    expect(pass.check(different).flags).toEqual([]);
    expect(qualityFlags(survey, soon, { duplicate: false, others: [first, soon] }).flags).toEqual([]);
  });

  it("reports for a list", () => {
    const list = [...[60, 61, 62, 63, 64].map((s, i) => make(varied, s, `2026-03-0${i + 1}T10:00:00Z`)), make({ ...varied, grid: { a: "1", b: "1", c: "1", d: "1", e: "1" }, check: "first", more: "x" }, 5, "2026-03-09T10:00:00Z")];
    const recount = qualityRecount(survey);
    for (const r of [...list].reverse()) recount.add(r);
    const pass = recount.finish();
    expect(pass.median).toBe(61.5);
    expect(pass.check(list[5]!).flags).toEqual(["speeder", "straightline", "attentionFailed"]);
    expect(pass.check(list[0]!).flags).toEqual([]);
  });
});
