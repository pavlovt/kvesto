import { validateBarcode, validateLocation } from "./location.js";
import {
  OTHER_CHOICE,
  otherKey,
  resolveChoiceLists,
  resolvedChoices,
  textOf,
  signatureFileRules,
  recordingFileRules,
  gridCellQuestion,
  isQuestion,
  walkElements,
  type AnswerValue,
  type Element,
  type Panel,
  type Answers,
  type FileAnswer,
  type FileQuestion,
  type Question,
  type Survey,
} from "@kvesto/schema";
import { fitsDecimals, matchesPattern } from "./mask.js";
import { ITEM_CHOICE, PHONE_PATTERN, own } from "@kvesto/schema";
import { isEmptyAnswer, pickedIn, repeatChoices, repeatItems, repeatTarget, resolveLogic, type LogicOptions, type ItemLogic, type QuestionChoiceStates, type SurveyLogic } from "./logic.js";
import { isHttpUrl, runValidators, type CustomValidators } from "./validators.js";
import { questionType } from "./question-types.js";
import { labelsFor, message } from "./i18n.js";
import { isFileUrl } from "./files.js";
import { compileExpression, evaluateNode, isEmptyValue, surveyVariables, toAnswerValue, toNumber, type EvaluateOptions } from "./expression.js";

export interface ValidateOptions {
  /** Override `question.required`, e.g. when a `requiredIf` condition holds. */
  required?: boolean;
  /** Functions for `{ "type": "custom", "name": … }` validators, by name. */
  validators?: CustomValidators;
  /** All answers, passed to custom validators that compare questions. */
  answers?: Answers;
  /** Functions, variables and the repeat item for `expression` rules. */
  expression?: EvaluateOptions;
  /** Locale of the messages (and of the labels inside them). Default English. */
  locale?: string;
  /**
   * The survey's `choiceLists`, for a question whose choices are still a `{ list }` reference (one taken from
   * `SurveySchema.parse` output rather than a resolved survey). Without them such a question has no choices.
   */
  choiceLists?: Survey["choiceLists"];
}

const cellTypeHint = {
  text: "cellText",
  number: "cellNumber",
  dropdown: "cellDropdown",
  boolean: "cellBoolean",
} as const;

/** A telephone number as typed: digits with spaces, dashes, dots or brackets, and an optional leading +. */
const TEL_PATTERN = /^\+?(?=(?:[^\d]*\d){5,15}$)[\d\s().-]+$/;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const isFileAnswer = (v: unknown): v is FileAnswer =>
  isRecord(v) &&
  typeof v.name === "string" &&
  typeof v.type === "string" &&
  typeof v.size === "number" &&
  typeof v.url === "string" &&
  isFileUrl(v.url);

/** Does a file (by name and MIME type) match an `accept` list such as ["image/*", ".pdf"]? */
export function fileMatchesAccept(file: { name: string; type: string }, accept: string[] | undefined): boolean {
  if (!accept || accept.length === 0) return true;
  const name = file.name.toLowerCase();
  const type = file.type.toLowerCase();
  return accept.some((raw) => {
    const a = raw.trim().toLowerCase();
    if (a.startsWith(".")) return name.endsWith(a);
    if (a.endsWith("/*")) return type.startsWith(a.slice(0, -1));
    return type === a;
  });
}

/**
 * The media type and size of a `data:` URL, or null for other URLs. A base64 payload is sized by its
 * decoded bytes, any other payload by its length (an upper bound on the bytes it stands for).
 */
