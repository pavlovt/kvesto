/**
 * The summary accumulators (step 4.6) against a frozen copy of the array functions they replace (`test/oracle/`),
 * over random responses spoiled with values of the wrong type.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  completionAccumulator,
  completionStats,
  quizAccumulator,
  quizScores,
  ratingMetric,
  ratingMetricOfCounts,
  resultsAccumulator,
  summarizeResponses,
  summaryAccumulator,
  type Accumulator,
  type SurveyResponse,
} from "../src/index.js";
import * as oracle from "./oracle/summary.js";
import { resultsSummary } from "./oracle/results.js";
import { everyType, expectClose, responses, shape } from "./stream-fixtures.js";

const RUNS = Number(process.env.KVESTO_STREAM_RUNS ?? 60);
const feed = <T>(acc: Accumulator<T>, list: SurveyResponse[]) => {
  for (const r of list) acc.add(r);
  return acc;
};
const same = (actual: unknown, expected: unknown) => {
  expect(actual).toEqual(expected);
  // The same keys in the same order: what a JSON body shows.
  expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
};

const params = fc.record({
  seed: fc.integer({ min: 0, max: 2 ** 31 - 1 }),
  count: fc.integer({ min: 0, max: 40 }),
  sampleSize: fc.constantFrom(5, 5, 1, 3, 0, -2, 2.5, 100, Infinity),
  locale: fc.constantFrom(undefined, "bg", "en"),
});

describe("summaryAccumulator", () => {
  it("summarizeResponses gives what it gave before", () => {
    fc.assert(
      fc.property(params, ({ seed, count, sampleSize, locale }) => {
        const list = responses(seed, count);
        same(summarizeResponses(everyType, list, sampleSize, locale), oracle.summarizeResponses(everyType, list, sampleSize, locale));
      }),
      { numRuns: RUNS },
    );
  });

  it("fed newest first with any numbers, within the rounding of a sum", () => {
    fc.assert(
      fc.property(params, ({ seed, count, sampleSize, locale }) => {
        const list = responses(seed, count);
        const acc = feed(summaryAccumulator(everyType, { sampleSize, locale, order: "newest-first" }), [...list].reverse());
        const expected = oracle.summarizeResponses(everyType, list, sampleSize, locale);
        expectClose(acc.result(), expected);
        expect(shape(acc.result())).toBe(shape(expected));
      }),
      { numRuns: RUNS },
    );
  });

  it("gives the summary of what was added so far, at any time, and changes nothing by it", () => {
    fc.assert(
      fc.property(params, fc.integer({ min: 0, max: 40 }), ({ seed, count, sampleSize, locale }, cut) => {
        const list = responses(seed, count);
        const prefix = list.slice(0, cut);
        const acc = feed(summaryAccumulator(everyType, { sampleSize, locale }), prefix);
        const first = acc.result();
        same(first, oracle.summarizeResponses(everyType, prefix, sampleSize, locale));
        same(acc.result(), first);
        feed(acc, list.slice(cut));
        same(acc.result(), oracle.summarizeResponses(everyType, list, sampleSize, locale));
      }),
      { numRuns: RUNS },
    );
  });

  it("keeps the newest samples in both orders, with repeating panels", () => {
    const list = responses(7, 30);
    for (const sampleSize of [1, 2, 5, 0, -3]) {
      const oldest = feed(summaryAccumulator(everyType, { sampleSize }), list).result();
      const newest = feed(summaryAccumulator(everyType, { sampleSize, order: "newest-first" }), [...list].reverse()).result();
      const expected = oracle.summarizeResponses(everyType, list, sampleSize);
      for (const id of ["bio", "kid", "toy", "file", "tags", "colour", "thing"]) {
        const pick = (s: typeof expected) => s.find((q) => q.question.id === id)!;
        expect(pick(oldest)).toEqual(pick(expected));
        expect({ samples: pick(newest).samples, otherTexts: pick(newest).otherTexts, files: pick(newest).files }).toEqual({ samples: pick(expected).samples, otherTexts: pick(expected).otherTexts, files: pick(expected).files });
      }
    }
  });
});

describe("completionAccumulator and quizAccumulator", () => {
  it("give what completionStats and quizScores gave, in either order", () => {
    fc.assert(
      fc.property(params, ({ seed, count, locale }) => {
        const list = responses(seed, count);
        same(completionStats(everyType, list, locale), oracle.completionStats(everyType, list, locale));
        same(feed(completionAccumulator(everyType, { locale }), [...list].reverse()).result(), oracle.completionStats(everyType, list, locale));
        same(quizScores(list), oracle.quizScores(list));
        same(feed(quizAccumulator(), [...list].reverse()).result(), oracle.quizScores(list));
      }),
      { numRuns: RUNS },
    );
  });
});

describe("ratingMetricOfCounts", () => {
  it("gives what ratingMetric gives from the numbers", () => {
    fc.assert(
      fc.property(fc.constantFrom("nps", "csat", "ces", "likert" as const), fc.array(fc.oneof(fc.integer({ min: -2, max: 12 }), fc.double({ min: -5, max: 15, noNaN: true })), { minLength: 1, maxLength: 30 }), (type, nums) => {
        const [min, max] = type === "nps" ? [0, 10] : [1, 5];
        expect(ratingMetric(type, min, max, nums)).toEqual(oracle.ratingMetric(type, min, max, nums));
        const counts = new Map<number, number>();
        for (const v of nums) counts.set(v, (counts.get(v) ?? 0) + 1);
        expectClose(ratingMetricOfCounts(type, min, max, counts), oracle.ratingMetric(type, min, max, nums), 1e-9);
      }),
      { numRuns: RUNS * 3 },
    );
  });
});

describe("resultsAccumulator", () => {
  it("gives what GET /summary computed, fed newest first", () => {
    fc.assert(
      fc.property(params, fc.constantFrom("complete", "partial", "all" as const), fc.constantFrom(undefined, true, false), ({ seed, count, locale }, status, quiz) => {
        const list = responses(seed, count);
        const acc = feed(resultsAccumulator(everyType, { status, locale, order: "newest-first", ...(quiz === undefined ? {} : { quiz }) }), [...list].reverse());
        const expected = resultsSummary(everyType, list, status, locale, quiz ?? true);
        expectClose(acc.result(), expected);
        expect(shape(acc.result())).toBe(shape(expected));
        same(acc.result(), acc.result());
      }),
      { numRuns: RUNS },
    );
  });

  it("counts flagged complete responses and the hidden values", () => {
    const at = (i: number, meta: SurveyResponse["meta"], status?: "partial") => ({ id: `r${i}`, surveyId: "every", createdAt: new Date(i).toISOString(), answers: {}, ...(status ? { status } : {}), meta }) as SurveyResponse;
    const acc = feed(resultsAccumulator(everyType, { status: "all", order: "newest-first" }), [
      at(3, { quality: { flags: ["speeder"] }, hidden: { src: "web" } }),
      at(2, { quality: { flags: ["speeder"] }, hidden: { src: "ad", camp: 3 } }, "partial"),
      at(1, { quality: { flags: ["nope"] }, hidden: { src: "web", camp: "c1" } }),
    ]);
    const result = acc.result();
    expect(result.flagged).toBe(1);
    expect(result.hidden).toEqual({ src: ["ad", "web"], camp: ["c1"] });
    expect(result.total).toBe(3);
  });
});
