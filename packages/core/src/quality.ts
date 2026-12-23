/**
 * Response quality flags (M79): pure functions that say which signs of a careless or repeated response a completed
 * response shows. A flag is a hint for whoever reads the results: nothing here blocks or deletes a response.
 */
import { own, allQuestions, type Survey, type SurveyResponse } from "@kvesto/schema";
import { totalSeconds } from "./crosstab.js";
import type { FeedOrder } from "./summary-stream.js";
import { personalKeys } from "./privacy.js";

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
  const times = new Map<number, number>();
  for (const r of responses) if (r.status !== "partial") countTime(times, totalSeconds(r, survey));
  return medianOf(times, minimum);
}

/** Counts one time in a histogram (one entry per distinct time), when there is one. */
function countTime(times: Map<number, number>, t: number | null): void {
  if (t !== null) times.set(t, (times.get(t) ?? 0) + 1);
}

/**
 * The median of the times a histogram stands for, or null when fewer than `minimum`: exactly what sorting every time
 * and taking the middle one (or the mean of the middle two) gives, including NaN for no times and a `minimum` of 0.
 */
function medianOf(times: ReadonlyMap<number, number>, minimum: number): number | null {
  const sorted = [...times].sort((a, b) => a[0] - b[0]);
  let n = 0;
  for (const [, count] of sorted) n += count;
  if (n < minimum) return null;
  /** The time at a 0-based position of the sorted list, or undefined outside it (as indexing the array gives). */
  const at = (k: number): number => {
    let seen = 0;
    for (const [time, count] of sorted) {
      seen += count;
      if (k >= 0 && k < seen) return time;
    }
    return undefined as unknown as number;
  };
  const mid = n >> 1;
  return n % 2 ? at(mid) : (at(mid - 1) + at(mid)) / 2;
}

/** A response that took less than `fraction` of the median time. */
export const isSpeeder = (seconds: number | null, median: number | null, fraction = 0.33): boolean => seconds !== null && median !== null && median > 0 && seconds < median * fraction;

/** The same column picked in every answered row of a matrix (or the same cells in every row of a grid), across at least `minRows` rows. */
export function isStraightlining(survey: Survey, answers: SurveyResponse["answers"], minRows = 5, personal = personalKeys([survey]).keys): boolean {
  return allQuestions(survey).some((q) => {
    // A flag is read by people who may not read personal answers, so those are never looked at.
    if ((q.type !== "matrix" && q.type !== "grid") || personal.has(q.id)) return false;
    const value = own(answers, q.id);
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const rows = Object.values(value as Record<string, unknown>).filter((v) => v !== undefined && v !== null && v !== "");
    return rows.length >= minRows && rows.every((v) => same(v, rows[0]));
  });
}

/** Free-text answers that look unconsidered: one character repeated, every answer the same, or every answer a couple of characters. */
export function isLowEffort(survey: Survey, answers: SurveyResponse["answers"], personal = personalKeys([survey]).keys): boolean {
  const texts = allQuestions(survey).flatMap((q) => {
    if ((q.type !== "text" && q.type !== "comment") || personal.has(q.id)) return [];
    const v = own(answers, q.id);
    return typeof v === "string" && v.trim() ? [v.trim()] : [];
  });
  if (!texts.length) return false;
  if (texts.some((t) => t.length >= 4 && /^(.)\1+$/su.test(t))) return true;
  if (texts.length >= 2 && texts.every((t) => t.toLowerCase() === texts[0]!.toLowerCase())) return true;
  return texts.length >= 2 && texts.every((t) => t.length < 3);
}

/**
 * An answer to an attention-check question that is not the expected one (an unanswered one counts, unless a condition
 * could hide it). A check on a personal question is not made: its flag would tell the answer to whoever sets `expected`.
 */
