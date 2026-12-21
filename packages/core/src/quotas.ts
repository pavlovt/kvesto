/**
 * Quotas (M46): which of a survey's quotas a set of answers falls in, and what a server tells a respondent whose
 * quota is full. The counting itself is the server's job; this has no backend.
 */
import type { Answers, Quota, Survey, SurveyResponse } from "@kvesto/schema";
import { surveyVariables } from "./expression.js";
import { evaluateCondition, resolveLogic, type LogicOptions } from "./logic.js";

/** A full quota, as the server reports it to a respondent (no counts). */
export interface QuotaRefusal {
  id: string;
  name: string;
  action: Quota["action"];
  /** For `skipToPage`: the page to go to. */
  page?: string;
}

/**
 * The quotas the answers (as given, with answers to hidden questions dropped) fall in. `options` are the logic
 * options the runner and the server evaluate with (`hidden`, `functions`, `now`): without them a quota on a hidden
 * field or a custom function never matches. The survey's variables are always filled in.
 */
export function matchingQuotas(survey: Survey, answers: Answers, options: LogicOptions = {}): Quota[] {
  if (!survey.quotas?.length) return [];
  const variables = options.variables ?? surveyVariables(survey);
  const opts: LogicOptions = { ...options, ...(variables ? { variables } : {}) };
  const { answers: effective } = resolveLogic(survey, answers, opts);
  return survey.quotas.filter((q) => {
    try {
      return evaluateCondition(q.when, effective, undefined, opts);
    } catch {
      return false;
    }
  });
}

/** What a server tells a respondent about a quota that is full: only what the runner needs to act on it. */
export const refusalOf = (q: Quota): QuotaRefusal => ({ id: q.id, name: q.name, action: q.action, ...(q.page ? { page: q.page } : {}) });

/** The full quota in a server's refusal (`{ quota }` in the error body), if there is one. */
export function quotaRefusalOf(err: unknown): QuotaRefusal | null {
  const body = err && typeof err === "object" && "body" in err ? (err as { body: unknown }).body : null;
  const quota = body && typeof body === "object" && "quota" in body ? (body as { quota: unknown }).quota : null;
  return quota && typeof quota === "object" && typeof (quota as QuotaRefusal).id === "string" ? (quota as QuotaRefusal) : null;
}

/**
 * The quotas that are full for these answers, given the responses already completed. For storage that counts
 * itself (the in-memory and browser adapters); a server counts its own. `options` are the logic options of
 * `matchingQuotas`; each completed response brings its own hidden values (`meta.hidden`).
 */
export function fullQuotas(survey: Survey, answers: Answers, completed: readonly SurveyResponse[], options: LogicOptions = {}): QuotaRefusal[] {
  const mine = matchingQuotas(survey, answers, options);
  if (!mine.length) return [];
  const counts = new Map<string, number>();
  for (const r of completed) {
    if (r.status === "partial") continue;
    for (const quota of matchingQuotas(survey, r.answers, { ...options, hidden: hiddenOfResponse(r) })) counts.set(quota.id, (counts.get(quota.id) ?? 0) + 1);
  }
  return mine.filter((quota) => (counts.get(quota.id) ?? 0) >= quota.limit).map(refusalOf);
}

const hiddenOfResponse = (r: SurveyResponse): Record<string, string> => {
  const h = r.meta?.hidden;
  return h && typeof h === "object" ? (h as Record<string, string>) : {};
};
