/**
 * Start and end screens: the time estimate, the end screen to show, and the redirect address.
 */
import { redirectHostAllowed, redirectHostOf, walkElements, type Answers, type EndScreen, type Question, type Survey } from "@kvesto/schema";
import type { SurveyLogic } from "./logic.js";

/** Seconds a typical respondent needs for a question, by type. */
const SECONDS: Partial<Record<Question["type"], number>> = {
  text: 15,
  comment: 45,
  "single-choice": 8,
  "multiple-choice": 12,
  dropdown: 8,
  boolean: 4,
  rating: 5,
  slider: 6,
  ranking: 25,
  "image-choice": 10,
  "multi-text": 25,
  file: 30,
  signature: 20,
  matrix: 20,
  grid: 30,
  "constant-sum": 30,
  hotspot: 10,
  "card-sort": 45,
  maxdiff: 60,
};

/** About how long the questions this respondent will see take, in seconds. Repeating panels count their minimum. */
export function estimateSeconds(survey: Survey, logic: Pick<SurveyLogic, "visibleQuestions" | "visiblePages">): number {
  let total = 0;
  walkElements(survey, (el, at) => {
    if (el.type === "panel" || el.type === "content" || el.type === "image" || el.type === "computed") return;
    if (!logic.visibleQuestions.has(el.id)) return;
    const repeats = at.repeats?.length ? 1 : 0;
    total += (SECONDS[el.type as Question["type"]] ?? 10) * (repeats ? 1 : 1);
  });
  return total;
}

/** The whole minutes to show for an estimate: at least one. */
export const estimateMinutes = (seconds: number): number => Math.max(1, Math.round(seconds / 60));

/** The end screen to show: the first whose condition holds, or null (show `completedText`). */
export function pickEndScreen(screens: readonly EndScreen[] | undefined, holds: (screen: EndScreen) => boolean): EndScreen | null {
  return screens?.find((s) => !s.when || holds(s)) ?? null;
}

/**
 * The address to send a respondent to: the template with its `{name}` placeholders filled in (answers, hidden
 * fields and variables, URL-encoded). Null unless the host is in `redirectHosts`, so a survey can't be turned into
 * an open redirect, and unless the result is still an http(s) address on that host.
 */
export function redirectUrl(template: string, values: Answers | Record<string, unknown>, redirectHosts: readonly string[] | undefined): string | null {
  const host = redirectHostOf(template);
  if (!host || !redirectHostAllowed(host, redirectHosts)) return null;
  const text = (v: unknown): string => (Array.isArray(v) ? v.filter((x) => typeof x !== "object").join(",") : v === null || v === undefined || typeof v === "object" ? "" : String(v));
  const url = template.replace(/\{([A-Za-z0-9_-]+)\}/g, (_w, name: string) => encodeURIComponent(text(Object.hasOwn(values, name) ? (values as Record<string, unknown>)[name] : undefined)));
  try {
    const parsed = new URL(url);
    if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || parsed.host.toLowerCase() !== host) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}
