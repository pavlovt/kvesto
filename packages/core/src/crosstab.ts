/**
 * Results analysis: cross-tabs of two questions with significance tests, time spent per page and question, a
 * funnel of where people stop, and score trends over time. All of it takes the survey and its responses, runs
 * anywhere, and counts only what respondents answered. Each also comes as an accumulator (`crossTabAccumulator`, ...)
 * that takes the responses one at a time and keeps only counts (step 4.6).
 */
import { own, setOwn, allQuestions, localizeSurvey, textOf, type Question, type Survey, type SurveyResponse } from "@kvesto/schema";
import { feed, OrderedSum, ratingMetricOfCounts, type Accumulator, type FeedOrder } from "./summary-stream.js";
import type { MetricSummary } from "./summary.js";

// ── Statistics ──

// The published coefficients, with all their digits, though a double keeps fewer.
// oxlint-disable no-loss-of-precision
/** ln Γ(x), by the Lanczos approximation. */
function logGamma(x: number): number {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x;
  let t = x + 5.5;
  t -= (x + 0.5) * Math.log(t);
  let series = 1.000000000190015;
  for (const coefficient of c) series += coefficient / ++y;
  return -t + Math.log((2.5066282746310005 * series) / x);
}

/** The regularized upper incomplete gamma function Q(a, x): series below a + 1, continued fraction above. */
function gammaQ(a: number, x: number): number {
  if (x <= 0) return 1;
  if (x < a + 1) {
    let sum = 1 / a;
    let term = sum;
    for (let n = 1; n < 500; n++) {
      term *= x / (a + n);
      sum += term;
      if (Math.abs(term) < Math.abs(sum) * 1e-14) break;
    }
    return 1 - sum * Math.exp(-x + a * Math.log(x) - logGamma(a));
  }
  const tiny = 1e-300;
  let b = x + 1 - a;
  let c = 1 / tiny;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 500; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < tiny) d = tiny;
    c = b + an / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const delta = d * c;
    h *= delta;
    if (Math.abs(delta - 1) < 1e-14) break;
  }
  return Math.exp(-x + a * Math.log(x) - logGamma(a)) * h;
}

/** The probability that a chi-square variable with `df` degrees of freedom is at least `statistic`. */
export function chiSquareP(statistic: number, df: number): number {
  return df > 0 ? gammaQ(df / 2, statistic / 2) : 1;
}

/** The standard normal distribution function. */
export function normalCdf(z: number): number {
  return 1 - 0.5 * erfc(z / Math.SQRT2);
}

/** The complementary error function (W. J. Cody's rational approximations, good to about 1e-15). */
function erfc(x: number): number {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const r =
    t *
    Math.exp(
      -z * z -
        1.26551223 +
        t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))))))
    );
  return x >= 0 ? r : 2 - r;
}

/** The p-value of a two-sided z test, accurate in the tails (the series in `erfc` is relative to the tail). */
export function twoSidedP(z: number): number {
  return erfc(Math.abs(z) / Math.SQRT2);
}

// ── Dimensions: what a question can be cross-tabulated by ──

export interface Category {
  value: string;
  label: string;
}

interface Dimension {
  question: Question;
  categories: Category[];
  /** The categories a response's answer falls in (several for multiple choice). */
  of(answer: unknown): string[];
  /** Whether one response can fall in more than one category, which makes a chi-square test invalid. */
  multiple: boolean;
}

/** The question types that can be a row or a column: those with a fixed set of answers. */
export function crossTabQuestions(survey: Survey, locale?: string): Question[] {
  return allQuestions(localizeSurvey(survey, locale)).filter((q) => dimensionOf(q) !== null);
}

