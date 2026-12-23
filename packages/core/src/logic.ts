import {
  compileExpression,
  evaluateExpressionCondition,
  evaluateNode,
  isEmptyValue,
  surveyVariables,
  toAnswerValue,
  toNumber,
  type ExpressionFunctions,
} from "./expression.js";
import { scoreSurvey } from "./scoring.js";
import { ANSWER_LIMITS, ITEM_CHOICE, OTHER_CHOICE, otherKey, own, pageQuestions, setOwn, type Choice, type AnswerValue, type Element, type Panel, type RepeatItem, type Answers, type Comparison, type Condition, type ConditionValue, type Page, type Question, type Survey } from "@kvesto/schema";

export function isEmptyAnswer(value: AnswerValue | undefined): boolean {
  if (value === undefined || value === null || value === "") return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") return Object.keys(value).length === 0;
  return false;
}

type Scalar = string | number | boolean;

/** The answer as a list of scalars, for set-like comparisons. */
function scalars(value: unknown): Scalar[] {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) {
    return value.map((v) => (typeof v === "object" && v !== null && "name" in v ? String(v.name) : v)) as Scalar[];
  }
  if (typeof value === "object") return [];
  return [value as Scalar];
}

/** The same values in any order, each as many times: `a, a` is not `a, b`. */
function sameSet(a: Scalar[], b: Scalar[]): boolean {
  if (a.length !== b.length) return false;
  const left = [...b];
  return a.every((x) => {
    const at = left.indexOf(x);
    if (at >= 0) left.splice(at, 1);
    return at >= 0;
  });
}

/** A number input's answer is text: read it as a number when the expected value is one. */
function asNumberLike(value: unknown, expected: unknown): unknown {
  if (typeof expected === "number" && typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return value;
}

function compareOrdered(a: unknown, b: unknown): number | null {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "string" && typeof b === "string") {
    // Two numeric texts ("10" and a threshold written as "9") compare as numbers, as in an expression.
    const na = toNumber(a);
    const nb = toNumber(b);
    if (na !== null && nb !== null) return na - nb;
    // ISO dates and other strings compare lexicographically.
    return a < b ? -1 : a > b ? 1 : 0;
  }
  return null;
}

function evaluateComparison(c: Comparison, answers: Answers): boolean {
  let value: unknown = Object.hasOwn(answers, c.question) ? answers[c.question] : undefined;
  if (c.row !== undefined) {
    value = value && typeof value === "object" && !Array.isArray(value) && Object.hasOwn(value, c.row) ? (value as Record<string, unknown>)[c.row] : undefined;
  }
  const empty = isEmptyAnswer(value as AnswerValue | undefined);
  const expected = c.value;
  const list: ConditionValue[] = Array.isArray(expected) ? expected : expected === undefined ? [] : [expected];

  switch (c.op) {
    case "empty":
      return empty;
    case "notEmpty":
      return !empty;
    case "eq":
      if (empty) return false;
      if (Array.isArray(value)) return sameSet(scalars(value), list);
      return !Array.isArray(expected) && asNumberLike(value, expected) === expected;
    case "neq":
      return !evaluateComparison({ ...c, op: "eq" }, answers);
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      if (empty || Array.isArray(expected)) return false;
      const d = compareOrdered(asNumberLike(value, expected), expected);
      if (d === null) return false;
      return c.op === "gt" ? d > 0 : c.op === "gte" ? d >= 0 : c.op === "lt" ? d < 0 : d <= 0;
    }
    case "contains":
      if (empty) return false;
      if (typeof value === "string") return list.every((x) => value.includes(String(x)));
      return list.every((x) => scalars(value).includes(x));
    case "notContains":
      return !evaluateComparison({ ...c, op: "contains" }, answers);
    case "in":
      return !empty && scalars(value).some((x) => list.includes(x) || (typeof x === "string" && list.some((e) => typeof e === "number" && asNumberLike(x, e) === e)));
    case "notIn":
      return !evaluateComparison({ ...c, op: "in" }, answers);
  }
}