export function failedAttention(survey: Survey, answers: SurveyResponse["answers"], personal = personalKeys([survey]).keys): boolean {
  return allQuestions(survey).some((q) => {
    const expected = (q as { attentionCheck?: { expected: unknown } }).attentionCheck?.expected;
    if (expected === undefined || personal.has(q.id)) return false;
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
  /** Whether the response is a duplicate, when that is already known (`qualityRecount`); `others` is then not looked at. */
  duplicate?: boolean;
}

/** The flags one completed response triggers. Settings default as in `settings.quality`. */
export function qualityFlags(survey: Survey, response: SurveyResponse, context: QualityContext = {}): QualityResult {
  const t: Thresholds = survey.settings?.quality ?? {};
  const seconds = totalSeconds(response, survey);
  const flags: QualityFlag[] = [];
  // Personal in the survey now, or recorded as such when the response was stored.
  const personal = personalKeys([survey], Array.isArray(response.piiKeys) ? response.piiKeys : []).keys;
  if (isSpeeder(seconds, context.median ?? null, t.speederFraction)) flags.push("speeder");
  if (isStraightlining(survey, response.answers, t.straightlineRows, personal)) flags.push("straightline");
  if (context.duplicate !== undefined) {
    if (context.duplicate) flags.push("duplicate");
  } else if (context.others?.length) {
    const print = answersFingerprint(response.answers);
    const at = Date.parse(response.createdAt);
    const windowMs = windowOf(t);
    // Only a response that came first counts as the original, so of two equal ones the later is flagged.
    if (Object.keys(response.answers).length && context.others.some((o) => o.id !== response.id && o.status !== "partial" && Date.parse(o.createdAt) <= at && at - Date.parse(o.createdAt) <= windowMs && answersFingerprint(o.answers) === print)) flags.push("duplicate");
  }
  if (isLowEffort(survey, response.answers, personal)) flags.push("lowEffort");
  if (failedAttention(survey, response.answers, personal)) flags.push("attentionFailed");
  return { flags, ...(seconds !== null ? { seconds: Math.round(seconds * 10) / 10 } : {}) };
}

/** How far apart (ms) two equal responses may be for the later one to be a duplicate. */
const windowOf = (t: Thresholds): number => (t.duplicateWindowMinutes ?? 60) * 60_000;

/** The flags of every completed response in a list (the median comes from the list itself). */
export function qualityReport(survey: Survey, responses: SurveyResponse[]): Map<string, QualityResult> {
  const completed = responses.filter((r) => r.status !== "partial");
  // Pass 1 newest first, as the server reads; the times that don't parse (never a duplicate, never an original) last.
  const time = (r: SurveyResponse) => {
    const at = Date.parse(r.createdAt);
    return Number.isNaN(at) ? -Infinity : at;
  };
  const byTime = completed.map((r) => ({ r, at: time(r) })).sort((a, b) => (a.at === b.at ? 0 : b.at > a.at ? 1 : -1));
  // Kept by the response itself, so that two responses with the same id get their own flags, as before.
  const flaggedResponses = new Set<SurveyResponse>();
  const recount = createRecount(survey, "newest-first", flaggedResponses);
  for (const { r } of byTime) recount.add(r);
  const { median } = recount.finish();
  return new Map(completed.map((r) => [r.id, qualityFlags(survey, r, { median, duplicate: flaggedResponses.has(r) })]));
}

export interface QualityRecountOptions {
  /** The order the responses are added in, by `createdAt`. Default `newest-first`, the order the server reads them in. */
  order?: FeedOrder;
}

/** What pass 1 of `qualityRecount` found, and pass 2. */
export interface QualityPass {
  /** The median time of the completed responses added, as `medianSeconds` gives it. */
  median: number | null;
  /** The ids of the responses that are duplicates of an earlier one. */
  duplicates: ReadonlySet<string>;
  /**
   * Pass 2: the flags of one completed response added in pass 1, the same as `qualityReport` gives for it. It goes by
   * id: a response pass 1 didn't see is never a duplicate here.
   */
  check(response: SurveyResponse): QualityResult;
}

/** The quality flags of many responses, in two passes, without holding the responses (see `qualityRecount`). */
export interface QualityRecount {
  /** Pass 1: one more response, in the `order` given (by `createdAt`, ties in any order). A partial one is skipped. */
  add(response: SurveyResponse): void;
  /**
   * False once a response came out of order (a later `createdAt` after an earlier one, in `newest-first`). The
   * duplicates are then not to be trusted: check the responses with `qualityReport` instead. Times that don't parse
   * are never out of order.
   */
  readonly ordered: boolean;
  /** Ends pass 1 (it can be called more than once; a later `add` doesn't change a pass already returned). */
  finish(): QualityPass;
}

/**
 * `qualityReport` in two passes, for responses read a page at a time. Pass 1 (`add`, every completed response, in
 * `createdAt` order) keeps a histogram of the times, for the median, and the fingerprints of the responses read in the
 * last `duplicateWindowMinutes` only, which is all a duplicate can be compared with: memory O(distinct times + the
 * responses of one window), time O(n) instead of comparing every response with every other one. Pass 2
 * (`finish().check`, each response again) gives the flags.
 */
export function qualityRecount(survey: Survey, options: QualityRecountOptions = {}): QualityRecount {
  return createRecount(survey, options.order ?? "newest-first");
}

/** A kept response: its id, its time, and the response itself when the caller tracks responses, not ids. */
interface Kept {
  id: string;
  at: number;
  response?: SurveyResponse;
}

/** What is kept of one fingerprint while a response with it is inside the window. */
interface Print {
  /** How many responses with it are in the window queue. */
  count: number;
  /** The last one read. */
  last: Kept;
  /** The last one read with an id other than `last`'s. */
  other?: Kept;
  /** Those read that can still be flagged and are not yet: their answers aren't empty. In the order they were read. */
  pending: Kept[];
}

/** `qualityRecount`; with `flaggedResponses`, the duplicates are also put there, as the responses themselves. */
function createRecount(survey: Survey, order: FeedOrder, flaggedResponses?: Set<SurveyResponse>): QualityRecount {
  const windowMs = windowOf(survey.settings?.quality ?? {});
  // A window that is negative or not a number matches nothing (as comparing with it does), so nothing is kept.
  const duplicates = windowMs >= 0;
  const newestFirst = order === "newest-first";
  const times = new Map<number, number>();
  const flagged = new Set<string>();
  const prints = new Map<string, Print>();
  /** Every kept response, in the order read, with its fingerprint: the window, dropped from the front. */
  const queue: { print: string; at: number }[] = [];
  let head = 0;
  let last = NaN;
  let ordered = true;

  const flag = (k: Kept) => {
    flagged.add(k.id);
    if (k.response) flaggedResponses?.add(k.response);
  };
  /** How far a response read earlier, at `earlier`, is from one read now at `at`, in the direction of the order. */
  const distance = (earlier: number, at: number) => (newestFirst ? earlier - at : at - earlier);

  return {
    get ordered() {
      return ordered;
    },
    add(r) {
      if (r.status === "partial") return;
      countTime(times, totalSeconds(r, survey));
      const at = Date.parse(r.createdAt);
      // A time that doesn't parse is never a duplicate nor the original of one (`NaN <= x` is false).
      if (Number.isNaN(at)) return;
      if (!Number.isNaN(last) && (newestFirst ? at > last : at < last)) ordered = false;
      last = at;
      if (!duplicates) return;
      // Drop what is now outside the window: nothing read later can be compared with it.
      while (head < queue.length && distance(queue[head]!.at, at) > windowMs) {
        const { print } = queue[head++]!;
        const p = prints.get(print)!;
        if (--p.count === 0) prints.delete(print);
      }
      if (head > 1024 && head * 2 > queue.length) {
        queue.splice(0, head);
        head = 0;
      }
      const print = answersFingerprint(r.answers);
      const kept: Kept = { id: r.id, at, ...(flaggedResponses ? { response: r } : {}) };
      // An empty response is never flagged, but it can be the original of one whose keys are all undefined.
      const flaggable = Object.keys(r.answers).length > 0;
      const p = prints.get(print);
      let isDuplicate = false;
      if (p) {
        // The ones read before that this one makes duplicates: in `newest-first` every one in the window (they are
        // later), in `oldest-first` only those at the same time (of two equal times, both are flagged).
        const reach = newestFirst ? windowMs : 0;
        let drop = 0;
        while (drop < p.pending.length && distance(p.pending[drop]!.at, at) > reach) drop++;
        const still: Kept[] = [];
        for (let i = drop; i < p.pending.length; i++) {
          const k = p.pending[i]!;
          if (k.id !== r.id) flag(k);
          else still.push(k);
        }
        p.pending = still;
        // Whether one read before is its original: the nearest with another id, in the window in `oldest-first`, at
        // the same time in `newest-first` (the others read before are later).
        const nearest = p.last.id !== r.id ? p.last : p.other;
        if (flaggable && nearest && distance(nearest.at, at) <= (newestFirst ? 0 : windowMs)) {
          isDuplicate = true;
          flag(kept);
        }
        if (p.last.id !== r.id) p.other = p.last;
        p.last = kept;
        p.count++;
        if (flaggable && !isDuplicate) p.pending.push(kept);
      } else prints.set(print, { count: 1, last: kept, pending: flaggable ? [kept] : [] });
      queue.push({ print, at });
    },
    finish() {
      const median = medianOf(times, 5);
      const ids: ReadonlySet<string> = new Set(flagged);
      return { median, duplicates: ids, check: (r) => qualityFlags(survey, r, { median, duplicate: ids.has(r.id) }) };
    },
  };
}

/** The flags stored on a response (`meta.quality`), or none. */
export function storedFlags(response: SurveyResponse): QualityFlag[] {
  const q = (response.meta as { quality?: { flags?: unknown } } | undefined)?.quality;
  return Array.isArray(q?.flags) ? (q.flags as unknown[]).filter((f): f is QualityFlag => QUALITY_FLAGS.includes(f as QualityFlag)) : [];
}


