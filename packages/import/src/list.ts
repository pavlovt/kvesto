/**
 * A plain list of questions in a spreadsheet: one row per question, with a header row naming the columns. Column
 * names are matched loosely, so most hand-made lists and form builders' exports of their questions read as they are.
 */
import { slug, Ids, finish, truthy, type ImportIssue, type ImportResult, type Origins } from "./build.js";
import type { ElementInput, SurveyInput } from "@kvesto/core";
import type { Rows } from "./read.js";

const COLUMNS: Record<string, string[]> = {
  title: ["question", "title", "label", "text", "question text", "prompt", "item"],
  type: ["type", "question type", "kind", "format", "answer type"],
  choices: ["choices", "options", "answers", "answer options", "values"],
  required: ["required", "mandatory", "compulsory"],
  id: ["id", "name", "key", "variable", "code"],
  description: ["description", "help", "hint", "help text", "note"],
  page: ["page", "section", "group"],
  min: ["min", "minimum", "from", "scale min"],
  max: ["max", "maximum", "to", "scale max"],
};

type Kind = { type: string; inputType?: string; choices?: boolean; rating?: boolean };

/** Type names people write, as Kvesto types. Kvesto's own names (`single-choice`, …) work too. */
const TYPES: Record<string, Kind> = {
  text: { type: "text" }, "short-text": { type: "text" }, "short-answer": { type: "text" }, string: { type: "text" }, input: { type: "text" },
  comment: { type: "comment" }, paragraph: { type: "comment" }, "long-text": { type: "comment" }, "long-answer": { type: "comment" }, textarea: { type: "comment" }, essay: { type: "comment" },
  "single-choice": { type: "single-choice", choices: true }, single: { type: "single-choice", choices: true }, radio: { type: "single-choice", choices: true }, choice: { type: "single-choice", choices: true }, "single-select": { type: "single-choice", choices: true }, "select-one": { type: "single-choice", choices: true },
  "multiple-choice": { type: "multiple-choice", choices: true }, checkbox: { type: "multiple-choice", choices: true }, checkboxes: { type: "multiple-choice", choices: true }, multi: { type: "multiple-choice", choices: true }, "multi-select": { type: "multiple-choice", choices: true }, "select-multiple": { type: "multiple-choice", choices: true }, "select-many": { type: "multiple-choice", choices: true },
  dropdown: { type: "dropdown", choices: true }, select: { type: "dropdown", choices: true }, list: { type: "dropdown", choices: true },
  rating: { type: "rating", rating: true }, scale: { type: "rating", rating: true }, "linear-scale": { type: "rating", rating: true }, stars: { type: "rating", rating: true }, likert: { type: "rating", rating: true },
  boolean: { type: "boolean" }, bool: { type: "boolean" }, "yes-no": { type: "boolean" }, yesno: { type: "boolean" },
  number: { type: "text", inputType: "number" }, numeric: { type: "text", inputType: "number" }, integer: { type: "text", inputType: "number" }, decimal: { type: "text", inputType: "number" },
  email: { type: "text", inputType: "email" }, "e-mail": { type: "text", inputType: "email" },
  date: { type: "text", inputType: "date" }, time: { type: "text", inputType: "time" },
  phone: { type: "text", inputType: "tel" }, tel: { type: "text", inputType: "tel" }, telephone: { type: "text", inputType: "tel" },
  url: { type: "text", inputType: "url" }, link: { type: "text", inputType: "url" }, website: { type: "text", inputType: "url" },
  ranking: { type: "ranking", choices: true }, rank: { type: "ranking", choices: true },
  file: { type: "file" }, upload: { type: "file" }, "file-upload": { type: "file" },
  signature: { type: "signature" }, recording: { type: "recording" }, audio: { type: "recording" },
  tags: { type: "tags", choices: true },
};

const normalise = (s: string) => s.trim().toLowerCase().replace(/[\s_/]+/g, "-");

/** Choices from one cell: separated by `|`, `;` or line breaks (or commas, when none of those is used). */
export function splitChoices(cell: string): string[] {
  const sep = /[|;\n]/.test(cell) ? /\s*[|;\n]\s*/ : /\s*,\s*/;
  return cell.split(sep).map((s) => s.trim()).filter(Boolean);
}

