/**
 * Import surveys into Kvesto (M66): XLSForm workbooks and plain question lists, from `.xlsx` or `.csv`. The result is
 * a valid draft survey and a report of everything that couldn't be taken over as it was.
 */
import { MAX_IMPORT_BYTES, readCsv, readXlsx } from "./read.js";
import { fromQuestionList } from "./list.js";
import { fromXlsForm } from "./xlsform.js";
import type { ImportResult } from "./build.js";

export { readCsv, readXlsx, unzip, MAX_IMPORT_BYTES, type Rows } from "./read.js";
export { fromXlsForm, xpathToExpression } from "./xlsform.js";
export { fromQuestionList, splitChoices } from "./list.js";
export type { ImportIssue, ImportResult } from "./build.js";

export interface ImportOptions {
  /** The file's name: its extension says whether it is `.xlsx` or `.csv` when the bytes don't. */
  fileName?: string;
  /** The new survey's id and title. By default they come from the file (an XLSForm's settings) or are made up. */
  id?: string;
  title?: string;
}

const isZip = (b: Uint8Array) => b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;

/**
 * Reads a spreadsheet as a survey. An `.xlsx` workbook with a `survey` sheet is an XLSForm; any other workbook's first
 * sheet, and a CSV file, are read as a list of questions.
 */
export async function importSurvey(data: Uint8Array | ArrayBuffer | string, options: ImportOptions = {}): Promise<ImportResult> {
  const fromName = options.fileName?.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
  const title = options.title ?? (fromName ? fromName[0]!.toUpperCase() + fromName.slice(1) : undefined);
  const named = { ...(options.id ? { id: options.id } : {}), ...(title ? { title } : {}) };
  if (typeof data === "string") return fromQuestionList(readCsv(data), named);
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.byteLength > MAX_IMPORT_BYTES) throw new Error("The file is too large to import");
  if (!isZip(bytes)) {
    if (/\.xlsx?$/i.test(options.fileName ?? "")) throw new Error("This isn't an .xlsx file. Save it as .xlsx (Excel 2007 or later) or .csv and try again.");
    return fromQuestionList(readCsv(new TextDecoder().decode(bytes)), named);
  }
  const sheets = await readXlsx(bytes);
  if ([...sheets.keys()].some((n) => n.trim().toLowerCase() === "survey")) {
    // An XLSForm names itself in its settings; the file name is only a fallback for the title.
    return fromXlsForm(sheets, { ...(options.id ? { id: options.id } : {}), ...(options.title ? { title: options.title } : {}) });
  }
  const [name, rows] = [...sheets.entries()][0] ?? [];
  if (!rows) throw new Error("The workbook has no sheets");
  return fromQuestionList(rows, { ...named, sheet: name });
}