/** What conditions and expressions may use besides the answers. */
export interface LogicOptions {
  /** Functions callable from expressions, by name. */
  functions?: ExpressionFunctions;
  /** The clock for `today()` and `age()`. */
  now?: () => Date;
  /** Survey variables (name → expression). `resolveLogic` fills this in from the survey. */
  variables?: Record<string, string>;
  /** Hidden field values, by name. */
  hidden?: Record<string, string>;
  /** Answers of the item around the current one (a repeating panel inside another), for `scope: "parent"`. */
  parent?: Answers;
  /** Scores so far, for `score()` in expressions. `resolveLogic` fills this in. */
  scores?: () => { score: number; max: number; questions: { questionId: string; score: number }[] };
}

/**
 * Evaluate a condition against answers. Pure data in, boolean out: conditions
 * are never compiled or run as code. `item` holds the answers of the current
 * item of a repeating panel.
 */
export function evaluateCondition(condition: Condition, answers: Answers, item?: Answers, options: LogicOptions = {}): boolean {
  if ("all" in condition) return condition.all.every((c) => evaluateCondition(c, answers, item, options));
  if ("any" in condition) return condition.any.some((c) => evaluateCondition(c, answers, item, options));
  if ("not" in condition) return !evaluateCondition(condition.not, answers, item, options);
  if ("expr" in condition) return evaluateExpressionCondition(condition.expr, answers, { ...options, ...(item ? { item } : {}) });
  // `scope: "item"` compares an answer in the current item of a repeating panel.
  if (condition.scope === "item") return evaluateComparison(condition, item ?? {});
  if (condition.scope === "parent") return evaluateComparison(condition, options.parent ?? {});
  // A hidden field compares like an answer.
  const hidden = options.hidden;
  if (hidden && Object.hasOwn(hidden, condition.question) && !Object.hasOwn(answers, condition.question)) {
    return evaluateComparison(condition, { [condition.question]: hidden[condition.question]! });
  }
  return evaluateComparison(condition, answers);
}

/** Which choices (or matrix rows or columns) of a question can't be picked right now. */
export interface ChoiceState {
  /** Hidden: not offered, and dropped from the answer. */
  hidden: Set<string>;
  /** Shown but not selectable. */
  disabled: Set<string>;
}

/** The choice states of one question: its choices, or the rows and columns of a matrix. */
export interface QuestionChoiceStates {
  choices?: ChoiceState;
  rows?: ChoiceState;
  columns?: ChoiceState;
}

/** Evaluate the `visibleIf` and `enableIf` of some choices. Undefined when none has a condition. */
function stateOf(list: unknown, holds: (c: Condition) => boolean): ChoiceState | undefined {
  if (!Array.isArray(list)) return undefined;
  let state: ChoiceState | undefined;
  for (const c of list as Choice[]) {
    if (!c.visibleIf && !c.enableIf) continue;
    state ??= { hidden: new Set(), disabled: new Set() };
    if (c.visibleIf && !holds(c.visibleIf)) state.hidden.add(c.value);
    else if (c.enableIf && !holds(c.enableIf)) state.disabled.add(c.value);
  }
  return state;
}

function choiceStatesOf(q: Question, holds: (c: Condition) => boolean): QuestionChoiceStates | undefined {
  const out: QuestionChoiceStates = {};
  if (q.type === "matrix") {
    const rows = stateOf(q.rows, holds);
    const columns = stateOf(q.columns, holds);
    if (rows) out.rows = rows;
    if (columns) out.columns = columns;
  } else if (q.type === "single-choice" || q.type === "multiple-choice" || q.type === "dropdown" || q.type === "image-choice" || q.type === "tags") {
    const choices = stateOf(q.choices, holds);
    if (choices) out.choices = choices;
  }
  return out.choices || out.rows || out.columns ? out : undefined;
}

