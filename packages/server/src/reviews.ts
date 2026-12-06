/** Response management (M78): statuses and approval steps, as plain functions of the survey and the review. */
import { evaluateCondition, type Survey, type SurveyResponse } from "@kvesto/core";
import type { ResponseReview } from "./repository.js";

export type WorkflowStep = NonNullable<NonNullable<Survey["settings"]>["workflow"]>[number];

export const BASE_STATUSES = ["new", "in-review", "approved", "rejected"] as const;

/** The statuses a survey's responses can have: the four standard ones and its own. */
export const reviewStatuses = (survey: Survey): string[] => [...BASE_STATUSES, ...(survey.settings?.reviewStatuses ?? [])];

/** A response nobody has handled yet. */
export const emptyReview = (responseId: string): ResponseReview => ({ responseId, status: "new", assignee: null, tags: [], notes: [], decisions: [], updatedAt: "" });

/** The approval steps that apply to this response, in order (a step's `when` is checked against its answers). */
export function applicableSteps(survey: Survey, response: SurveyResponse): WorkflowStep[] {
  return (survey.settings?.workflow ?? []).filter((s) => !s.when || evaluateCondition(s.when, response.answers));
}

/** The step waiting for a decision: the one after the approvals so far. None when finished, rejected or without a workflow. */
export function pendingStep(survey: Survey, response: SurveyResponse, review: ResponseReview): WorkflowStep | null {
  if (review.status === "new" || review.status === "rejected" || review.status === "approved") return null;
  if (review.decisions.some((d) => d.decision === "reject")) return null;
  const approved = review.decisions.filter((d) => d.decision === "approve").length;
  return applicableSteps(survey, response)[approved] ?? null;
}