function dimensionOf(question: Question): Dimension | null {
  const choices = (list: { value: string; label: unknown }[]): Category[] => list.map((c) => ({ value: c.value, label: textOf(c.label as never) }));
  switch (question.type) {
    case "single-choice":
    case "dropdown":
    case "image-choice": {
      if (!Array.isArray(question.choices)) return null; // remote and list choices are not resolved here
      const multiple = question.type === "image-choice" && question.multiple === true;
      return { question, categories: choices(question.choices as never), multiple, of: (a) => (Array.isArray(a) ? a.map(String) : a === undefined || a === null || a === "" ? [] : [String(a)]) };
    }
    case "multiple-choice":
    case "tags": {
      if (!Array.isArray(question.choices)) return null;
      return { question, categories: choices(question.choices as never), multiple: true, of: (a) => (Array.isArray(a) ? a.map(String) : []) };
    }
    case "boolean":
      return {
        question,
        categories: [
          { value: "true", label: "Yes" },
          { value: "false", label: "No" },
        ],
        multiple: false,
        of: (a) => (typeof a === "boolean" ? [String(a)] : []),
      };
    case "rating": {
      if (question.max - question.min > 20) return null;
      const categories: Category[] = [];
      for (let v = question.min; v <= question.max; v++) categories.push({ value: String(v), label: String(v) });
      return { question, categories, multiple: false, of: (a) => (typeof a === "number" ? [String(a)] : []) };
    }
    default:
      return null;
  }
}

// ── Cross-tabs ──

export interface CrossTabCell {
  count: number;
  /** Of the row's responses, the share in this column, in percent. */
  rowPercent: number;
  /** Of the column's responses, the share in this row, in percent. */
  columnPercent: number;
  /** The count expected if the two questions were independent. */
  expected: number;
  /** This column's share of the row against the other columns together: higher, lower, or no difference at the chosen level. */
  differs?: "higher" | "lower";
  /** The p-value of that comparison (a two-proportion z test). */
  p?: number;
  /**
   * Set in a shared report (M61) when the count is under its minimum, or would give such a count back (S25): the
   * figures are then zero and not to be shown.
   */
  hidden?: true;
}

export interface CrossTab {
  row: { id: string; title: string };
  column: { id: string; title: string };
  rows: Category[];
  columns: Category[];
  cells: CrossTabCell[][];
  rowTotals: number[];
  columnTotals: number[];
  /** Responses that answered both questions: the base of every percentage. */
  base: number;
  /** Pearson's chi-square test of independence. Absent when the table is too small or a question takes several answers. */
  chiSquare?: { statistic: number; df: number; p: number; /** Cells with an expected count under 5: the test is unreliable if many. */ smallCells: number };
}

export interface CrossTabOptions {
  locale?: string;
  /** The significance level for marking cells. Default 0.05. */
  alpha?: number;
  /** Responses to count: `complete` (default), or `all` with partial ones. */
  status?: "complete" | "all";
}

/**
 * Cross-tabulate two questions: how many answered each pair of choices. Percentages and tests use the responses
 * that answered both. For two questions with one answer each, `chiSquare` tests independence of the table and
 * each cell is compared, as a column proportion, with the same row's share in all the other columns (a two-sided z
 * test with a pooled proportion). Returns null when either question cannot be cross-tabulated.
 */
export function crossTab(survey: Survey, responses: SurveyResponse[], rowId: string, columnId: string, options: CrossTabOptions = {}): CrossTab | null {
  return feed(crossTabAccumulator(survey, rowId, columnId, options), responses);
}

/**
 * `crossTab` one response at a time: only the count per pair of categories is kept. The result is null (whatever was
 * added) when either question cannot be cross-tabulated.
 */
export function crossTabAccumulator(survey: Survey, rowId: string, columnId: string, options: CrossTabOptions = {}): Accumulator<CrossTab | null> {
  const questions = allQuestions(localizeSurvey(survey, options.locale));
  const find = (id: string) => questions.find((q) => q.id === id);
  const rowQ = find(rowId);
  const colQ = find(columnId);
  const row = rowQ && dimensionOf(rowQ);
  const column = colQ && dimensionOf(colQ);
  if (!row || !column || !rowQ || !colQ) return { add() {}, result: () => null };
  const counts = row.categories.map(() => column.categories.map(() => 0));
  const rowIndex = new Map(row.categories.map((c, i) => [c.value, i]));
  const colIndex = new Map(column.categories.map((c, i) => [c.value, i]));
  let base = 0;
  return {
    add(r) {
      if (options.status !== "all" && r.status === "partial") return;
      const rows = row.of(own(r.answers, rowId)).filter((v) => rowIndex.has(v));
      const cols = column.of(own(r.answers, columnId)).filter((v) => colIndex.has(v));
      if (!rows.length || !cols.length) return;
      base++;
      for (const rv of rows) for (const cv of cols) counts[rowIndex.get(rv)!]![colIndex.get(cv)!]!++;
    },
    result: () => crossTabOf(rowQ, colQ, row, column, counts, base, options.alpha ?? 0.05),
  };
}