/** The picks of a choice answer that are in `values`, whatever the answer's shape. */
export function pickedIn(value: AnswerValue | undefined, q: Question, states: QuestionChoiceStates, which: "hidden" | "disabled"): string[] {
  const out: string[] = [];
  const isSet = (v: unknown, s: ChoiceState | undefined): v is string => typeof v === "string" && !!s?.[which].has(v);
  if (q.type === "matrix") {
    if (!value || typeof value !== "object" || Array.isArray(value)) return out;
    for (const [row, cell] of Object.entries(value as Record<string, unknown>)) {
      if (isSet(row, states.rows)) out.push(row);
      for (const c of Array.isArray(cell) ? cell : [cell]) if (isSet(c, states.columns)) out.push(c);
    }
    return out;
  }
  for (const v of Array.isArray(value) ? value : [value]) if (isSet(v, states.choices)) out.push(v);
  return out;
}

/** The answer without the picks of hidden choices, rows and columns; undefined when nothing is left. */
function withoutHidden(value: AnswerValue, q: Question, states: QuestionChoiceStates): AnswerValue | undefined {
  if (q.type === "matrix") {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
    const out: Record<string, string | string[]> = {};
    for (const [row, cell] of Object.entries(value as Record<string, string | string[]>)) {
      if (states.rows?.hidden.has(row)) continue;
      const hidden = states.columns?.hidden;
      if (!hidden) setOwn(out, row, cell);
      else if (Array.isArray(cell)) {
        const kept = cell.filter((c) => !hidden.has(c));
        if (kept.length) setOwn(out, row, kept);
      } else if (!hidden.has(cell)) setOwn(out, row, cell);
    }
    return Object.keys(out).length ? out : undefined;
  }
  const hidden = states.choices?.hidden;
  if (!hidden) return value;
  if (Array.isArray(value)) {
    const kept = (value as string[]).filter((v) => !hidden.has(v));
    return kept.length ? kept : undefined;
  }
  return typeof value === "string" && hidden.has(value) ? undefined : value;
}

export interface SurveyLogic {
  /** Ids of the pages that are currently shown, in order. */
  visiblePages: Set<string>;
  /** Ids of the questions that are currently shown (a hidden page or panel hides all its questions). */
  visibleQuestions: Set<string>;
  /** Ids of the panels that are currently shown. */
  visiblePanels: Set<string>;
  /** Ids of the content blocks and images that are currently shown. */
  visibleBlocks: Set<string>;
  /** Ids of the questions that are currently required (`required`, or `requiredIf` holds). */
  requiredQuestions: Set<string>;
  /** Ids of the visible questions that can't be edited: `readOnly`, `enableIf` false, or computed. */
  disabledQuestions: Set<string>;
  /** Per visible question with conditions on its choices (or matrix rows and columns): what can't be picked now. */
  choiceStates: Record<string, QuestionChoiceStates>;
  /** Answers with hidden questions removed and computed questions filled in: what gets submitted. */
  answers: Answers;
  /** The survey's variables, worked out from the submitted answers. */
  variables: Record<string, unknown>;
  /** Per visible repeating panel: the logic of each of its items, in order. */
  items: Record<string, ItemLogic[]>;
}

/** Visibility inside one item of a repeating panel. */
export interface ItemLogic {
  visibleQuestions: Set<string>;
  visiblePanels: Set<string>;
  visibleBlocks: Set<string>;
  requiredQuestions: Set<string>;
  disabledQuestions: Set<string>;
  choiceStates: Record<string, QuestionChoiceStates>;
  /** Per visible repeating panel inside this item: the logic of each of its items. */
  items: Record<string, ItemLogic[]>;
  /** The item's answers with hidden questions removed (a `RepeatItem`; typed wider so the survey level fits too). */
  answers: Answers;
}

