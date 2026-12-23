/** Masking personal data (questions marked `pii`) in responses, and finding what else rests on it. */
import {
  conditionComparisons,
  conditionExpressions,
  expressionFunctions,
  isQuestion,
  otherKey,
  parseExpression,
  safeExpressionRefs,
  walkElements,
  type Answers,
  type Condition,
  type Survey,
  type SurveyResponse,
} from "@kvesto/schema";
import { answerFacts, mapAnswersAt, type AnswerFacts } from "./answer-facts.js";

/** What a masked answer shows. */
export const MASKED = "[redacted]";

/** The ids of the survey's `pii` questions, including those inside repeating panels. */
export function piiQuestions(survey: Survey): Set<string> {
  const ids = new Set<string>();
  walkElements(survey, (el) => {
    if ("pii" in el && el.pii) {
      ids.add(el.id);
      if ("other" in el && el.other) ids.add(otherKey(el.id));
    }
  });
  return ids;
}

/**
 * The answers with every `pii` answer (also inside repeat items) replaced by `MASKED`. What is a repeating panel's list
 * and what is one question's answer comes from the survey (`facts`), not from the shape of the value. A key the survey
 * no longer has (an older version stored it) is searched to any depth, so a removed panel's `pii` answers stay masked.
 */
export function maskAnswers(survey: Survey, answers: Answers, pii = piiQuestions(survey), facts?: AnswerFacts): Answers {
  if (!pii.size) return answers;
  return mapAnswersAt(answers, pii, facts ?? answerFacts(survey), (v) => (v === "" ? v : MASKED), "deep") as Answers;
}

/**
 * Where the survey's personal answers are stored, as paths (sorted, unique): the answer key (the question id, or
 * `otherKey(id)` for its "Other" text) with the ids of the repeating panels around it in front, outermost first, joined
 * by `/` (`email`, `color.other`, `kids/kidName`). A response keeps these as `piiKeys` when it is stored, so its answers
 * stay masked after the survey drops the mark, the question or the panel.
 */
export function piiPaths(survey: Survey): string[] {
  const paths = new Set<string>();
  // A definition stored by an older version may have no pages.
  walkElements((survey.pages ? survey : { pages: [] }) as Survey, (el, location) => {
    if (!("pii" in el && el.pii)) return;
    const prefix = (location.repeats ?? []).map((id) => `${id}/`).join("");
    paths.add(prefix + el.id);
    if ("other" in el && el.other) paths.add(prefix + otherKey(el.id));
  });
  return [...paths].sort();
}

type Rec = Record<string, unknown>;
const isRecord = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);

/** The record with `key` set to `value`, or removed when `value` is `undefined`; own properties only (an id may be `__proto__`). */
const withKey = (record: Rec, key: string, value: unknown): Rec =>
  Object.fromEntries(Object.entries(record).flatMap(([k, v]): [string, unknown][] => (k !== key ? [[k, v]] : value === undefined ? [] : [[k, value]])));

/**
 * `fn` on the value at each path (see `piiPaths`); `undefined` from `fn` removes the key. A value that is `undefined` or
 * `null` is not passed. Every segment but the last must hold a list: each item that is a record is walked on, anything
 * else stays. It never enters a value it was not told is a list of items, so no shape is guessed. The same object comes
 * back when there is nothing to do.
 */
export function mapAnswerPaths(answers: Answers, paths: Iterable<string>, fn: (value: unknown) => unknown): Answers {
  const walk = (record: Rec, [head, ...rest]: string[]): Rec => {
    if (head === undefined || !Object.hasOwn(record, head)) return record;
    const value = record[head];
    if (!rest.length) {
      if (value === undefined || value === null) return record;
      const next = fn(value);
      return next === value ? record : withKey(record, head, next);
    }
    if (!Array.isArray(value)) return record;
    let changed = false;
    const items = value.map((item) => {
      if (!isRecord(item)) return item;
      const next = walk(item, rest);
      if (next !== item) changed = true;
      return next;
    });
    return changed ? withKey(record, head, items) : record;
  };
  let out: Rec = answers;
  for (const path of paths) out = walk(out, path.split("/"));
  return out as Answers;
}