/** The cross-tab of the counts: percentages, expected counts and the tests. */
function crossTabOf(rowQ: Question, colQ: Question, row: Dimension, column: Dimension, counts: number[][], base: number, alpha: number): CrossTab {
  const rowTotals = counts.map((cells) => cells.reduce((a, b) => a + b, 0));
  const columnTotals = column.categories.map((_, j) => counts.reduce((a, cells) => a + cells[j]!, 0));
  const grand = rowTotals.reduce((a, b) => a + b, 0);
  const single = !row.multiple && !column.multiple;

  const zCritical = (() => {
    // The z at which a two-sided test reaches `alpha`, by bisection on the p-value.
    let lo = 0;
    let hi = 10;
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2;
      if (twoSidedP(mid) > alpha) lo = mid;
      else hi = mid;
    }
    return hi;
  })();

  const cells = counts.map((line, i) =>
    line.map((count, j): CrossTabCell => {
      const expected = grand ? (rowTotals[i]! * columnTotals[j]!) / grand : 0;
      const cell: CrossTabCell = {
        count,
        rowPercent: rowTotals[i] ? round((count / rowTotals[i]!) * 100) : 0,
        columnPercent: columnTotals[j] ? round((count / columnTotals[j]!) * 100) : 0,
        expected: Math.round(expected * 100) / 100,
      };
      // This column against all the others, for the row's share: the usual column-proportion comparison.
      const n1 = columnTotals[j]!;
      const n2 = grand - n1;
      if (single && n1 > 0 && n2 > 0) {
        const pooled = rowTotals[i]! / grand;
        const se = Math.sqrt(pooled * (1 - pooled) * (1 / n1 + 1 / n2));
        if (se > 0) {
          const z = (count / n1 - (rowTotals[i]! - count) / n2) / se;
          cell.p = twoSidedP(z);
          if (Math.abs(z) >= zCritical) cell.differs = z > 0 ? "higher" : "lower";
        }
      }
      return cell;
    }),
  );

  const result: CrossTab = {
    row: { id: rowQ.id, title: textOf(rowQ.title) },
    column: { id: colQ.id, title: textOf(colQ.title) },
    rows: row.categories.map((c) => ({ ...c })),
    columns: column.categories.map((c) => ({ ...c })),
    cells,
    rowTotals,
    columnTotals,
    base,
  };
  if (single && grand > 0) {
    const liveRows = rowTotals.filter((n) => n > 0).length;
    const liveCols = columnTotals.filter((n) => n > 0).length;
    if (liveRows >= 2 && liveCols >= 2) {
      let statistic = 0;
      let small = 0;
      counts.forEach((line, i) =>
        line.forEach((count, j) => {
          if (!rowTotals[i] || !columnTotals[j]) return;
          const expected = (rowTotals[i]! * columnTotals[j]!) / grand;
          statistic += (count - expected) ** 2 / expected;
          if (expected < 5) small++;
        }),
      );
      const df = (liveRows - 1) * (liveCols - 1);
      result.chiSquare = { statistic: Math.round(statistic * 1e6) / 1e6, df, p: chiSquareP(statistic, df), smallCells: small };
    }
  }
  return result;
}

const round = (x: number) => Math.round(x * 10) / 10;

// ── Timing ──

export interface TimingSummary {
  /** A page id, or a question id in a survey shown one question at a time. */
  id: string;
  title: string;
  kind: "page" | "question";
  /** Responses that recorded a time for it. */
  n: number;
  /** In seconds. */
  mean: number;
  median: number;
  p90: number;
}

