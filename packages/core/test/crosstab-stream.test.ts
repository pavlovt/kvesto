/**
 * The cross-tab, timing, funnel and trend accumulators (step 4.6) against a frozen copy of the array functions
 * (`test/oracle/crosstab.ts`), over random responses spoiled with values of the wrong type.
 */
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import {
  SurveySchema,
  crossTab,
  crossTabAccumulator,
  funnel,
  funnelAccumulator,
  metricTrend,
  timingAccumulator,
  timingSummary,
  trendAccumulator,
  type Accumulator,
  type SurveyResponse,
} from "../src/index.js";
import * as oracle from "./oracle/crosstab.js";
import { everyType, responses } from "./stream-fixtures.js";

const RUNS = Number(process.env.KVESTO_STREAM_RUNS ?? 60);
// More runs take longer: KVESTO_STREAM_RUNS=600 needs more than the default five seconds.
vi.setConfig({ testTimeout: Math.max(5_000, RUNS * 100) });
const feed = <T>(acc: Accumulator<T>, list: SurveyResponse[]) => {
  for (const r of list) acc.add(r);
  return acc;
};
const same = (actual: unknown, expected: unknown) => {
  expect(actual).toEqual(expected);
  expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
};

const data = fc.record({ seed: fc.integer({ min: 0, max: 2 ** 31 - 1 }), count: fc.integer({ min: 0, max: 50 }), cut: fc.integer({ min: 0, max: 50 }), locale: fc.constantFrom(undefined, "bg") });
const PAIRS: [string, string][] = [
  ["fruit", "ok"],
  ["fruits", "stars"],
  ["pic", "nps"],
  ["tags", "pick"],
  ["nps", "nps"],
  ["agree", "effort"],
  ["inner", "fruit"],
  ["name", "ok"],
  ["missing", "ok"],
];

describe("crossTabAccumulator", () => {
  it("gives what crossTab gave, in either order and after any prefix", () => {
    fc.assert(
      fc.property(data, fc.constantFrom(...PAIRS), fc.constantFrom(undefined, "complete", "all" as const), fc.constantFrom(undefined, 0.01, 0.5), ({ seed, count, cut, locale }, [row, column], status, alpha) => {
        const list = responses(seed, count);
        const options = { locale, ...(status ? { status } : {}), ...(alpha ? { alpha } : {}) };
        const expected = oracle.crossTab(everyType, list, row, column, options);
        same(crossTab(everyType, list, row, column, options), expected);
        const newest = feed(crossTabAccumulator(everyType, row, column, options), [...list].reverse());
        same(newest.result(), expected);
        same(newest.result(), expected);
        same(feed(crossTabAccumulator(everyType, row, column, options), list.slice(0, cut)).result(), oracle.crossTab(everyType, list.slice(0, cut), row, column, options));
      }),
      { numRuns: RUNS * 2 },
    );
  });
});

describe("timingAccumulator and funnelAccumulator", () => {
  it("give what timingSummary and funnel gave, in either order and after any prefix", () => {
    fc.assert(
      fc.property(data, ({ seed, count, cut, locale }) => {
        const list = responses(seed, count);
        same(timingSummary(everyType, list, locale), oracle.timingSummary(everyType, list, locale));
        same(feed(timingAccumulator(everyType, locale), [...list].reverse()).result(), oracle.timingSummary(everyType, list, locale));
        same(feed(timingAccumulator(everyType, locale), list.slice(0, cut)).result(), oracle.timingSummary(everyType, list.slice(0, cut), locale));
        same(funnel(everyType, list, locale), oracle.funnel(everyType, list, locale));
        same(feed(funnelAccumulator(everyType, locale), [...list].reverse()).result(), oracle.funnel(everyType, list, locale));
        same(feed(funnelAccumulator(everyType, locale), list.slice(0, cut)).result(), oracle.funnel(everyType, list.slice(0, cut), locale));
      }),
      { numRuns: RUNS },
    );
  });

  it("reads the median and the 90th percentile by rank, with many equal times", () => {
    const survey = SurveySchema.parse({ schemaVersion: 1, id: "t", title: "T", pages: [{ id: "p", elements: [{ id: "q", type: "text", title: "Q" }] }] });
    const times = [3, 3, 3, 1, 1, 7.5, 3, 20, 20, 0, 0.1, 3];
    const list = times.map((p, i) => ({ id: `r${i}`, surveyId: "t", createdAt: "2026-01-01T00:00:00.000Z", answers: {}, meta: { timings: { p, q: p / 3 } } }) as SurveyResponse);
    for (let n = 1; n <= list.length; n++) same(timingSummary(survey, list.slice(0, n)), oracle.timingSummary(survey, list.slice(0, n)));
  });

  it("does not take a prototype property for a recorded time", () => {
    const survey = SurveySchema.parse({ schemaVersion: 1, id: "t", title: "T", pages: [{ id: "constructor", elements: [{ id: "toString", type: "text", title: "Q" }] }] });
    const list = [{ id: "r", surveyId: "t", createdAt: "2026-01-01T00:00:00.000Z", answers: {}, meta: { timings: {} } } as SurveyResponse];
    expect(timingSummary(survey, list)).toEqual([]);
    const timed = [{ ...list[0]!, meta: { timings: { constructor: 4 } } }];
    expect(timingSummary(survey, timed)).toEqual([{ id: "constructor", title: "constructor", kind: "page", n: 1, mean: 4, median: 4, p90: 4 }]);
  });
});

describe("trendAccumulator", () => {
  it("gives what metricTrend gave, in either order", () => {
    fc.assert(
      fc.property(data, fc.constantFrom("nps", "stars", "effort", "agree", "plain", "fruit", "missing"), fc.constantFrom(undefined, "day", "week", "month" as const), ({ seed, count, cut }, question, period) => {
        const list = responses(seed, count);
        const expected = oracle.metricTrend(everyType, list, question, period);
        same(metricTrend(everyType, list, question, period), expected);
        same(feed(trendAccumulator(everyType, question, period), list.slice(0, cut)).result(), oracle.metricTrend(everyType, list.slice(0, cut), question, period));
        // The CES average adds non-whole numbers: fed newest first, they are added oldest first all the same.
        same(feed(trendAccumulator(everyType, question, period, "newest-first"), [...list].reverse()).result(), expected);
      }),
      { numRuns: RUNS },
    );
  });
});
