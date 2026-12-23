/**
 * Shared reports (M61): a saved view of the results as numbers only, safe to hand to people who may not see the
 * responses. It never contains an answer, a text, a file or a `pii` question, and it hides every breakdown, filter
 * and cross-tab that rests on fewer responses than `minimum`, so a small segment cannot single out a person. A hidden
 * count must not come back by subtraction either (audit S25): a question or a cross-tab line that would hide exactly
 * one figure hides the next-smallest too, and a figure computed from hidden counts (an average, a score, a percentage,
 * an expected count, a test) is left out. A question worked out from a `pii` one is personal too, and whoever serves a
 * report refuses a filter on any of them (`reportPersonalData`): the number of matches would give the answers away.
 */
import { allQuestions, isQuestion, localizeSurvey, textOf, walkElements, type Condition, type Survey, type SurveyResponse } from "@kvesto/schema";
import { crossTabAccumulator, funnelAccumulator, timingAccumulator, type CrossTab, type CrossTabCell, type TimingSummary } from "./crosstab.js";
import { createSummaryAccumulator, feed, type Accumulator, type FeedOrder } from "./summary-stream.js";
import type { MetricSummary } from "./summary.js";
import { responseMatcher } from "./table.js";
import { personalKeys } from "./privacy.js";
import { storedFlags } from "./quality.js";

export const DEFAULT_REPORT_MINIMUM = 5;

/** What a saved report shows. */
export interface ReportConfig {
  /** Which responses (default complete ones): the same filter as the dashboard. */
  status?: "complete" | "all";
  from?: string;
  to?: string;
  hidden?: Record<string, string>;
  where?: Condition;
  /** Leave out responses with a quality flag (M79). */
  excludeFlagged?: boolean;
  /** Cross-tabs to include. */
  crossTabs?: { row: string; column: string }[];
  /** Include the funnel and the time spent per page. */
  funnel?: boolean;
  timing?: boolean;
  locale?: string;
}

export interface ReportQuestion {
  id: string;
  title: string;
  type: string;
  answered: number;
  /**
   * Per option; a count under the minimum is `null`. When that leaves only one count hidden, the smallest other
   * count is `null` too, so `answered` minus the rest does not give it back (S25).
   */
  counts?: { value: string; label: string; count: number | null }[];
  /** Left out when a count is hidden: with the other counts it would give the hidden ones back. */
  average?: number;
  /** Left out when a count is hidden, like the average. */
  metric?: MetricSummary;
}

/**
 * A cross-tab cell in a shared report. A hidden cell has `hidden: true` and zero figures; a shown cell leaves out the
 * percentage whose total is hidden (`rowPercent`, `columnPercent`), and the expected count and the test when either
 * total is, since each would give that total back.
 */
export type ReportCrossTabCell = Omit<CrossTabCell, "rowPercent" | "columnPercent" | "expected"> & { rowPercent?: number; columnPercent?: number; expected?: number };

/** A cross-tab in a shared report: hidden totals are 0, and the chi-square test is left out when anything is hidden. */
export type ReportCrossTab = Omit<CrossTab, "cells"> & { cells: ReportCrossTabCell[][] };

export interface Report {
  survey: { id: string; title: string };
  minimum: number;
  /** The responses behind the report; left out when it is suppressed, so the size of a small group is not told. */
  base?: number;
  /** Fewer than `minimum` responses match, so nothing else is shown. */
  suppressed: boolean;
  questions: ReportQuestion[];
  /** Questions left out because too few answered them, or because they hold personal data or free text. */
  hiddenQuestions: number;
  crossTabs: (ReportCrossTab | { row: string; column: string; hidden: true })[];
  /** Pages and how many reached each (null when under the minimum); partial responses count here. */
  funnel?: { id: string; title: string; reached: number | null; dropPercent: number | null }[];
  timing?: TimingSummary[];
}

/** A shared report's view of what is personal. */
export interface ReportPersonalData {
  /** The questions, repeating panels, "Other" keys and variables that are personal or worked out from what is. */
  keys: Set<string>;
  /** The part of the config that would filter on personal data: such a report must not be saved or served. */
  field: "where" | "hidden" | "excludeFlagged" | null;
}

/**
 * What in `config` rests on personal data (see `personalKeys`, which says what `definitions` and `recorded` are and what
 * counts as personal).
 */