export function fromQuestionList(rows: Rows, options: { id?: string; title?: string; sheet?: string } = {}): ImportResult {
  const issues: ImportIssue[] = [];
  const origins: Origins = new Map();
  const sheet = options.sheet;
  const where = (row: number) => (sheet ? { sheet, row } : { row });
  const headerAt = rows.findIndex((r) => r.some((c) => c.trim()));
  if (headerAt < 0) throw new Error("The file is empty");
  const header = rows[headerAt]!.map(normalise);
  const columns = new Map<string, number>();
  for (const [field, names] of Object.entries(COLUMNS)) {
    const i = header.findIndex((h) => names.map(normalise).includes(h));
    if (i >= 0) columns.set(field, i);
  }
  if (!columns.has("title")) throw new Error(`No question column: name one "question" or "title" (found ${rows[headerAt]!.filter(Boolean).map((h) => `"${h}"`).join(", ")})`);
  const known = new Set(columns.values());
  const ignored = rows[headerAt]!.filter((h, i) => h.trim() && !known.has(i));
  if (ignored.length) issues.push({ ...where(headerAt + 1), message: `These columns were not used: ${ignored.join(", ")}.` });

  const ids = new Ids();
  const pages: { id: string; title?: string; elements: ElementInput[] }[] = [];
  let currentPage = "\0";
  const cell = (row: string[], field: string) => (columns.has(field) ? (row[columns.get(field)!] ?? "").trim() : "");

  rows.slice(headerAt + 1).forEach((row, i) => {
    const at = where(headerAt + i + 2);
    const title = cell(row, "title");
    if (!title) {
      if (row.some((c) => c.trim())) issues.push({ ...at, message: "A row with no question was left out." });
      return;
    }
    const page = cell(row, "page");
    if (!pages.length || (columns.has("page") && page && page !== currentPage)) {
      currentPage = page;
      pages.push({ id: ids.take(page ? slug(page, "page") : "page1", "page"), ...(page ? { title: page } : {}), elements: [] });
    }
    const choiceTexts = splitChoices(cell(row, "choices"));
    const typeText = cell(row, "type");
    let kind: Kind | undefined = typeText ? (Object.hasOwn(TYPES, normalise(typeText)) ? TYPES[normalise(typeText)] : undefined) : choiceTexts.length ? TYPES["single-choice"] : TYPES.text;
    if (!kind) {
      issues.push({ ...at, message: `The type "${typeText}" isn't known; "${title}" became a text question.` });
      kind = TYPES.text!;
    }
    const id = ids.take(cell(row, "id") || slug(title));
    origins.set(id, at);
    const element: Record<string, unknown> = { id, type: kind.type, title };
    if (kind.inputType) element.inputType = kind.inputType;
    const description = cell(row, "description");
    if (description) element.description = description;
    if (truthy(cell(row, "required"))) element.required = true;
    if (kind.choices) {
      if (choiceTexts.length < (kind.type === "ranking" ? 2 : 1)) {
        issues.push({ ...at, message: `"${title}" has no choices; it became a text question.` });
        element.type = "text";
      } else {
        const values = new Ids();
        element.choices = choiceTexts.map((label) => ({ value: values.take(slug(label, "option"), "option"), label }));
      }
    } else if (choiceTexts.length) {
      issues.push({ ...at, message: `The choices of "${title}" were left out: a ${kind.type} question has none.` });
    }
    if (kind.rating) {
      const min = Number(cell(row, "min") || 1);
      const max = Number(cell(row, "max") || 5);
      if (Number.isInteger(min) && Number.isInteger(max) && max > min && max - min <= 20) Object.assign(element, { min, max });
      else issues.push({ ...at, message: `The scale of "${title}" (${min} to ${max}) can't be used; it goes from 1 to 5.` });
    }
    pages.at(-1)!.elements.push(element as unknown as ElementInput);
  });

  if (!pages.length) throw new Error("The file has no questions");
  const title = options.title ?? "Imported survey";
  const survey = { schemaVersion: 1, id: options.id ?? slug(title, "imported"), title, pages } as SurveyInput;
  return { survey: finish(survey, origins, issues), format: "questions", issues };
}