/**
 * The response with its personal answers masked: first by the survey as it is now (`pii`, `facts`), then by the
 * response's own record of what was personal when it was stored (`piiKeys`), which the survey can no longer take back.
 * The response comes back as it is when neither names anything.
 */
export function maskResponse<T extends Pick<SurveyResponse, "answers"> & { piiKeys?: string[] }>(survey: Survey, response: T, pii = piiQuestions(survey), facts?: AnswerFacts): T {
  // A response from a payload (the relay) may carry anything as `piiKeys`.
  const keys = Array.isArray(response.piiKeys) ? response.piiKeys.filter((k) => typeof k === "string") : [];
  if (!pii.size && !keys.length) return response;
  const live = pii.size ? maskAnswers(survey, response.answers, pii, facts) : response.answers;
  return { ...response, answers: keys.length ? mapAnswerPaths(live, keys, (v) => (v === "" ? v : MASKED)) : live };
}

/** What is personal in a survey: marked `pii`, or worked out from what is. */
export interface PersonalData {
  /** The questions, repeating panels, "Other" keys and variables that are personal or worked out from what is. */
  keys: Set<string>;
  /** The hidden fields that fill a personal question. */
  hidden: Set<string>;
  /** Whether a condition reads any of them: what it decides then tells something about a personal answer. */
  reads(condition: Condition): boolean;
}

/** Whether a question is scored (`correctAnswer`, or choices or columns with a `score`). */
function isScored(el: unknown): boolean {
  const q = el as { correctAnswer?: unknown; choices?: unknown; columns?: unknown };
  const scores = (list: unknown) => Array.isArray(list) && list.some((c: { score?: number }) => c.score !== undefined);
  // A shared choice list (not an array here) may hold scores.
  return q.correctAnswer !== undefined || (q.choices !== undefined && (!Array.isArray(q.choices) || scores(q.choices))) || scores(q.columns);
}

/** A definition stored by an older version may have no pages. */
const withPages = (survey: Survey): Survey => (survey.pages ? survey : { ...survey, pages: [] });

/**
 * What is personal across `definitions` (the survey, and its stored versions when history matters) and `recorded`, the
 * paths responses recorded when they were stored (their `piiKeys`): what was ever personal stays so. A value worked out
 * from a personal one is personal too: a computed question, a variable, a default expression, choices taken from another
 * question, a trigger that sets or copies a value, a repeating panel that holds one, and a hidden field that fills a
 * personal question.
 */