function dataUrlInfo(url: string): { type: string; bytes: number } | null {
  const m = /^data:([^,]*),(.*)$/s.exec(url);
  if (!m) return null;
  const params = m[1]!.split(";").map((p) => p.trim());
  const base64 = params.length > 1 && params[params.length - 1]!.toLowerCase() === "base64";
  const type = (params[0] || "text/plain").toLowerCase();
  if (!base64) return { type, bytes: m[2]!.length };
  const b64 = m[2]!.replace(/\s/g, "");
  return { type, bytes: Math.floor((b64.length * 3) / 4) - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0) };
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 102.4) / 10} KB`;
  return `${Math.round(n / (1024 * 104.8576)) / 10} MB`;
}

/** Validates one file against a file question's limits. Returns an error message or null. */
export function validateFile(question: FileQuestion, file: { name: string; type: string; size: number }, locale?: string): string | null {
  if (!fileMatchesAccept(file, question.accept)) return message(locale, "fileType", { name: file.name });
  if (question.maxSize !== undefined && file.size > question.maxSize) {
    return message(locale, "fileSize", { name: file.name, size: formatBytes(question.maxSize) });
  }
  return null;
}

/**
 * Returns an error message for one answer, or null when it is valid: first
 * `required`, then the answer's shape for its question type, then the
 * question's `validators` in order.
 */
export function validateAnswer(question: Question, value: AnswerValue | undefined, options: ValidateOptions = {}): string | null {
  // The type says choices are a list, but a question from an unresolved survey may still hold `{ list }`.
  if ("choices" in question && !Array.isArray(question.choices)) {
    question = { ...question, choices: resolvedChoices(question.choices, options.choiceLists) } as Question;
  }
  const required = options.required ?? question.required ?? false;
  // A consent checkbox counts only when it is ticked.
  if (question.type === "boolean" && question.consent && required && value !== true) return message(options.locale, "consent");
  if (isEmptyAnswer(value)) return required ? message(options.locale, "required") : null;
  const shapeError = checkShape(question, value!, required, options);
  if (shapeError) return shapeError;
  return question.validators?.length
    ? runValidators(question, value!, question.validators, {
        custom: options.validators,
        answers: options.answers ?? {},
        expression: options.expression,
        locale: options.locale,
      })
    : null;
}

/** A question's default answer: `defaultValue`, or `defaultExpr` worked out against the answers. */
export function defaultAnswer(question: Question, answers: Answers, expression: EvaluateOptions = {}): AnswerValue | undefined {
  if (question.defaultValue !== undefined) return question.defaultValue as AnswerValue;
  if (!question.defaultExpr) return undefined;
  try {
    const v = toAnswerValue(evaluateNode(compileExpression(question.defaultExpr), answers, expression));
    return isEmptyValue(v) ? undefined : (v as AnswerValue);
  } catch {
    return undefined;
  }
}

const sameAnswer = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Whether `text` is a real calendar date written YYYY-MM-DD. */
function validDate(text: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

/** Is `value` one of the question's choices, or its "Other"? */
function isChoice(question: { choices: { value: string }[]; other?: unknown; choicesFrom?: unknown }, value: unknown): boolean {
  // The choices of a remote source (M45) are the host's: the survey can't say which values exist.
  if (typeof value === "string" && (question.choicesFrom as { source?: unknown } | undefined)?.source !== undefined) return value !== "" && value.length <= 500;
  return typeof value === "string" && (question.choices.some((c) => c.value === value) || (!!question.other && value === OTHER_CHOICE));
}

/** The text of a picked "Other" is required when the question says so. */
function checkOther(question: Question, picked: unknown[], options: ValidateOptions): string | null {
  if (!(question as { other?: { required?: boolean } }).other?.required || !picked.includes(OTHER_CHOICE)) return null;
  const text = options.answers?.[otherKey(question.id)];
  return typeof text === "string" && text.trim() !== "" ? null : message(options.locale, "otherRequired");
}

function checkShape(question: Question, value: AnswerValue, required: boolean, options: ValidateOptions): string | null {
  const L = options.locale;
  switch (question.type) {
    case "computed":
      // Worked out by resolveLogic, never typed in.
      return null;
    case "text":
    case "comment": {
      const mask = question.type === "text" ? question.mask : undefined;
      // A number or currency mask stores a number; everything else is text.
      if (mask && mask.type !== "pattern") {
        if (typeof value !== "number" || !Number.isFinite(value)) return message(L, "number");
        return fitsDecimals(mask, value) ? null : message(L, "maskDecimals", { decimals: mask.decimals ?? (mask.type === "currency" ? 2 : 0) });
      }
      if (typeof value !== "string") return "Expected text.";
      if (question.type === "text" && question.inputType === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
        return "Enter a valid email address.";
      }
      if (question.type === "text" && question.inputType === "date" && !validDate(value)) return message(L, "date");
      if (question.type === "text" && question.inputType === "time" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return message(L, "time");
      if (question.type === "text" && question.inputType === "phone" && !PHONE_PATTERN.test(value)) return message(L, "phone");
      if (question.type === "text" && question.inputType === "url" && !isHttpUrl(value)) return message(L, "url");
      if (question.type === "text" && question.inputType === "number" && toNumber(value) === null) return message(L, "number");
      if (mask?.type === "pattern" && !matchesPattern(mask.pattern, value)) return message(L, "maskPattern", { pattern: mask.pattern });
      return null;
    }
    case "single-choice":
    case "dropdown":
      if (!(typeof value === "string" && isChoice(question, value))) return message(L, "chooseOne");
      return checkOther(question, [value], options);
    case "multiple-choice": {
      if (!(Array.isArray(value) && value.every((v) => isChoice(question, v)) && new Set(value as string[]).size === value.length)) return message(L, "chooseMany");
      const exclusive = question.choices.find((c) => c.exclusive && (value as string[]).includes(c.value));
      if (exclusive && value.length > 1) return message(L, "exclusiveOnly", { choice: textOf(exclusive.label, L) });
      return checkOther(question, value, options);
    }
    case "rating":
      return typeof value === "number" && Number.isInteger(value) && value >= question.min && value <= question.max
        ? null
        : message(L, "rating", { min: question.min, max: question.max });
    case "boolean":
      return typeof value === "boolean" ? null : message(L, "yesNo");
    case "matrix": {
      if (!isRecord(value)) return "Expected one answer per row.";
      const rows = new Set(question.rows.map((r) => r.value));
      const columns = new Set(question.columns.map((c) => c.value));
      for (const [row, cell] of Object.entries(value)) {
        if (!rows.has(row)) return `Unknown row "${row}".`;
        const picked = question.multiple ? cell : [cell];
        if (!Array.isArray(picked) || !picked.every((c) => typeof c === "string" && columns.has(c)) || (question.multiple && new Set(picked as string[]).size !== picked.length)) {
          return message(L, question.multiple ? "matrixMany" : "matrixOne");
        }
      }
      if (required) {
        const missing = question.rows.filter((r) => isEmptyAnswer(own(value, r.value) as AnswerValue | undefined));
        if (missing.length) return message(L, "matrixMissing", { rows: missing.map((r) => textOf(r.label, L)).join(", ") });
      }
      return null;
    }
    case "grid": {
      if (!isRecord(value)) return "Expected one set of answers per row.";
      const rows = new Map(question.rows.map((r) => [r.value, textOf(r.label, L)]));
      const columns = new Map(question.columns.map((c) => [c.value, c]));
      // Rows the respondent added are keyed by generated ids; they are named by their place in the answer.
      const added = question.addRows ? Object.keys(value).filter((k) => !rows.has(k)) : [];
      for (const [i, row] of added.entries()) {
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(row)) return `Unknown row "${row.slice(0, 40)}".`;
        rows.set(row, labelsFor(L).gridRow.replace("{n}", String(i + 1)));
      }
      const used = added.filter((k) => isRecord(own(value, k)) && Object.values(own(value, k) as object).some((c) => !isEmptyAnswer(c as AnswerValue)));
      if (question.maxRows !== undefined && added.length > question.maxRows) return message(L, "gridMaxRows", { n: question.maxRows });
      if (required && question.minRows !== undefined && used.length < question.minRows) return message(L, "gridMinRows", { n: question.minRows });
      for (const [row, cells] of Object.entries(value)) {
        if (!rows.has(row)) return `Unknown row "${row}".`;
        if (!isRecord(cells)) return `Expected answers for row "${rows.get(row)}".`;
        for (const [col, cell] of Object.entries(cells)) {
          const column = columns.get(col);
          if (!column) return `Unknown column "${col}".`;
          if (isEmptyAnswer(cell as AnswerValue)) continue;
          const ok =
            column.cellType === "number"
              ? typeof cell === "number" && Number.isFinite(cell)
              : column.cellType === "boolean"
                ? typeof cell === "boolean"
                : column.cellType === "dropdown"
                  ? typeof cell === "string" && (column.choices ?? []).some((c) => c.value === cell)
                  : typeof cell === "string";
          if (!ok) return message(L, cellTypeHint[column.cellType], { row: rows.get(row)!, column: textOf(column.label, L) });
          const err = column.validators?.length
            ? runValidators(gridCellQuestion(question, column), cell as AnswerValue, column.validators, {
                custom: options.validators,
                answers: options.answers ?? {},
              })
            : null;
          if (err) return `${rows.get(row)}, ${textOf(column.label, L)}: ${err}`;
        }
        const filled = Object.values(cells).some((c) => !isEmptyAnswer(c as AnswerValue));
        for (const column of question.columns) {
          if (filled && column.required && isEmptyAnswer(own(cells, column.value) as AnswerValue | undefined)) {
            return message(L, "cellRequired", { row: rows.get(row)!, column: textOf(column.label, L) });
          }
        }
      }
      if (required && !Object.values(value).some((cells) => isRecord(cells) && Object.values(cells).some((c) => !isEmptyAnswer(c as AnswerValue)))) {
        return message(L, "required");
      }
      return null;
    }
    case "ranking": {
      const expected = question.choices.map((c) => c.value);
      const ok =
        Array.isArray(value) &&
        value.length === expected.length &&
        value.every((v) => typeof v === "string" && expected.includes(v)) &&
        new Set(value as string[]).size === value.length;
      return ok ? null : message(L, "rank");
    }
    case "multi-text": {
      if (!isRecord(value)) return "Expected one answer per field.";
      const items = new Map(question.items.map((i) => [i.value, i]));
      for (const [key, v] of Object.entries(value)) {
        const item = items.get(key);
        if (!item) return `Unknown field "${key}".`;
        if (typeof v !== "string") return `${item.label}: expected text.`;
        if (v === "") continue;
        if (item.inputType === "number" && toNumber(v) === null) return message(L, "fieldNumber", { label: textOf(item.label, L) });
        if (item.inputType === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return message(L, "fieldEmail", { label: textOf(item.label, L) });
        const prefixed = (key: "url" | "date" | "phone") => `${textOf(item.label, L)}: ${message(L, key)}`;
        if (item.inputType === "url" && !isHttpUrl(v)) return prefixed("url");
        if (item.inputType === "date" && !validDate(v)) return prefixed("date");
        if (item.inputType === "tel" && !TEL_PATTERN.test(v)) return prefixed("phone");
      }
      for (const item of question.items) {
        if (item.required && isEmptyAnswer(own(value, item.value) as AnswerValue | undefined)) return message(L, "fieldRequired", { label: textOf(item.label, L) });
      }
      return null;
    }
    case "slider": {
      const { min, max, step } = question;
      const onStep = typeof value === "number" && Math.abs((value - min) / step - Math.round((value - min) / step)) < 1e-9;
      return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max && onStep
        ? null
        : message(L, step !== 1 ? "sliderStep" : "slider", { min, max, step });
    }
    case "tags": {
      if (!Array.isArray(value) || !value.every((v) => typeof v === "string" && v.trim() !== "")) return "Expected a list of entries.";
      const known = new Set(question.choices.map((c) => c.value));
      for (const v of value as string[]) {
        if (!known.has(v) && !question.allowCustom) return message(L, "tagsList");
        if (!known.has(v) && v.length > 200) return "Entries are limited to 200 characters.";
      }
      if (new Set(value as string[]).size !== value.length) return message(L, "tagsOnce");
      if (question.maxTags !== undefined && value.length > question.maxTags) return message(L, "tagsMax", { max: question.maxTags });
      return null;
    }
    case "image-choice": {
      const known = (v: unknown) => typeof v === "string" && question.choices.some((c) => c.value === v);
      if (question.multiple) return Array.isArray(value) && value.every(known) && new Set(value as string[]).size === value.length ? null : message(L, "pictureMany");
      return known(value) ? null : message(L, "pictureOne");
    }
    case "constant-sum": {
      if (!isRecord(value)) return "Expected one share per option.";
      const known = new Map(question.choices.map((c) => [c.value, c]));
      let sum = 0;
      for (const [key, share] of Object.entries(value)) {
        const choice = known.get(key);
        if (!choice) return `Unknown option "${key.slice(0, 40)}".`;
        const n = typeof share === "string" ? toNumber(share) : null;
        if (n === null || n < 0) return message(L, "sumShare", { label: textOf(choice.label, L) });
        sum += n;
      }
      sum = Math.round(sum * 1e6) / 1e6;
      return Math.abs(sum - question.total) < 1e-6 ? null : message(L, "sumTotal", { total: question.total, sum });
    }
    case "hotspot": {
      const known = (v: unknown) => typeof v === "string" && question.regions.some((r) => r.value === v);
      if (question.multiple) return Array.isArray(value) && value.every(known) && new Set(value as string[]).size === value.length ? null : message(L, "hotspotMany");
      return known(value) ? null : message(L, "hotspotOne");
    }
    case "card-sort": {
      if (!isRecord(value)) return message(L, "cardSort");
      const cards = new Set(question.cards.map((c) => c.value));
      const groups = new Set(question.groups.map((g) => g.value));
      for (const [card, group] of Object.entries(value)) {
        if (!cards.has(card) || typeof group !== "string" || !groups.has(group)) return message(L, "cardSort");
      }
      if (required) {
        const missing = question.cards.filter((c) => !Object.hasOwn(value, c.value));
        if (missing.length) return message(L, "cardsMissing", { cards: missing.map((c) => textOf(c.label, L)).join(", ") });
      }
      return null;
    }
    case "maxdiff": {
      if (!isRecord(value)) return message(L, "maxdiffSets");
      const known = new Set(question.choices.map((c) => c.value));
      for (const [set, picks] of Object.entries(value)) {
        const n = Number(set);
        if (!Number.isInteger(n) || n < 1 || n > question.sets || String(n) !== set) return message(L, "maxdiffSets");
        // [best, worst, ...the others that were shown]: all different, all this question's choices.
        const ok =
          Array.isArray(picks) &&
          picks.length === question.perSet &&
          picks.every((p) => typeof p === "string" && known.has(p)) &&
          new Set(picks as string[]).size === picks.length;
        if (!ok) return message(L, "maxdiffSets");
      }
      if (required && Object.keys(value).length < question.sets) return message(L, "maxdiffMissing");
      return null;
    }
    default: {
      // A registered custom type (`x-…`).
      const def = questionType(question.type);
      if (!def) return `This answer can't be checked (unknown question type "${question.type}").`;
      return def.validate?.(question, value) ?? null;
    }
    case "signature":
      return checkShape(signatureFileRules(question), value, required, options);
    case "recording":
      return checkShape(recordingFileRules(question), value, required, options);
    case "location":
      return validateLocation(question, value);
    case "barcode":
      return validateBarcode(question, value);
    case "file": {
      if (!Array.isArray(value) || !value.every(isFileAnswer)) return "Expected uploaded files.";
      if (value.length > question.maxFiles) {
        return question.maxFiles === 1 ? message(L, "fileOne") : message(L, "fileMax", { max: question.maxFiles });
      }
      for (const file of value) {
        const inline = dataUrlInfo(file.url);
        // An inline file's real type must be the type it claims, or the accept list is checked against a lie.
        if (inline && inline.type !== file.type.toLowerCase()) return message(L, "fileType", { name: file.name });
        const err = validateFile(question, inline === null ? file : { ...file, size: Math.max(file.size, inline.bytes) }, L);
        if (err) return err;
      }
      return null;
    }
  }
}

