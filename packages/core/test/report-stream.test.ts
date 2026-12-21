/**
 * The report accumulator (step 4.6) against a frozen copy of `buildReport` (`test/oracle/report.ts`), over random
 * responses and report settings, with counts near the minimum so that the small-count suppression of step 2.6 and
 * its complements (S25) are exercised.
 */
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { buildReport, filterResponses, reportAccumulator, responseMatches, type Accumulator, type ReportConfig, type SurveyResponse } from "../src/index.js";
import * as oracle from "./oracle/report.js";
import { filterResponses as oracleFilter } from "./oracle/table.js";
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

const PAIRS = [
  { row: "fruit", column: "ok" },
  { row: "fruits", column: "stars" },
  { row: "pic", column: "nps" },
  { row: "tags", column: "pick" },
  { row: "agree", column: "plain" },
  { row: "name", column: "ok" },
  { row: "missing", column: "ok" },
];

const config: fc.Arbitrary<ReportConfig> = fc.record(
  {
    status: fc.constantFrom("complete", "all" as const),
    from: fc.constantFrom("2026-03-02", "2026-03-04T08:00:00.000Z"),
    to: fc.constantFrom("2026-03-04", "2026-03-09T12:00:00.000Z"),
    hidden: fc.constantFrom({ src: "web" }, { src: "" }, { camp: "c1" }, {}),
    where: fc.constantFrom({ question: "ok", op: "eq", value: true }, { question: "fruit", op: "eq", value: "a" }, { question: "nps", op: "gte", value: 5 }),
    excludeFlagged: fc.boolean(),
    crossTabs: fc.subarray(PAIRS),
    funnel: fc.boolean(),
    timing: fc.boolean(),
    locale: fc.constantFrom("bg", "en"),
  },
  { requiredKeys: [] },
) as fc.Arbitrary<ReportConfig>;

const data = fc.record({
  seed: fc.integer({ min: 0, max: 2 ** 31 - 1 }),
  count: fc.integer({ min: 0, max: 50 }),
  cut: fc.integer({ min: 0, max: 50 }),
  // Small minimums, so that many counts are just under or just over them.
  minimum: fc.constantFrom(undefined, 1, 2, 3, 4, 6, 8),
});

describe("reportAccumulator", () => {
  it("buildReport gives what it gave before", () => {
    fc.assert(
      fc.property(data, config, ({ seed, count, minimum }, cfg) => {
        const list = responses(seed, count);
        same(buildReport(everyType, list, cfg, minimum), oracle.buildReport(everyType, list, cfg, minimum));
      }),
      { numRuns: RUNS * 3 },
    );
  });

  it("suppresses on the counts of everything added so far, at any time", () => {
    fc.assert(
      fc.property(data, config, ({ seed, count, cut, minimum }, cfg) => {
        const list = responses(seed, count);
        const acc = feed(reportAccumulator(everyType, cfg, minimum), list.slice(0, cut));
        same(acc.result(), oracle.buildReport(everyType, list.slice(0, cut), cfg, minimum));
        same(acc.result(), oracle.buildReport(everyType, list.slice(0, cut), cfg, minimum));
        feed(acc, list.slice(cut));
        same(acc.result(), oracle.buildReport(everyType, list, cfg, minimum));
      }),
      { numRuns: RUNS },
    );
  });

  it("fed newest first gives the same, to the last bit of every average and score", () => {
    fc.assert(
      fc.property(data, config, ({ seed, count, minimum }, cfg) => {
        const list = responses(seed, count);
        same(feed(reportAccumulator(everyType, cfg, minimum, "newest-first"), [...list].reverse()).result(), oracle.buildReport(everyType, list, cfg, minimum));
      }),
      { numRuns: RUNS },
    );
  });

  it("hides cross-tab cells and totals under the minimum", () => {
    // Enough responses for the report, few enough per cell that some are hidden.
    let hiddenCells = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const list = responses(seed, 30);
      const cfg: ReportConfig = { status: "all", crossTabs: [{ row: "fruit", column: "ok" }, { row: "pic", column: "nps" }] };
      const report = buildReport(everyType, list, cfg, 3);
      same(report, oracle.buildReport(everyType, list, cfg, 3));
      for (const t of report.crossTabs) if ("cells" in t) hiddenCells += t.cells.flat().filter((c) => c.hidden).length;
    }
    expect(hiddenCells).toBeGreaterThan(0);
  });
});

describe("responseMatches", () => {
  it("keeps what filterResponses kept", () => {
    fc.assert(
      fc.property(data, config, fc.constantFrom("complete", "partial", "all" as const), ({ seed, count }, cfg, status) => {
        const list = responses(seed, count);
        const filter = { status, from: cfg.from, to: cfg.to, hidden: cfg.hidden, where: cfg.where };
        const expected = oracleFilter(list, filter);
        expect(filterResponses(list, filter)).toEqual(expected);
        expect(list.filter((r) => responseMatches(r, filter))).toEqual(expected);
      }),
      { numRuns: RUNS },
    );
  });
});