/**
 * How many items a repeating panel with `repeat.count` must have, worked out from the answers, kept between its
 * `min` and `max`. Null when the panel has no `count`. An empty or non-numeric count means `min`.
 */
export function repeatTarget(panel: Panel, answers: Answers, options: LogicOptions = {}): number | null {
  const expr = panel.repeat?.count;
  if (!expr) return null;
  const { min = 0, max = ANSWER_LIMITS.repeatItems } = panel.repeat ?? {};
  let n = Number.NaN;
  try {
    const v = toAnswerValue(evaluateNode(compileExpression(expr), answers, options));
    n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : Number.NaN;
  } catch {
    // An expression that can't be worked out counts as empty.
  }
  return Math.max(min, Math.min(max, Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0));
}

/**
 * The choices a panel with `repeat.from` has an item for: what is picked in that question, in the order picked, at
 * most `max` of them. Null when the panel has no `from`.
 */
export function repeatChoices(panel: Panel, answers: Answers): string[] | null {
  const from = panel.repeat?.from;
  if (!from) return null;
  const v = own(answers, from);
  const picked = (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === "string" && x !== "");
  return [...new Set(picked)].slice(0, panel.repeat?.max ?? ANSWER_LIMITS.repeatItems);
}

/** The items of a repeating panel's answer (anything else counts as no items). */
export function repeatItems(value: AnswerValue | undefined): RepeatItem[] {
  return Array.isArray(value) ? value.filter((v): v is RepeatItem => typeof v === "object" && v !== null && !Array.isArray(v)) : [];
}

/**
 * Work out which pages and questions are visible and required.
 *
 * Conditions only refer to earlier questions (the schema enforces this), so
 * one pass in survey order is enough, and the answer of a hidden question
 * counts as empty for every condition after it.
 */