export function reportPersonalData(definitions: Survey[], config: ReportConfig = {}, recorded: Iterable<string> = []): ReportPersonalData {
  const { keys, hidden, reads } = personalKeys(definitions, recorded);
  const personal = (name: string) => keys.has(name) || hidden.has(name);
  const attentionChecked: string[] = [];
  for (const survey of definitions) {
    if (!survey.pages) continue;
    walkElements(survey, (el) => {
      if (isQuestion(el) && el.attentionCheck) attentionChecked.push(el.id);
    });
  }
  const field =
    config.where && reads(config.where)
      ? "where"
      : Object.entries(config.hidden ?? {}).some(([name, value]) => value !== "" && personal(name))
        ? "hidden"
        : // Leaving out flagged responses filters on the answer an attention check expects (flags stored by an older version).
          config.excludeFlagged && attentionChecked.some(personal)
          ? "excludeFlagged"
          : null;
  return { keys, field };
}

/** Types whose answers are free text, files or a signature: a summary would be the answers themselves. */
const NOT_SHOWN = new Set(["text", "comment", "file", "signature", "recording", "location", "barcode", "scan", "photo"]);

/**
 * The report for a survey's responses. `minimum` defaults to the survey's `settings.reportMinimum`, then 5.
 * Cells and totals of a cross-tab under the minimum are hidden (`count` and the figures that follow from it become 0
 * and the cell is marked); a cross-tab with too few responses in all is replaced by `{ hidden: true }`. Then, so that
 * no hidden count can be worked out from the totals (S25), more are hidden: see `hideComplements`. A report with no
 * count under the minimum is shown exactly as computed.
 */
export function buildReport(survey: Survey, responses: SurveyResponse[], config: ReportConfig = {}, minimumOverride?: number): Report {
  return feed(reportAccumulator(survey, config, minimumOverride), responses);
}

/**
 * `buildReport` one response at a time. Each response is checked against the report's filter as it comes and only
 * counts are kept (no answer, no sample). The minimum and the complementary suppression (S25) are applied once, in
 * `result()`, on the counts of every response added so far: nothing is hidden while counting. `order` is the order the
 * responses are added in (default `oldest-first`), so that the averages and scores come out as `buildReport` gives them.
 * `personal` are the keys the report shows nothing about (default: `reportPersonalData` of the survey as it is); it is
 * read when the result is made, so a caller may add to it while adding responses.
 */
export function reportAccumulator(survey: Survey, config: ReportConfig = {}, minimumOverride?: number, order: FeedOrder = "oldest-first", personal?: ReadonlySet<string>): Accumulator<Report> {
  const minimum = Math.max(1, minimumOverride ?? survey.settings?.reportMinimum ?? DEFAULT_REPORT_MINIMUM);
  const localized = localizeSurvey(survey, config.locale);
  const pii = personal ?? reportPersonalData([survey]).keys;
  // The funnel needs the partial responses too: the same filter without the status.
  const matches = responseMatcher({ status: "all", from: config.from, to: config.to, hidden: config.hidden ?? {}, where: config.where });
  const status = config.status ?? "complete";
  const summary = createSummaryAccumulator(survey, { locale: config.locale, order }, false);
  const tables = (config.crossTabs ?? []).map(({ row, column }) => ({ row, column, table: pii.has(row) || pii.has(column) ? null : crossTabAccumulator(survey, row, column, { locale: config.locale, status: "all" }) }));
  const timing = config.timing ? timingAccumulator(survey, config.locale) : undefined;
  const pages = config.funnel ? funnelAccumulator(survey, config.locale) : undefined;
  let base = 0;
  let everyone = 0;
  return {
    add(r) {
      if (!matches(r) || (config.excludeFlagged && storedFlags(r).length)) return;
      everyone++;
      pages?.add(r);
      if (status !== "all" && (r.status ?? "complete") !== status) return;
      base++;
      summary.add(r);
      for (const { table } of tables) table?.add(r);
      timing?.add(r);
    },
    result() {
      const head = { survey: { id: survey.id, title: textOf(localized.title) }, minimum };
      if (base < minimum) return { ...head, suppressed: true, questions: [], hiddenQuestions: 0, crossTabs: [] };

      /** A count a report hides: some people, but fewer than the minimum. */
      const small = (n: number) => n > 0 && n < minimum;
      let hiddenQuestions = 0;
      const questions: ReportQuestion[] = [];
      for (const item of summary.result()) {
        const q = item.question;
        if (pii.has(q.id) || NOT_SHOWN.has(q.type) || item.repeat || item.answered < minimum) {
          hiddenQuestions++;
          continue;
        }
        const counts = item.counts?.map((c) => c.count) ?? [];
        const hidden = counts.map(small);
        // The counts and `answered` are one group: with one count hidden, `answered` minus the others gives it back.
        hideComplements(counts, hidden, [counts.map((_, k) => k)]);
        const anyHidden = hidden.includes(true);
        questions.push({
          id: q.id,
          title: textOf(q.title),
          type: q.type,
          answered: item.answered,
          ...(item.counts ? { counts: item.counts.map((c, k) => ({ ...c, count: hidden[k] ? null : c.count })) } : {}),
          // An average or a score is a sum over the counts: next to the shown ones it solves for the hidden ones.
          ...(item.average !== undefined && !anyHidden ? { average: item.average } : {}),
          ...(item.metric && !anyHidden ? { metric: item.metric } : {}),
        });
      }

      const crossTabs: Report["crossTabs"] = tables.map(({ row, column, table }) => {
        const result = pii.has(row) || pii.has(column) ? null : (table?.result() ?? null);
        if (!result || result.base < minimum) return { row, column, hidden: true as const };
        return suppressCrossTab(result, small);
      });

      const times = timing ? timing.result().filter((t) => t.n >= minimum) : undefined;
      const steps = pages && everyone >= minimum ? pages.result().map((s) => (s.reached > 0 && s.reached < minimum ? { id: s.id, title: s.title, reached: null, dropPercent: null } : s)) : undefined;
      return {
        ...head,
        base,
        suppressed: false,
        questions,
        hiddenQuestions,
        crossTabs,
        ...(steps ? { funnel: steps } : {}),
        ...(times ? { timing: times } : {}),
      };
    },
  };
}

