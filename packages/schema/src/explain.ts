/**
 * Plain messages for the places where a survey fails to match one of several shapes (an element, a condition,
 * a piece of display text). Zod reports those as one "Invalid input" at the element; the functions here read the
 * issues of each branch Zod tried and say which branch was meant and what is wrong with it. They are the `error`
 * option of the schema's unions, so every consumer (CLI, server, editor, MCP) gets the same text.
 */
import type * as z from "zod";

type Issue = z.core.$ZodIssue;

/**
 * For a union that matched no branch, the issues of the branch that was meant (the `explain` functions below pick it),
 * keyed by the `errors` array of the union's issue, which Zod keeps by reference. `surveyIssues` goes into those.
 */
const intended = new WeakMap<object, readonly Issue[]>();
function meant(errors: readonly (readonly Issue[])[], issues: readonly Issue[]): readonly Issue[] {
  if (issues.length) intended.set(errors, issues);
  return issues;
}

/** An issue with its full path. */
export interface SurveyIssue {
  path: (string | number)[];
  message: string;
}

/**
 * The issues of a failed `SurveySchema` parse, each at the field that is wrong (`pages.0.elements.0.visibleIf.op`).
 * Zod keeps one `invalid_union` issue for an element, a question or a condition, at the element; this goes into the
 * branch that was meant. Where no branch was meant (an unknown `type`, text for a condition) the explained issue
 * stays at the element. `error.issues` is not changed.
 */
export function surveyIssues(error: { issues: readonly Issue[] }): SurveyIssue[] {
  const out: SurveyIssue[] = [];
  const walk = (issues: readonly Issue[], prefix: (string | number)[]) => {
    for (const issue of issues) {
      const path = [...prefix, ...issue.path.map((p) => (typeof p === "symbol" ? String(p) : p))];
      const branch = issue.code === "invalid_union" ? intended.get(issue.errors) : undefined;
      if (branch) walk(branch, path);
      else out.push({ path, message: issue.message });
    }
  };
  walk(error.issues, []);
  return out;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** What an input is, for a message: `a string`, `an array`, `null`, `an object`. */
export function kindOf(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "an array";
  if (v === undefined) return "nothing";
  return `${isObject(v) ? "an object" : `a ${typeof v}`}`;
}

/** `path: message` for the first few issues, joined with `; `. */
export function describeIssues(issues: readonly Issue[], max = 3): string {
  if (!issues.length) return "Invalid input";
  const line = (i: Issue) => (i.path.length ? `${i.path.map(String).join(".")}: ${i.message}` : i.message);
  const more = issues.length > max ? ` (and ${issues.length - max} more)` : "";
  return issues.slice(0, max).map(line).join("; ") + more;
}

/** Names people (and models) use for the types Kvesto calls something else. */
const TYPE_ALIASES: Record<string, string> = {
  radio: "single-choice",
  radiobutton: "single-choice",
  radiogroup: "single-choice",
  "single-select": "single-choice",
  singlechoice: "single-choice",
  "multiple-select": "multiple-choice",
  "multi-select": "multiple-choice",
  multiselect: "multiple-choice",
  multiplechoice: "multiple-choice",
  checkbox: "multiple-choice",
  checkboxes: "multiple-choice",
  select: "dropdown",
  combobox: "dropdown",
  textarea: "comment",
  "long-text": "comment",
  longtext: "comment",
  paragraph: "comment",
  "short-text": "text",
  string: "text",
  input: "text",
  yesno: "boolean",
  "yes-no": "boolean",
  toggle: "boolean",
  switch: "boolean",
  nps: "rating",
  scale: "rating",
  stars: "rating",
  likert: "rating",
  order: "ranking",
  ordering: "ranking",
  upload: "file",
  heading: "content",
};

/** Types that are really a `text` question with an `inputType`. */
const TEXT_INPUT_TYPES = new Set(["email", "number", "date", "time", "url", "tel", "phone"]);

function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length]!;
}

/** The entry of `known` nearest to `word` (ignoring case), if it is near enough to be a typo. */
export function closest(word: string, known: readonly string[]): string | undefined {
  const lower = word.toLowerCase();
  const best = known.map((k) => [k, editDistance(lower, k.toLowerCase())] as const).sort((a, b) => a[1] - b[1])[0];
  return best && best[1] <= Math.max(2, Math.floor(best[0].length / 3)) ? best[0] : undefined;
}

