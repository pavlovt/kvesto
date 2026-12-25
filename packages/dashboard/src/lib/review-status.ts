import type { Survey } from "@kvesto/core";
import type { Translate } from "./labels.js";

const BASE = ["new", "in-review", "approved", "rejected"] as const;

/** The review statuses of a survey: the four every survey has, then its own. */
export const reviewStatusesOf = (survey: Survey | null | undefined): string[] => [...BASE, ...(survey?.settings?.reviewStatuses ?? [])];

/** The name of a review status to show. A survey's own status has no text but its id. */
export function reviewStatusName(t: Translate, status: string): string {
  const base = BASE.find((s) => s === status);
  return base ? t(`review.status.${base}`) : status;
}