/**
 * Complementary suppression (S25). `values` are a table's figures and `hidden` marks those under the minimum; each
 * group is a set of figures tied by a total the reader sees or can work out (a question's counts and its `answered`,
 * a cross-tab row's cells and its total, the row totals and the base). A group with exactly one hidden figure gives
 * it back by subtraction, so the smallest figure above 0 still shown in it is hidden too, until no group has exactly
 * one. (A 0 is not used: a hidden figure is never 0, so hiding a 0 would hide nothing.)
 */
function hideComplements(values: number[], hidden: boolean[], groups: number[][]): void {
  for (let changed = true; changed; ) {
    changed = false;
    for (const group of groups) {
      if (group.filter((k) => hidden[k]).length !== 1) continue;
      let pick = -1;
      for (const k of group) if (!hidden[k] && values[k]! > 0 && (pick < 0 || values[k]! < values[pick]!)) pick = k;
      if (pick >= 0) {
        hidden[pick] = true;
        changed = true;
      }
    }
  }
}

/**
 * A cross-tab as a shared report shows it: cells and totals under the minimum hidden, then enough others that no row,
 * column or line of totals gives one back. A shown cell keeps a percentage only when its total is shown, and the
 * expected count and the test only when both are; the chi-square test goes when anything is hidden.
 */
function suppressCrossTab(table: CrossTab, small: (n: number) => boolean): ReportCrossTab {
  const R = table.rows.length;
  const C = table.columns.length;
  // One list: the cells row by row, then the row totals, then the column totals.
  const cellAt = (i: number, j: number) => i * C + j;
  const rowAt = (i: number) => R * C + i;
  const colAt = (j: number) => R * C + R + j;
  const values = [...table.cells.flat().map((c) => c.count), ...table.rowTotals, ...table.columnTotals];
  const hidden = values.map(small);
  if (!hidden.includes(true)) return table;
  const rows = Array.from({ length: R }, (_, i) => i);
  const cols = Array.from({ length: C }, (_, j) => j);
  hideComplements(values, hidden, [
    ...rows.map((i) => [...cols.map((j) => cellAt(i, j)), rowAt(i)]),
    ...cols.map((j) => [...rows.map((i) => cellAt(i, j)), colAt(j)]),
    rows.map(rowAt),
    cols.map(colAt),
  ]);
  const { chiSquare: _chiSquare, ...rest } = table;
  return {
    ...rest,
    cells: table.cells.map((line, i) =>
      line.map((c, j): ReportCrossTabCell => {
        if (hidden[cellAt(i, j)]) return { count: 0, rowPercent: 0, columnPercent: 0, expected: 0, hidden: true };
        const rowShown = !hidden[rowAt(i)];
        const colShown = !hidden[colAt(j)];
        return {
          count: c.count,
          ...(rowShown ? { rowPercent: c.rowPercent } : {}),
          ...(colShown ? { columnPercent: c.columnPercent } : {}),
          ...(rowShown && colShown ? { expected: c.expected, ...(c.differs ? { differs: c.differs } : {}), ...(c.p !== undefined ? { p: c.p } : {}) } : {}),
        };
      }),
    ),
    rowTotals: table.rowTotals.map((n, i) => (hidden[rowAt(i)] ? 0 : n)),
    columnTotals: table.columnTotals.map((n, j) => (hidden[colAt(j)] ? 0 : n)),
  };
}

/** The questions a report may show: all but personal data and free text. For a screen that lets someone pick them. */
export function reportQuestions(survey: Survey): string[] {
  const pii = reportPersonalData([survey]).keys;
  return allQuestions(survey).filter((q) => !pii.has(q.id) && !NOT_SHOWN.has(q.type)).map((q) => q.id);
}
