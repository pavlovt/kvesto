/**
 * Responses as CSV. Columns come from `responseColumns`, so the CSV, the
 * dashboard table and the Excel export (in `@kvesto/export`) agree.
 */
import { own, setOwn, walkElements, type Survey, type SurveyResponse } from "@kvesto/schema";
import { responseColumns, responseRow } from "./table.js";

export interface ExportOptions {
  /** Choice values instead of labels. Default false (labels). */
  values?: boolean;
  /** Labels in this locale. */
  locale?: string;
}

/**
 * The header of an export and a function that makes one response's cells. `responses` decide how many columns there are
 * (rows added to a grid, items of a repeating panel); see `columnShapeKeys` for the part of them that matters.
 */
function exportLayout(survey: Survey, responses: SurveyResponse[], options: ExportOptions) {
  const columns = responseColumns(survey, responses, options.locale);
  const hidden = survey.hiddenFields ?? [];
  const header = ["id", "submitted", "status", ...columns.map((c) => (options.values ? c.key : c.label)), ...hidden.map((h) => `hidden.${h}`)];
  const cellsOf = (r: SurveyResponse): string[] => {
    const cells = responseRow(survey, columns, r, options);
    const h = (r.meta?.hidden ?? {}) as Record<string, unknown>;
    return [
      r.id,
      r.createdAt,
      r.status ?? "complete",
      ...columns.map((c) => own(cells, c.key) ?? ""),
      ...hidden.map((name) => (typeof h[name] === "string" ? (h[name] as string) : "")),
    ];
  };
  return { header, cellsOf };
}
/** The header and rows of an export: response columns first, then answers, then hidden fields. */
export function exportTable(survey: Survey, responses: SurveyResponse[], options: ExportOptions = {}): { header: string[]; rows: string[][] } {
  const { header, cellsOf } = exportLayout(survey, responses, options);
  return { header, rows: responses.map(cellsOf) };
}
/**
 * A cell that a spreadsheet would run as a formula (`=`, `+`, `-`, `@`, tab or
 * carriage return first) gets a leading apostrophe, so an answer can never
 * execute in Excel or Sheets (CSV injection).
 */
export function safeCell(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

const csvCell = (v: string) => {
  const s = safeCell(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Responses as CSV (RFC 4180, CRLF line ends, with a byte order mark so Excel reads UTF-8). */
export function responsesToCsv(survey: Survey, responses: SurveyResponse[], options: ExportOptions = {}): string {
  const writer = csvWriter(survey, responses, options);
  return writer.head + responses.map(writer.row).join("");
}
/**
 * The answers whose contents decide how many columns an export has: a grid that lets respondents add rows, and the
 * outermost repeating panels. A streamed export reads them from every response first (`columnShape`), so its header is
 * known before the first row, and keeps nothing else.
 */
export function columnShapeKeys(survey: Survey): string[] {
  const keys = new Set<string>();
  walkElements(survey, (el, at) => {
    if (el.type === "grid" && el.addRows) keys.add(el.id);
    if (at.repeats?.length) keys.add(at.repeats[0]!);
  });
  return [...keys];
}
/** What `columnShapeKeys` names from one response: pass these, for every response, to `csvWriter`. */
export function columnShape(response: SurveyResponse, keys: string[]): SurveyResponse {
  const answers: SurveyResponse["answers"] = {};
  for (const key of keys) if (own(response.answers, key) !== undefined) setOwn(answers, key, own(response.answers, key)!);
  return { ...response, answers, meta: undefined } as SurveyResponse;
}
/**
 * Responses as CSV a page at a time: `head` first, then `row` for each response, in the order wanted. The output of
 * all of them together is what `responsesToCsv` returns. `shape` is `columnShape` of every response (nothing is needed
 * when `columnShapeKeys` is empty).
 */
export function csvWriter(survey: Survey, shape: SurveyResponse[], options: ExportOptions = {}): { head: string; row(response: SurveyResponse): string } {
  const { header, cellsOf } = exportLayout(survey, shape, options);
  const line = (cells: string[]) => cells.map(csvCell).join(",") + "\r\n";
  return { head: "\uFEFF" + line(header), row: (response) => line(cellsOf(response)) };
}