/** The recorded times of one response: only finite, non-negative numbers up to a day, whatever a client sent. */
export function timingsOf(response: SurveyResponse): Record<string, number> {
  const raw = (response.meta as { timings?: unknown } | undefined)?.timings;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, number> = {};
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) if (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 86_400) setOwn(out, id, v);
  return out;
}

/** The seconds spent per page (and per question, where the survey was shown one at a time): mean, median and the 90th percentile. */
export function timingSummary(survey: Survey, responses: SurveyResponse[], locale?: string): TimingSummary[] {
  return feed(timingAccumulator(survey, locale), responses);
}

/**
 * `timingSummary` one response at a time. Per page and question it keeps how many recorded each time (one entry per
 * distinct time, at most one per response), so the mean, the median and the 90th percentile stay exact.
 */
export function timingAccumulator(survey: Survey, locale?: string): Accumulator<TimingSummary[]> {
  const localized = localizeSurvey(survey, locale);
  const rows: { id: string; title: string; kind: "page" | "question" }[] = [];
  for (const page of localized.pages) {
    rows.push({ id: page.id, title: textOf(page.title) || page.id, kind: "page" });
  }
  for (const q of allQuestions(localized)) rows.push({ id: q.id, title: textOf(q.title), kind: "question" });
  const histograms = rows.map(() => new Map<number, number>());
  return {
    add(r) {
      const t = timingsOf(r);
      rows.forEach(({ id }, i) => {
        // Own properties only: a page called `constructor` has no time unless one was recorded for it.
        if (!Object.hasOwn(t, id)) return;
        const histogram = histograms[i]!;
        histogram.set(t[id]!, (histogram.get(t[id]!) ?? 0) + 1);
      });
    },
    result: () =>
      rows.flatMap(({ id, title, kind }, i) => {
        const times = [...histograms[i]!].sort((a, b) => a[0] - b[0]);
        if (!times.length) return [];
        const ranks: number[] = [];
        let n = 0;
        let sum = 0;
        for (const [time, count] of times) {
          // Added one at a time, in order, as the sorted list was: the same sum to the last bit.
          for (let k = 0; k < count; k++) sum += time;
          n += count;
          ranks.push(n);
        }
        return [{ id, title, kind, n, mean: Math.round((sum / n) * 10) / 10, median: Math.round(percentileOf(times, ranks, 0.5) * 10) / 10, p90: Math.round(percentileOf(times, ranks, 0.9) * 10) / 10 }];
      }),
  };
}

/**
 * The `p` percentile of the sorted list the counts stand for (linear between the two nearest ranks), read from the
 * times sorted with their counts; `ranks` are the running totals of the counts. The list is not empty.
 */
function percentileOf(times: [number, number][], ranks: number[], p: number): number {
  const n = ranks.at(-1)!;
  const at = (n - 1) * p;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  /** The value at a 0-based position in the sorted list. */
  const value = (k: number) => {
    let a = 0;
    let b = ranks.length - 1;
    while (a < b) {
      const mid = (a + b) >> 1;
      if (ranks[mid]! > k) b = mid;
      else a = mid + 1;
    }
    return times[a]![0];
  };
  return value(lo) + (value(hi) - value(lo)) * (at - lo);
}

/** The total seconds a response took, from its page times, or null when none were recorded. */
export function totalSeconds(response: SurveyResponse, survey: Survey): number | null {
  const t = timingsOf(response);
  const pages = survey.pages.map((p) => own(t, p.id)).filter((v): v is number => v !== undefined);
  return pages.length ? pages.reduce((a, b) => a + b, 0) : null;
}

// ── Funnel ──

export interface FunnelStep {
  id: string;
  title: string;
  /** Responses that got to this page: completed, or (partial) answered something on it or on a later page. */
  reached: number;
  /** Of the previous page's `reached`, how many did not reach this one, in percent (0 for the first page). */
  dropPercent: number;
}