/** An error when a raw answer picks something the question's choice conditions don't allow right now. */
function unavailablePick(q: Question, raw: AnswerValue | undefined, states: QuestionChoiceStates | undefined, locale: string | undefined): string | null {
  if (!states) return null;
  const pick = [...pickedIn(raw, q, states, "hidden"), ...pickedIn(raw, q, states, "disabled")][0];
  if (pick === undefined) return null;
  const all = q.type === "matrix" ? [...q.rows, ...q.columns] : "choices" in q && Array.isArray(q.choices) ? q.choices : [];
  const label = all.find((c) => c.value === pick)?.label;
  return message(locale, "choiceUnavailable", { choice: label === undefined ? pick : textOf(label, locale) });
}

/** The answer keys a question owns besides its id. */
const ownKeys = (q: Question): string[] => ("other" in q && q.other ? [otherKey(q.id)] : []);

export interface AnswerIssue {
  /**
   * Where the problem is, as an error key: a question id, a repeating panel id
   * (for the number of items), or `panelId.index.questionId` for a question
   * inside an item of a repeating panel.
   */
  questionId: string;
  message: string;
  /** The same location as a path into the answers, e.g. `["children", 0, "age"]`. */
  path: (string | number)[];
}

/**
 * Where an item of a repeating panel is: the panels and item numbers leading to it, outermost first. A repeating
 * panel inside another one is reached through the item of the panel around it.
 */
