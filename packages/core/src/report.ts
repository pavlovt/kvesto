/**
 * Shared reports (M61): a saved view of the results as numbers only, safe to hand to people who may not see the
 * responses. It never contains an answer, a text, a file or a `pii` question, and it hides every breakdown, filter
 * and cross-tab that rests on fewer responses than `minimum`, so a small segment cannot single out a person.
 */
import { allQuestions, localizeSurvey, textOf, type Condition, type Survey, type SurveyResponse } from "@kvesto/schema";
import { crossTab, funnel, timingSummary, type CrossTab, type TimingSummary } from "./crosstab.js";
import { summarizeResponses, type MetricSummary } from "./summary.js";
import { filterResponses } from "./table.js";
import { piiQuestions } from "./privacy.js";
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
  /** Per option; a count under the minimum is `null`. */
  counts?: { value: string; label: string; count: number | null }[];
  average?: number;
  metric?: MetricSummary;
}

export interface Report {
  survey: { id: string; title: string };
  minimum: number;
  /** The responses behind the report. */
  base: number;
  /** Fewer than `minimum` responses match, so nothing else is shown. */
  suppressed: boolean;
  questions: ReportQuestion[];
  /** Questions left out because too few answered them, or because they hold personal data or free text. */
  hiddenQuestions: number;
  crossTabs: (CrossTab | { row: string; column: string; hidden: true })[];
  /** Pages and how many reached each (null when under the minimum); partial responses count here. */
  funnel?: { id: string; title: string; reached: number | null; dropPercent: number | null }[];
  timing?: TimingSummary[];
}

/** Types whose answers are free text, files or a signature: a summary would be the answers themselves. */
const NOT_SHOWN = new Set(["text", "comment", "file", "signature", "recording", "location", "barcode", "scan", "photo"]);

/**
 * The report for a survey's responses. `minimum` defaults to the survey's `settings.reportMinimum`, then 5.
 * Cells and totals of a cross-tab under the minimum are hidden (`count` and the figures that follow from it become 0
 * and the cell is marked); a cross-tab with too few responses in all is replaced by `{ hidden: true }`.
 */
export function buildReport(survey: Survey, responses: SurveyResponse[], config: ReportConfig = {}, minimumOverride?: number): Report {
  const minimum = Math.max(1, minimumOverride ?? survey.settings?.reportMinimum ?? DEFAULT_REPORT_MINIMUM);
  const localized = localizeSurvey(survey, config.locale);
  const pii = piiQuestions(survey);
  const shown = filterResponses(responses, { status: config.status ?? "complete", from: config.from, to: config.to, hidden: config.hidden ?? {}, where: config.where }).filter((r) => !config.excludeFlagged || !storedFlags(r).length);
  const base = shown.length;
  const head = { survey: { id: survey.id, title: textOf(localized.title) }, minimum, base };
  if (base < minimum) return { ...head, suppressed: true, questions: [], hiddenQuestions: 0, crossTabs: [] };

  let hiddenQuestions = 0;
  const questions: ReportQuestion[] = [];
  for (const item of summarizeResponses(survey, shown, 0, config.locale)) {
    const q = item.question;
    if (pii.has(q.id) || NOT_SHOWN.has(q.type) || item.repeat || item.answered < minimum) {
      hiddenQuestions++;
      continue;
    }
    questions.push({
      id: q.id,
      title: textOf(q.title),
      type: q.type,
      answered: item.answered,
      ...(item.counts ? { counts: item.counts.map((c) => ({ ...c, count: c.count > 0 && c.count < minimum ? null : c.count })) } : {}),
      ...(item.average !== undefined ? { average: item.average } : {}),
      ...(item.metric ? { metric: item.metric } : {}),
    });
  }

  const crossTabs: Report["crossTabs"] = (config.crossTabs ?? []).map(({ row, column }) => {
    const table = pii.has(row) || pii.has(column) ? null : crossTab(survey, shown, row, column, { locale: config.locale, status: "all" });
    if (!table || table.base < minimum) return { row, column, hidden: true as const };
    const keep = (n: number) => n === 0 || n >= minimum;
    return {
      ...table,
      cells: table.cells.map((line) =>
        line.map((c) => (keep(c.count) ? c : { count: 0, rowPercent: 0, columnPercent: 0, expected: 0, hidden: true as const })),
      ),
      rowTotals: table.rowTotals.map((n) => (keep(n) ? n : 0)),
      columnTotals: table.columnTotals.map((n) => (keep(n) ? n : 0)),
    };
  });

  const timing = config.timing ? timingSummary(survey, shown, config.locale).filter((t) => t.n >= minimum) : undefined;
  // The funnel needs the partial responses too: the same filter without the status.
  const everyone = config.funnel ? filterResponses(responses, { status: "all", from: config.from, to: config.to, hidden: config.hidden ?? {}, where: config.where }).filter((r) => !config.excludeFlagged || !storedFlags(r).length) : [];
  const steps =
    config.funnel && everyone.length >= minimum
      ? funnel(survey, everyone, config.locale).map((s) => (s.reached > 0 && s.reached < minimum ? { id: s.id, title: s.title, reached: null, dropPercent: null } : s))
      : undefined;
  return {
    ...head,
    suppressed: false,
    questions,
    hiddenQuestions,
    crossTabs,
    ...(steps ? { funnel: steps } : {}),
    ...(timing ? { timing } : {}),
  };
}

/** The questions a report may show: all but personal data and free text. For a screen that lets someone pick them. */
export function reportQuestions(survey: Survey): string[] {
  const pii = piiQuestions(survey);
  return allQuestions(survey).filter((q) => !pii.has(q.id) && !NOT_SHOWN.has(q.type)).map((q) => q.id);
}