export function resolveLogic(survey: Survey, answers: Answers, options: LogicOptions = {}): SurveyLogic {
  const opts: LogicOptions = {
    ...options,
    variables: options.variables ?? surveyVariables(survey),
    // Scores of the questions seen so far: conditions only look back, and so do scores.
    scores: () => scoreSurvey(survey, effective, top.visibleQuestions),
  };
  const holds = (c: Condition, item?: Answers, parent?: Answers) => evaluateCondition(c, effective, item, parent ? { ...opts, parent } : opts);
  const visiblePages = new Set<string>();
  const effective: Answers = {};
  const fresh = (into: Answers): ItemLogic => ({
    visibleQuestions: new Set(),
    visiblePanels: new Set(),
    visibleBlocks: new Set(),
    requiredQuestions: new Set(),
    disabledQuestions: new Set(),
    // Null prototypes: these are read by id, and an id may be `constructor` (S26).
    choiceStates: Object.create(null) as Record<string, QuestionChoiceStates>,
    items: Object.create(null) as Record<string, ItemLogic[]>,
    answers: into,
  });
  const top = fresh(effective);
  const items: Record<string, ItemLogic[]> = Object.create(null);

  /**
   * Walk elements, recording into `into`. Outside repeats, `into` is the
   * survey-level logic and `item` is undefined; inside an item, `into`
   * collects that item and `item` is the item's raw answers.
   */
  const visit = (
    elements: readonly Element[],
    parentVisible: boolean,
    into: ItemLogic,
    item: RepeatItem | undefined,
    parent?: Answers,
  ) => {
    for (const el of elements) {
      const visible = parentVisible && (!el.visibleIf || holds(el.visibleIf, into.answers, parent));
      if (el.type === "panel") {
        if (visible) into.visiblePanels.add(el.id);
        if (el.repeat) {
          if (!visible) continue;
          const list = repeatItems(own(item ?? answers, el.id)).map((raw) => {
            // An item of a panel that repeats `from` a question keeps its choice, so texts can show it.
            const logic = fresh(el.repeat?.from && typeof raw[ITEM_CHOICE] === "string" ? { [ITEM_CHOICE]: raw[ITEM_CHOICE] } : {});
            // Inside an item, the item around is the one these are the items of.
            visit(el.elements, true, logic, raw, item ? into.answers : undefined);
            return logic;
          });
          if (item) into.items[el.id] = list;
          else items[el.id] = list;
          if (own(item ?? answers, el.id) !== undefined) setOwn(into.answers, el.id, list.map((l) => l.answers as RepeatItem));
          continue;
        }
        // Still walk a hidden panel: nothing inside is visible, but the walk keeps document order.
        visit(el.elements, visible, into, item, parent);
        continue;
      }
      if (el.type === "content" || el.type === "image") {
        if (visible) into.visibleBlocks.add(el.id);
        continue;
      }
      if (!visible) continue;
      into.visibleQuestions.add(el.id);
      const consent = el.type === "boolean" && el.consent === true;
      if (el.required || consent || (el.requiredIf && holds(el.requiredIf, into.answers, parent))) {
        into.requiredQuestions.add(el.id);
      }
      if (el.type === "computed" || el.readOnly || (el.enableIf && !holds(el.enableIf, into.answers, parent))) {
        into.disabledQuestions.add(el.id);
      }
      if (el.type === "computed") {
        // Always worked out here, whatever the client sent.
        let v: unknown = null;
        try {
          v = toAnswerValue(evaluateNode(compileExpression(el.expr), effective, { ...opts, ...(item ? { item: into.answers, ...(parent ? { parent } : {}) } : {}) }));
        } catch {
          v = null;
        }
        if (!isEmptyValue(v)) setOwn(into.answers, el.id, v as AnswerValue);
        continue;
      }
      const source = item ?? answers;
      let v = own(source, el.id);
      // Rows a respondent added to a grid but left empty are not part of the answer.
      if (el.type === "grid" && el.addRows && v && typeof v === "object" && !Array.isArray(v)) {
        const kept = Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, cells]) => cells && typeof cells === "object" && Object.values(cells).some((c) => c !== "" && c !== undefined)));
        v = (Object.keys(kept).length ? kept : undefined) as AnswerValue | undefined;
      }
      const states = choiceStatesOf(el, (c) => holds(c, into.answers, parent));
      if (states) {
        into.choiceStates[el.id] = states;
        if (v !== undefined) v = withoutHidden(v as AnswerValue, el, states);
      }
      if (v !== undefined) setOwn(into.answers, el.id, v);
      // The text typed into "Other" goes with the answer only while "Other" is picked.
      if ("other" in el && el.other && v !== undefined && (Array.isArray(v) ? (v as unknown[]).includes(OTHER_CHOICE) : v === OTHER_CHOICE)) {
        const text = own(source, otherKey(el.id));
        if (typeof text === "string" && text !== "") setOwn(into.answers, otherKey(el.id), text);
      }
    }
  };

  for (const page of survey.pages) {
    const pageVisible = !page.visibleIf || holds(page.visibleIf);
    if (pageVisible) visiblePages.add(page.id);
    visit(page.elements, pageVisible, top, undefined);
  }
  const variables: Record<string, unknown> = {};
  for (const [name, expr] of Object.entries(opts.variables ?? {})) {
    try {
      setOwn(variables, name, toAnswerValue(evaluateNode(compileExpression(expr), effective, opts)));
    } catch {
      setOwn(variables, name, null);
    }
  }
  return {
    visiblePages,
    visibleQuestions: top.visibleQuestions,
    visiblePanels: top.visiblePanels,
    visibleBlocks: top.visibleBlocks,
    requiredQuestions: top.requiredQuestions,
    disabledQuestions: top.disabledQuestions,
    choiceStates: top.choiceStates,
    answers: effective,
    variables,
    items,
  };
}

/** The visible questions of a page, in order, including those inside visible panels. */
export function visibleElements(page: Page, logic: SurveyLogic): Question[] {
  return pageQuestions(page).filter((q) => logic.visibleQuestions.has(q.id));
}
