/**
 * Response quality flags (M79): pure functions that say which signs of a careless or repeated response a completed
 * response shows. A flag is a hint for whoever reads the results: nothing here blocks or deletes a response.
 */
import { own, allQuestions, type Survey, type SurveyResponse } from "@kvesto/schema";
import { totalSeconds } from "./crosstab.js";

export type QualityFlag = "speeder" | "straightline" | "duplicate" | "lowEffort" | "attentionFailed";
export const QUALITY_FLAGS: readonly QualityFlag[] = ["speeder", "straightline", "duplicate", "lowEffort", "attentionFailed"];

export interface QualityResult {
  flags: QualityFlag[];
  /** How long the response took (seconds), when the runner recorded it. */
  seconds?: number;
}

/** What `meta.quality` holds. */
export type StoredQuality = QualityResult;

type Thresholds = NonNullable<NonNullable<Survey["settings"]>["quality"]>;

const same = (a: unknown, b: unknown): boolean => {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x) => b.some((y) => same(x, y)));
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => same(own(a as Record<string, unknown>, k), own(b as Record<string, unknown>, k)));
  }
  return a === b;
};

/** The middle value of the completed responses' times, or null when fewer than `minimum` have one. */
export function medianSeconds(survey: Survey, responses: SurveyResponse[], minimum = 5): number | null {
  const times = responses
    .filter((r) => r.status !== "partial")
    .flatMap((r) => {
      const t = totalSeconds(r, survey);
      return t === null ? [] : [t];
    })
    .sort((a, b) => a - b);
  if (times.length < minimum) return null;
  const mid = times.length >> 1;
  return times.length % 2 ? times[mid]! : (times[mid - 1]! + times[mid]!) / 2;
}

/** A response that took less than `fraction` of the median time. */
export const isSpeeder = (seconds: number | null, median: number | null, fraction = 0.33): boolean => seconds !== null && median !== null && median > 0 && seconds < median * fraction;

/** The same column picked in every answered row of a matrix (or the same cells in every row of a grid), across at least `minRows` rows. */
export function isStraightlining(survey: Survey, answers: SurveyResponse["answers"], minRows = 5): boolean {
  return allQuestions(survey).some((q) => {
    if (q.type !== "matrix" && q.type !== "grid") return false;
    const value = own(answers, q.id);
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const rows = Object.values(value as Record<string, unknown>).filter((v) => v !== undefined && v !== null && v !== "");
    return rows.length >= minRows && rows.every((v) => same(v, rows[0]));
  });
}

/** Free-text answers that look unconsidered: one character repeated, every answer the same, or every answer a couple of characters. */
export function isLowEffort(survey: Survey, answers: SurveyResponse["answers"]): boolean {
  const texts = allQuestions(survey).flatMap((q) => {
    if ((q.type !== "text" && q.type !== "comment") || q.pii) return [];
    const v = own(answers, q.id);
    return typeof v === "string" && v.trim() ? [v.trim()] : [];
  });
  if (!texts.length) return false;
  if (texts.some((t) => t.length >= 4 && /^(.)\1+$/su.test(t))) return true;
  if (texts.length >= 2 && texts.every((t) => t.toLowerCase() === texts[0]!.toLowerCase())) return true;
  return texts.length >= 2 && texts.every((t) => t.length < 3);
}

/** An answer to an attention-check question that is not the expected one (an unanswered one counts, unless a condition could hide it). */
export function failedAttention(survey: Survey, answers: SurveyResponse["answers"]): boolean {
  return allQuestions(survey).some((q) => {
    const expected = (q as { attentionCheck?: { expected: unknown } }).attentionCheck?.expected;
    if (expected === undefined) return false;
    const given = own(answers, q.id);
    if (given === undefined || given === null || given === "") return !q.visibleIf;
    return !same(given, expected);
  });
}

/** A fingerprint of the answers: equal for the same answers whatever the order of keys. */
export function answersFingerprint(answers: SurveyResponse["answers"]): string {
  const sort = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(sort) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v as object).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sort(x)])) : v;
  return JSON.stringify(sort(answers));
}

export interface QualityContext {
  /** The median time of the completed responses (`medianSeconds`). */
  median?: number | null;
  /** Other responses to compare with for duplicates (completed ones; the one being checked is skipped by id). */
  others?: SurveyResponse[];
}

/** The flags one completed response triggers. Settings default as in `settings.quality`. */
export function qualityFlags(survey: Survey, response: SurveyResponse, context: QualityContext = {}): QualityResult {
  const t: Thresholds = survey.settings?.quality ?? {};
  const seconds = totalSeconds(response, survey);
  const flags: QualityFlag[] = [];
  if (isSpeeder(seconds, context.median ?? null, t.speederFraction)) flags.push("speeder");
  if (isStraightlining(survey, response.answers, t.straightlineRows)) flags.push("straightline");
  if (context.others?.length) {
    const print = answersFingerprint(response.answers);
    const at = Date.parse(response.createdAt);
    const windowMs = (t.duplicateWindowMinutes ?? 60) * 60_000;
    // Only a response that came first counts as the original, so of two equal ones the later is flagged.
    if (Object.keys(response.answers).length && context.others.some((o) => o.id !== response.id && o.status !== "partial" && Date.parse(o.createdAt) <= at && at - Date.parse(o.createdAt) <= windowMs && answersFingerprint(o.answers) === print)) flags.push("duplicate");
  }
  if (isLowEffort(survey, response.answers)) flags.push("lowEffort");
  if (failedAttention(survey, response.answers)) flags.push("attentionFailed");
  return { flags, ...(seconds !== null ? { seconds: Math.round(seconds * 10) / 10 } : {}) };
}

/** The flags of every completed response in a list, in one pass (the median comes from the list itself). */
export function qualityReport(survey: Survey, responses: SurveyResponse[]): Map<string, QualityResult> {
  const median = medianSeconds(survey, responses);
  const completed = responses.filter((r) => r.status !== "partial");
  return new Map(completed.map((r) => [r.id, qualityFlags(survey, r, { median, others: completed })]));
}

/** The flags stored on a response (`meta.quality`), or none. */
export function storedFlags(response: SurveyResponse): QualityFlag[] {
  const q = (response.meta as { quality?: { flags?: unknown } } | undefined)?.quality;
  return Array.isArray(q?.flags) ? (q.flags as unknown[]).filter((f): f is QualityFlag => QUALITY_FLAGS.includes(f as QualityFlag)) : [];
}