/** Where people stop, page by page. Skipped pages (hidden by logic) count a response as passing through. */
export function funnel(survey: Survey, responses: SurveyResponse[], locale?: string): FunnelStep[] {
  return feed(funnelAccumulator(survey, locale), responses);
}

/** `funnel` one response at a time: it keeps how many stopped at each page. */
export function funnelAccumulator(survey: Survey, locale?: string): Accumulator<FunnelStep[]> {
  const localized = localizeSurvey(survey, locale);
  const pageOfQuestion = new Map<string, number>();
  localized.pages.forEach((page, i) => {
    for (const q of allQuestions({ ...localized, pages: [page] })) pageOfQuestion.set(q.id, i);
  });
  /** `stoppedAt[f + 1]`: the responses whose furthest page is `f` (-1: none answered). */
  const stoppedAt = [0, ...localized.pages.map(() => 0)];
  let total = 0;
  return {
    add(r) {
      total++;
      if (r.status !== "partial") {
        stoppedAt[localized.pages.length]!++;
        return;
      }
      let last = -1;
      for (const [id, value] of Object.entries(r.answers)) {
        const page = pageOfQuestion.get(id);
        const answered = value !== undefined && value !== null && value !== "" && !(Array.isArray(value) && value.length === 0);
        if (page !== undefined && answered && page > last) last = page;
      }
      stoppedAt[last + 1]!++;
    },
    result() {
      // How many got at least to each page: the sum from the last page back.
      const atLeast = localized.pages.map(() => 0);
      for (let i = localized.pages.length - 1, sum = 0; i >= 0; i--) atLeast[i] = sum += stoppedAt[i + 1]!;
      let previous = total;
      return localized.pages.map((page, i) => {
        const reached = atLeast[i]!;
        const step: FunnelStep = { id: page.id, title: textOf(page.title) || page.id, reached, dropPercent: i === 0 || previous === 0 ? 0 : round(((previous - reached) / previous) * 100) };
        previous = reached;
        return step;
      });
    },
  };
}

// ── Trends ──

export type TrendPeriod = "day" | "week" | "month";

export interface TrendPoint {
  /** The start of the period: `2026-03-01` for a day or the Monday of a week, `2026-03` for a month. */
  period: string;
  n: number;
  metric: MetricSummary;
}

const pad = (n: number) => String(n).padStart(2, "0");
function periodStart(iso: string, period: TrendPeriod): string {
  const d = new Date(iso);
  if (period === "month") return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
  if (period === "week") d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** A score question's metric (NPS, CSAT, CES, Likert) by day, week (from Monday) or month, oldest first; periods with no answers are left out. */
export function metricTrend(survey: Survey, responses: SurveyResponse[], questionId: string, period: TrendPeriod = "week"): TrendPoint[] {
  return feed(trendAccumulator(survey, questionId, period), responses);
}

/**
 * `metricTrend` one response at a time: per period, how many gave each number. `order` is the order the responses are
 * added in (default `oldest-first`), so that a CES average comes out as `metricTrend` adds it.
 */
export function trendAccumulator(survey: Survey, questionId: string, period: TrendPeriod = "week", order: FeedOrder = "oldest-first"): Accumulator<TrendPoint[]> {
  const q = allQuestions(survey).find((x) => x.id === questionId);
  if (!q || q.type !== "rating" || !q.metric) return { add() {}, result: () => [] };
  const metric = q.metric;
  const byPeriod = new Map<string, { n: number; sum: OrderedSum; counts: Map<number, number> }>();
  return {
    add(r) {
      const v = own(r.answers, questionId);
      if (typeof v !== "number" || r.status === "partial") return;
      const key = periodStart(r.createdAt, period);
      const at = byPeriod.get(key) ?? byPeriod.set(key, { n: 0, sum: new OrderedSum(order), counts: new Map() }).get(key)!;
      at.n++;
      at.sum.add(v);
      at.counts.set(v, (at.counts.get(v) ?? 0) + 1);
    },
    result: () =>
      [...byPeriod.entries()]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([key, at]) => ({ period: key, n: at.n, metric: ratingMetricOfCounts(metric, q.min, q.max, at.counts, at.sum.sum) })),
  };
}
