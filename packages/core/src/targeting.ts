/**
 * In-app targeting (M57): the rules `@kvesto/intercept` and the server's `POST /targeting` use to decide whether a
 * survey is shown. Pure functions; the history is kept by the caller.
 */
import type { Survey } from "@kvesto/schema";

export type Targeting = NonNullable<NonNullable<Survey["settings"]>["targeting"]>;
export type TargetingTrigger = Targeting["triggers"][number];

/** What the host app tells about the moment: an event it fired, the page's URL and the user's segments. */
export type TargetingContext = { event?: string; url?: string; segments?: readonly string[] };

/** What is known about one user and one survey. Times are milliseconds since the epoch. */
export type ShowHistory = { shown?: number; lastShownAt?: number; firstSeenAt?: number; neverAgain?: boolean };

/** Whether `text` matches `pattern`, where `*` stands for any text. No regular expression is built from the pattern. */
export function wildcardMatch(pattern: string, text: string): boolean {
  const parts = pattern.split("*");
  if (parts.length === 1) return pattern === text;
  const first = parts[0]!;
  const last = parts[parts.length - 1]!;
  if (!text.startsWith(first) || text.length < first.length + last.length || !text.endsWith(last)) return false;
  let at = first.length;
  const end = text.length - last.length;
  for (const part of parts.slice(1, -1)) {
    const found = text.indexOf(part, at);
    if (found < 0 || found + part.length > end) return false;
    at = found + part.length;
  }
  return true;
}

export function matchesTrigger(trigger: TargetingTrigger, ctx: TargetingContext): boolean {
  if (trigger.type === "event") return ctx.event === trigger.name;
  if (trigger.type === "segment") return ctx.segments?.includes(trigger.name) ?? false;
  if (!ctx.url) return false;
  if (wildcardMatch(trigger.match, ctx.url)) return true;
  // A pattern such as `/pricing*` is matched against the path, the query and the hash.
  try {
    const u = new URL(ctx.url);
    return wildcardMatch(trigger.match, u.pathname + u.search + u.hash);
  } catch {
    return false;
  }
}

export const matchesAnyTrigger = (targeting: Targeting, ctx: TargetingContext): boolean => targeting.triggers.some((t) => matchesTrigger(t, ctx));

/** The same user and survey (and seed) always give the same answer, so a reload doesn't change who is sampled. */
export function inSample(sample: number | undefined, user: string, surveyId: string, seed = ""): boolean {
  if (sample === undefined || sample >= 1) return true;
  if (sample <= 0) return false;
  let h = 0x811c9dc5; // FNV-1a
  for (const ch of `${seed}\n${surveyId}\n${user}`) {
    h ^= ch.codePointAt(0)!;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h / 0x1_0000_0000 < sample;
}

const DAY = 86_400_000;

/** Whether the frequency rules allow showing the survey now. */
export function canShow(targeting: Targeting, history: ShowHistory, now: number): boolean {
  if (history.neverAgain) return false;
  if (targeting.maxShows !== undefined && (history.shown ?? 0) >= targeting.maxShows) return false;
  if (targeting.everyDays !== undefined && history.lastShownAt !== undefined && now - history.lastShownAt < targeting.everyDays * DAY) return false;
  if (targeting.waitDays !== undefined && history.firstSeenAt !== undefined && now - history.firstSeenAt < targeting.waitDays * DAY) return false;
  return true;
}
