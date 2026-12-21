// A frozen copy of `filterResponses` from `src/table.ts`, as it was before step 4.6 (see `README.md` here).
import { own, type Condition, type SurveyResponse } from "@kvesto/schema";
import { evaluateCondition } from "../../src/logic.js";

/** What to keep when filtering responses. Everything is optional; all given parts must hold. */
export interface ResponseFilter {
  /** "complete" (default), "partial" or "all". */
  status?: "complete" | "partial" | "all";
  /** Created on or after this ISO date or date-time. */
  from?: string;
  /** Created on or before this ISO date (the whole day) or date-time. */
  to?: string;
  /** Hidden field values that must match. */
  hidden?: Record<string, string>;
  /** A condition over the answers, in the survey's own condition format. */
  where?: Condition;
}

/** The responses that match a filter. */
export function filterResponses(responses: SurveyResponse[], filter: ResponseFilter = {}): SurveyResponse[] {
  const { status = "complete", from, to, hidden = {}, where } = filter;
  // A bare date for `to` means the end of that day.
  const until = to && /^\d{4}-\d{2}-\d{2}$/.test(to) ? `${to}T23:59:59.999Z` : to;
  return responses.filter((r) => {
    const st = r.status ?? "complete";
    if (status !== "all" && st !== status) return false;
    if (from && r.createdAt < from) return false;
    if (until && r.createdAt > until) return false;
    const h = (r.meta?.hidden ?? {}) as Record<string, unknown>;
    if (Object.entries(hidden).some(([k, v]) => v !== "" && own(h, k) !== v)) return false;
    if (where && !evaluateCondition(where, r.answers)) return false;
    return true;
  });
}