export type ItemPath = { panel: string; index: number }[];

/** The error key of a question inside the item at the end of `path`, e.g. `kids.0.toys.1.name`. */
export function itemKeyOf(path: ItemPath, questionId: string): string {
  return [...path.map((s) => `${s.panel}.${s.index}`), questionId].join(".");
}

/** The error key of a question inside an item of a repeating panel. */
export function itemKey(panelId: string, index: number, questionId: string): string {
  return `${panelId}.${index}.${questionId}`;
}


/**
 * Validate a repeating panel's answer: the number of items, and every visible
 * question in every item (with that item's conditional logic), and the panels
 * repeated inside the items.
 */
export function validateRepeat(
  panel: Panel,
  value: AnswerValue | undefined,
  logic: SurveyLogic,
  options: Pick<ValidateOptions, "validators" | "expression" | "locale"> & { strict?: boolean; partial?: boolean } = {},
): AnswerIssue[] {
  return repeatIssues(panel, value, logic.items[panel.id] ?? [], logic, options, panel.id, [panel.id], undefined);
}

/**
 * One repeating panel at any depth. `key` is its error key (`kids`, or `kids.0.toys` inside the first item of
 * `kids`), `path` the same location in the answers, and `parent` the answers of the item around it, if any.
 */
function repeatIssues(
  panel: Panel,
  value: AnswerValue | undefined,
  itemLogic: ItemLogic[],
  logic: SurveyLogic,
  options: Pick<ValidateOptions, "validators" | "expression" | "locale"> & { strict?: boolean; partial?: boolean },
  key: string,
  path: (string | number)[],
  parent: Answers | undefined,
): AnswerIssue[] {
  const issues: AnswerIssue[] = [];
  const add = (questionId: string, message: string, at: (string | number)[]) => issues.push({ questionId, message, path: at });
  if (value !== undefined && value !== null && (!Array.isArray(value) || repeatItems(value).length !== value.length)) {
    add(key, "Expected a list of items.", path);
    return issues;
  }
  const raw = repeatItems(value);
  const { min = 0, max } = panel.repeat ?? {};
  const L = options.locale;
  const unit = (n: number) => message(L, n === 1 ? "unitItem" : "unitItems");
  if (raw.length < min && !options.partial) add(key, message(L, "repeatMin", { n: min, unit: unit(min) }), path);
  if (max !== undefined && raw.length > max) add(key, message(L, "repeatMax", { n: max, unit: unit(max) }), path);
  const target = repeatTarget(panel, logic.answers, { ...options.expression, ...(parent ? { item: parent } : {}) });
  if (target !== null && raw.length !== target && !options.partial) add(key, message(L, "repeatExact", { n: target, unit: unit(target) }), path);

  const choices = repeatChoices(panel, logic.answers);
  if (choices && !options.partial && (raw.length !== choices.length || raw.some((it, i) => it[ITEM_CHOICE] !== choices[i]))) {
    add(key, message(L, "repeatExact", { n: choices.length, unit: unit(choices.length) }), path);
  }

  const { questions, repeats: inner } = validationTargets(panel.elements);
  const known = new Set([...questions.flatMap((q) => [q.id, ...ownKeys(q)]), ...inner.map((p) => p.id), ...(panel.repeat?.from ? [ITEM_CHOICE] : [])]);
  raw.forEach((item, i) => {
    if (options.strict) {
      for (const k of Object.keys(item)) if (!known.has(k)) add(itemKey(key, i, k), "Unknown question", [...path, i, k]);
    }
    const il = itemLogic[i];
    if (!il) return;
    for (const q of questions) {
      if (!il.visibleQuestions.has(q.id)) continue;
      // Read-only and disabled answers must be left as they started, as at the top level.
      const given = own(raw[i], q.id) as AnswerValue | undefined;
      if (q.type !== "computed" && il.disabledQuestions.has(q.id) && !isEmptyValue(given)) {
        const itemExpression = { ...options.expression, item: il.answers, ...(parent ? { parent } : {}) };
        if (!sameAnswer(given, defaultAnswer(q, { ...logic.answers, ...parent, ...il.answers }, itemExpression))) {
          add(itemKey(key, i, q.id), message(L, "readOnly"), [...path, i, q.id]);
          continue;
        }
      }
      const error = validateAnswer(q, own(il.answers, q.id), {
        required: !options.partial && il.requiredQuestions.has(q.id),
        validators: options.validators,
        answers: { ...logic.answers, ...parent, ...il.answers },
        expression: { ...options.expression, item: il.answers, ...(parent ? { parent } : {}) },
        locale: L,
      });
      const refused = unavailablePick(q, own(raw[i], q.id) as AnswerValue | undefined, il.choiceStates[q.id], L);
      if (error || refused) add(itemKey(key, i, q.id), (refused ?? error)!, [...path, i, q.id]);
    }
    for (const p of inner) {
      if (!il.visiblePanels.has(p.id)) continue;
      issues.push(...repeatIssues(p, own(item, p.id) as AnswerValue | undefined, il.items[p.id] ?? [], logic, options, itemKey(key, i, p.id), [...path, i, p.id], il.answers));
    }
  });
  return issues;
}

