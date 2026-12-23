/** Response management (M78): statuses and approval steps, as plain functions of the survey and the review. */
import { evaluateCondition, personalKeys, type Survey, type SurveyResponse } from "@kvesto/core";
import type { ResponseReview } from "./repository.js";

export type WorkflowStep = NonNullable<NonNullable<Survey["settings"]>["workflow"]>[number];

export const BASE_STATUSES = ["new", "in-review", "approved", "rejected"] as const;

/** The statuses a survey's responses can have: the four standard ones and its own. */
export const reviewStatuses = (survey: Survey): string[] => [...BASE_STATUSES, ...(survey.settings?.reviewStatuses ?? [])];

/** A response nobody has handled yet. */
export const emptyReview = (responseId: string): ResponseReview => ({ responseId, status: "new", assignee: null, tags: [], notes: [], decisions: [], updatedAt: "" });

/**
 * The approval steps that apply to this response, in order (a step's `when` is checked against its answers). A `when`
 * that reads personal data is not checked and its step always applies: whether it waits is seen by people who may not
 * read those answers, and would tell them.
 */
export function applicableSteps(survey: Survey, response: SurveyResponse): WorkflowStep[] {
  const personal = personalKeys([survey], Array.isArray(response.piiKeys) ? response.piiKeys : []);
  return (survey.settings?.workflow ?? []).filter((s) => !s.when || personal.reads(s.when) || evaluateCondition(s.when, response.answers));
}

/** Which one of the workflow's steps of its name a step is (0 for the first): names need not be unique. */
export function stepNth(survey: Survey, step: WorkflowStep): number {
  const steps = survey.settings?.workflow ?? [];
  return steps.slice(0, steps.indexOf(step)).filter((s) => s.name === step.name).length;
}

/** The steps that apply to this response and have not approved it themselves, in order. */
function unapprovedSteps(survey: Survey, response: SurveyResponse, review: ResponseReview): WorkflowStep[] {
  const key = (name: string, nth: number) => JSON.stringify([name, nth]);
  // A decision without `nth` is for the first step of its name; stored before there was one, two steps of a name left
  // two such, so each takes the next one that is free.
  const approved = new Set<string>();
  for (const d of review.decisions.filter((d) => d.decision === "approve")) {
    let nth = d.nth ?? 0;
    if (d.nth === undefined) while (approved.has(key(d.step, nth))) nth++;
    approved.add(key(d.step, nth));
  }
  return applicableSteps(survey, response).filter((s) => !approved.has(key(s.name, stepNth(survey, s))));
}

/** The step waiting for a decision: the first that has not approved. None when finished, rejected or without a workflow. */
export function pendingStep(survey: Survey, response: SurveyResponse, review: ResponseReview): WorkflowStep | null {
  if (review.status === "new" || review.status === "rejected" || review.status === "approved") return null;
  if (review.decisions.some((d) => d.decision === "reject")) return null;
  return unapprovedSteps(survey, response, review)[0] ?? null;
}

/**
 * The review put back to `in-review` after the answers changed from `before` to `after`: it was approved and a step that
 * applies now has not approved it, or (with a status of the survey's own) the change brought in such a step. Null when
 * the status stays. A rejection stands, and a response nobody sent to review stays `new`.
 */
export function reopenedReview(survey: Survey, before: SurveyResponse, after: SurveyResponse, review: ResponseReview): ResponseReview | null {
  if (review.status === "new" || review.status === "rejected" || review.status === "in-review") return null;
  const waiting = unapprovedSteps(survey, after, review);
  const had = review.status === "approved" ? [] : unapprovedSteps(survey, before, review);
  return waiting.some((s) => !had.includes(s)) ? { ...review, status: "in-review", updatedAt: new Date().toISOString() } : null;
}
