/** Masking personal data (questions marked `pii`) in responses. */
import { otherKey, walkElements, type Answers, type Survey, type SurveyResponse } from "@kvesto/schema";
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