/** The questions and repeating panels to validate for some elements: questions inside repeats belong to their panel. */
export function validationTargets(elements: readonly Element[]): { questions: Question[]; repeats: Panel[] } {
  const questions: Question[] = [];
  const repeats: Panel[] = [];
  walkElements({ pages: [{ elements }] }, (el) => {
    if (isQuestion(el)) questions.push(el);
    else if (el.type === "panel" && el.repeat) {
      repeats.push(el);
      return "skip";
    }
  });
  return { questions, repeats };
}

/**
 * Validate a full set of answers against a survey, applying its conditional
 * logic: hidden questions are skipped, `requiredIf` is honoured, repeating
 * panels are checked item by item, and answers to unknown questions are
 * reported. Used by the server; handy for your own backend too.
 */
export function validateAnswers(
  survey: Survey,
  answers: Answers,
  options: Pick<ValidateOptions, "validators" | "locale"> &
    LogicOptions & {
      /** Saved progress, not a submission: answers are checked, but nothing is required yet. */
      partial?: boolean;
    } = {},
): { issues: AnswerIssue[]; answers: Answers } {
  survey = resolveChoiceLists(survey);
  const hidden = options.hidden && Object.keys(options.hidden).length ? { hidden: options.hidden } : {};
  const logic = resolveLogic(survey, answers, { functions: options.functions, now: options.now, ...hidden });
  const expression: EvaluateOptions = { functions: options.functions, now: options.now, variables: surveyVariables(survey), ...hidden };
  const { questions, repeats } = validationTargets(survey.pages.flatMap((p) => p.elements));
  const known = new Set([...questions.flatMap((q) => [q.id, ...ownKeys(q)]), ...repeats.map((p) => p.id)]);
  const issues: AnswerIssue[] = Object.keys(answers)
    .filter((k) => !known.has(k))
    .map((questionId) => ({ questionId, message: "Unknown question", path: [questionId] }));
  for (const q of questions) {
    if (!logic.visibleQuestions.has(q.id)) continue;
    // Read-only and disabled answers must be left as they started.
    if (q.type !== "computed" && logic.disabledQuestions.has(q.id) && !isEmptyValue(own(answers, q.id))) {
      if (!sameAnswer(own(answers, q.id), defaultAnswer(q, logic.answers, expression))) {
        issues.push({ questionId: q.id, message: message(options.locale, "readOnly"), path: [q.id] });
        continue;
      }
    }
    const error = validateAnswer(q, own(logic.answers, q.id), {
      required: !options.partial && logic.requiredQuestions.has(q.id),
      validators: options.validators,
      answers: logic.answers,
      expression,
      locale: options.locale,
    });
    const refused = unavailablePick(q, own(answers, q.id), logic.choiceStates[q.id], options.locale);
    if (refused ?? error) issues.push({ questionId: q.id, message: (refused ?? error)!, path: [q.id] });
  }
  for (const panel of repeats) {
    if (!logic.visiblePanels.has(panel.id)) continue;
    issues.push(...validateRepeat(panel, own(answers, panel.id), logic, {
        validators: options.validators,
        expression,
        locale: options.locale,
        strict: true,
        partial: options.partial,
      }));
  }
  return { issues, answers: logic.answers };
}
