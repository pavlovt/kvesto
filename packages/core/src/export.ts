/**
 * Responses as CSV. Columns come from `responseColumns`, so the CSV, the
 * dashboard table and the Excel export (in `@kvesto/export`) agree.
 */
import { own, setOwn, walkElements, type Survey, type SurveyResponse } from "@kvesto/schema";
import { repeatItems } from "./logic.js";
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
 * What `columnShape` of every response says, kept as a union instead of a list with one entry per response: the row
 * keys a grid's answers had (first seen first), the most items of each repeating panel, and of each panel inside one.
 * `add` each response (a page at a time, then let it go); `shape()` is a short list that gives `csvWriter` exactly the
 * columns the full list would.
 */
export function columnShapeAccumulator(survey: Survey): { needed: boolean; add(response: SurveyResponse): void; shape(): SurveyResponse[] } {
  const grids = new Map<string, Set<string>>();
  const chains = new Map<string, [string, string | undefined]>();
  const repeats = new Map<string, number>();
  walkElements(survey, (el, at) => {
    if (el.type === "grid" && el.addRows) grids.set(el.id, new Set());
    if (at.repeats?.length) {
      chains.set(at.repeats.slice(0, 2).join(">"), [at.repeats[0]!, at.repeats[1]]);
      repeats.set(at.repeats[0]!, 0);
    }
  });
  const bump = (panel: string, n: number) => repeats.set(panel, Math.max(repeats.get(panel) ?? 0, n));
  return {
    /** False when the survey's columns do not depend on the answers: there is nothing to read first. */
    needed: grids.size > 0 || chains.size > 0,
    add(response) {
      for (const [id, found] of grids) {
        const v = own(response.answers, id);
        if (v && typeof v === "object" && !Array.isArray(v)) for (const k of Object.keys(v)) found.add(k);
      }
      for (const [outer, inner] of chains.values()) {
        const items = repeatItems(own(response.answers, outer));
        bump(outer, items.length);
        if (inner) for (const item of items) bump(inner, repeatItems(own(item, inner)).length);
      }
    },
    shape() {
      const out: SurveyResponse[] = [];
      const make = (key: string, value: unknown) => {
        const answers: SurveyResponse["answers"] = {};
        setOwn(answers, key, value as never);
        out.push({ id: "", surveyId: survey.id, createdAt: "", answers } as SurveyResponse);
      };
      const single = (key: string, value: unknown) => {
        const o: Record<string, unknown> = {};
        setOwn(o, key, value);
        return o;
      };
      // One response for each row key, in the order they were first seen (an object would sort numeric keys first).
      for (const [id, found] of grids) for (const k of found) make(id, single(k, 1));
      const inners = new Map<string, number>();
      for (const [, inner] of chains.values()) if (inner) inners.set(inner, repeats.get(inner) ?? 0);
      const outers = new Set([...chains.values()].map(([o]) => o));
      for (const outer of outers) {
        const n = repeats.get(outer) ?? 0;
        if (!n) continue;
        // The first item holds the inner panels' counts, the others only count.
        const first: Record<string, unknown> = {};
        for (const [o, inner] of chains.values()) if (o === outer && inner && (inners.get(inner) ?? 0) > 0) setOwn(first, inner, Array.from({ length: inners.get(inner)! }, () => ({})));
        make(outer, [first, ...Array.from({ length: n - 1 }, () => ({}))]);
      }
      return out;
    },
  };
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
