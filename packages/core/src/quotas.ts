/**
 * Quotas (M46): which of a survey's quotas a set of answers falls in, and what a server tells a respondent whose
 * quota is full. The counting itself is the server's job; this has no backend.
 */
import type { Answers, Quota, Survey, SurveyResponse } from "@kvesto/schema";
import { evaluateCondition, resolveLogic } from "./logic.js";

/** A full quota, as the server reports it to a respondent (no counts). */
export interface QuotaRefusal {
  id: string;
  name: string;
  action: Quota["action"];
  /** For `skipToPage`: the page to go to. */
  page?: string;
}

/** The quotas the answers (as given, with answers to hidden questions dropped) fall in. */
export function matchingQuotas(survey: Survey, answers: Answers): Quota[] {
  if (!survey.quotas?.length) return [];
  const { answers: effective } = resolveLogic(survey, answers);
  return survey.quotas.filter((q) => {
    try {
      return evaluateCondition(q.when, effective);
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
 * itself (the in-memory and browser adapters); a server counts its own.
 */
export function fullQuotas(survey: Survey, answers: Answers, completed: readonly SurveyResponse[]): QuotaRefusal[] {
  const mine = matchingQuotas(survey, answers);
  if (!mine.length) return [];
  const counts = new Map<string, number>();
  for (const r of completed) {
    if (r.status === "partial") continue;
    for (const quota of matchingQuotas(survey, r.answers)) counts.set(quota.id, (counts.get(quota.id) ?? 0) + 1);
  }
  return mine.filter((quota) => (counts.get(quota.id) ?? 0) >= quota.limit).map(refusalOf);
}