export function personalKeys(definitions: Survey[], recorded: Iterable<string> = []): PersonalData {
  const keys = new Set<string>();
  for (const path of recorded) if (typeof path === "string") for (const key of path.split("/")) keys.add(key);
  /** `[target, sources]`: the target's value is worked out from the sources. */
  const edges: [string, string[]][] = [];
  const hiddenFields = new Set<string>();
  const variables = new Set<string>();
  const panels = new Set<string>();
  const ids = new Set<string>();
  const scored: string[] = [];
  const surveys = definitions.map(withPages);
  for (const survey of surveys) {
    walkElements(survey, (el, location) => {
      ids.add(el.id);
      for (const panel of location.repeats ?? []) panels.add(panel);
      if (isQuestion(el) && isScored(el)) scored.push(el.id);
    });
  }
  /** The names an expression reads: `{panel.question}` reads the question, not all the panel holds. */
  const read = (text: string): string[] => {
    const names = safeExpressionRefs(text).map((ref) => {
      const last = ref.path.at(-1);
      return panels.has(ref.name) && last !== undefined && ids.has(last) ? last : ref.name;
    });
    try {
      // `score()` is worked out from the answers to every scored question.
      return expressionFunctions(parseExpression(text)).includes("score") ? [...names, ...scored] : names;
    } catch {
      return names;
    }
  };
  const namesIn = (condition: Condition) => [...conditionComparisons(condition).map((c) => c.question), ...conditionExpressions(condition).flatMap(read)];

  for (const survey of surveys) {
    for (const key of piiQuestions(survey)) keys.add(key);
    for (const name of survey.hiddenFields ?? []) hiddenFields.add(name);
    for (const v of survey.variables ?? []) {
      variables.add(v.name);
      edges.push([v.name, read(v.expr)]);
    }
    walkElements(survey, (el, location) => {
      for (const panel of location.repeats ?? []) edges.push([panel, [el.id]]);
      if (!isQuestion(el)) return;
      if (el.type === "computed") edges.push([el.id, read(el.expr)]);
      if (el.defaultExpr) edges.push([el.id, read(el.defaultExpr)]);
      const from = (el as { choicesFrom?: { question?: string; dependsOn?: string[] } }).choicesFrom;
      if (from) edges.push([el.id, from.question !== undefined ? [from.question] : (from.dependsOn ?? [])]);
      if ("other" in el && el.other) edges.push([otherKey(el.id), [el.id]]);
    });
    for (const { when, action } of survey.triggers ?? []) {
      if (action.type === "setValue") edges.push([action.question, namesIn(when)]);
      else if (action.type === "copyValue") edges.push([action.to, [action.from, ...namesIn(when)]]);
    }
  }

  // A hidden field that a personal question is filled from (also through variables) holds the same data.
  const hidden = new Set<string>();
  const filled = new Set(keys);
  for (const name of filled) {
    for (const [target, sources] of edges) {
      if (target !== name) continue;
      for (const source of sources) {
        if (hiddenFields.has(source)) hidden.add(source);
        if (variables.has(source)) filled.add(source);
      }
    }
  }
  for (let changed = true; changed; ) {
    changed = false;
    for (const [target, sources] of edges) {
      if (keys.has(target) || !sources.some((s) => keys.has(s) || hidden.has(s))) continue;
      keys.add(target);
      changed = true;
    }
  }
  return { keys, hidden, reads: (condition) => namesIn(condition).some((name) => keys.has(name) || hidden.has(name)) };
}

/**
 * The answers as someone who may not read personal data can have them evaluated: what is personal in the survey or was
 * recorded as such, and what is worked out from it, is left out, so no condition or rule of the survey can tell it.
 */
export function withoutPersonalAnswers(survey: Survey, answers: Answers, recorded: string[] = []): Answers {
  const out = mapAnswerPaths(answers, [...piiPaths(survey), ...recorded], () => undefined);
  const { keys } = personalKeys([survey], recorded);
  const panels = new Set<string>();
  walkElements(withPages(survey), (_el, location) => void (location.repeats ?? []).forEach((id) => panels.add(id)));
  // A repeating panel keeps its other answers: its personal ones went by their paths.
  return Object.fromEntries(Object.entries(out).filter(([key]) => panels.has(key) || !keys.has(key))) as Answers;
}

/**
 * Whether a quiz score of this survey rests on personal data: a scored question holds it, or a condition that shows,
 * offers or clears something reads it. Such a score, worked out again, would tell something about the answers.
 */
export function scoringReadsPersonal(survey: Survey, personal: PersonalData): boolean {
  const conditions: (Condition | undefined)[] = withPages(survey).pages.map((p) => p.visibleIf);
  let scored = false;
  walkElements(withPages(survey), (el) => {
    conditions.push(el.visibleIf);
    if (!isQuestion(el)) return;
    if (isScored(el) && personal.keys.has(el.id)) scored = true;
    conditions.push(el.enableIf, el.resetIf);
    const q = el as { choices?: unknown; rows?: unknown; columns?: unknown };
    for (const list of [q.choices, q.rows, q.columns]) {
      if (Array.isArray(list)) for (const choice of list as { visibleIf?: Condition; enableIf?: Condition }[]) conditions.push(choice.visibleIf, choice.enableIf);
    }
  });
  for (const t of survey.triggers ?? []) conditions.push(t.when);
  for (const list of Object.values(survey.choiceLists ?? {})) for (const choice of list) conditions.push(choice.visibleIf, choice.enableIf);
  return scored || conditions.some((c) => !!c && personal.reads(c));
}