/** The message for an element whose `type` is not one Kvesto has. */
export function unknownTypeMessage(type: string, known: readonly string[]): string {
  const lower = type.toLowerCase();
  if (TEXT_INPUT_TYPES.has(lower)) return `unknown type "${type}": use "text" with "inputType": "${lower === "phone" ? "phone" : lower}"`;
  const alias = TYPE_ALIASES[lower] ?? TYPE_ALIASES[lower.replace(/[\s_]+/g, "-")];
  if (alias) return `unknown type "${type}": did you mean "${alias}"?`;
  const near = closest(lower, known);
  if (near) return `unknown type "${type}": did you mean "${near}"?`;
  return `unknown type "${type}". Use one of: ${[...known, "panel", "content", "image"].join(", ")}, or "x-name" for a custom type`;
}

const label = (type: string, input: Record<string, unknown>) => (typeof input.id === "string" && input.id ? `${type} "${input.id}": ` : `${type}: `);

/**
 * The message for a question that matched no question schema. `errors` holds the issues of each branch in the
 * order of `QuestionSchema`: the built-in types first, then the custom ones.
 */
export function explainQuestion(input: unknown, errors: readonly (readonly Issue[])[], builtin: readonly string[]): string {
  if (!isObject(input)) return `a question must be an object, not ${kindOf(input)}`;
  const type = input.type;
  if (type === undefined) return `"type" is missing. Use one of: ${builtin.join(", ")}, or "x-name" for a custom type`;
  if (typeof type !== "string") return `"type" must be a string, not ${kindOf(type)}`;
  if (builtin.includes(type)) return label(type, input) + describeIssues(meant(errors, errors[0] ?? []));
  if (type.startsWith("x-")) {
    const own = (errors[1] ?? []).filter((i) => i.path[0] !== "type");
    if (own.length) return label(type, input) + describeIssues(meant(errors, own));
    return `custom question types are written "x-" and then lower-case letters, digits and dashes, such as "x-signature" (got "${type}")`;
  }
  return unknownTypeMessage(type, builtin);
}

/**
 * The message for an element that matched no element schema. `errors` follows the order of `ElementSchema`:
 * question, panel, content block, image. A question's own message is already worked out by `explainQuestion`.
 */
export function explainElement(input: unknown, errors: readonly (readonly Issue[])[]): string {
  if (!isObject(input)) return `an element must be an object, not ${kindOf(input)}`;
  const branch = input.type === "panel" ? 1 : input.type === "content" ? 2 : input.type === "image" ? 3 : 0;
  const issues = errors[branch] ?? [];
  if (branch === 0) return meant(errors, issues)[0]?.message ?? "not a question, panel, content block or image";
  return label(String(input.type), input) + describeIssues(meant(errors, issues));
}

const CONDITION_SHAPES = `{ "question", "op", "value" }, { "expr": "…" }, { "all": [...] }, { "any": [...] } or { "not": {...} }`;

/** The message for a condition that matched no condition shape: comparison, expression, all, any, not (in that order). */
export function explainCondition(input: unknown, errors: readonly (readonly Issue[])[]): string {
  if (!isObject(input)) {
    const hint = typeof input === "string" ? ` To write an expression, use { "expr": ${JSON.stringify(input)} }.` : "";
    return `a condition is an object: ${CONDITION_SHAPES}, not ${kindOf(input)}.${hint}`;
  }
  const branch = "expr" in input ? 1 : "all" in input ? 2 : "any" in input ? 3 : "not" in input ? 4 : 0;
  return describeIssues(meant(errors, errors[branch] ?? []));
}

/** Text that is a string or a string per locale. */
export function explainText(input: unknown): string {
  const shape = `text, or an object with the text per language such as { "en": "Name" }`;
  return input === undefined ? `Required: ${shape}` : `Expected ${shape}, not ${kindOf(input)}`;
}

/** The `choices` of a question. For a list, the choices' own issues are reported at the choice (`choices.0`). */
export function explainChoices(input: unknown, errors: readonly (readonly Issue[])[] = []): string {
  if (Array.isArray(input)) return describeIssues(meant(errors, errors[0] ?? []));
  const shape = `a list of { "value", "label" } objects, or { "list": "name" } for a shared choice list`;
  return input === undefined ? `Required: ${shape}` : `Expected ${shape}, not ${kindOf(input)}`;
}

/** A choice (or matrix row, column, card) that is not an object. A text is shown as the choice it should have been. */
export function explainChoice(input: unknown): string {
  const found =
    typeof input === "string"
      ? `the text ${JSON.stringify(input)}`
      : kindOf(input);
  const value = typeof input === "string" ? input.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "") || "a" : "a";
  const label = typeof input === "string" ? input : "A";
  return `a choice is an object: { "value": ${JSON.stringify(value)}, "label": ${JSON.stringify(label)} }, not ${found}`;
}
