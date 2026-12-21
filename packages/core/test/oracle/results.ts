// What `GET /surveys/{id}/summary` computed before step 4.6, from `packages/server/src/routes/results.ts`, without the
// masking and the paging (see `README.md` here). `responses` are oldest first, as after the route's `read.reverse()`.
import type { Survey, SurveyResponse } from "@kvesto/schema";
import { completionStats, quizScores, summarizeResponses, type ResultsSummary } from "./summary.js";
import { storedFlags } from "./quality.js";

export function resultsSummary(survey: Survey, responses: SurveyResponse[], status: "complete" | "partial" | "all", locale?: string, quiz = Boolean(survey.settings?.quiz)): ResultsSummary {
  const hidden = new Map<string, Set<string>>();
  let flagged = 0;
  // The route read the newest first.
  for (const r of [...responses].reverse()) {
    for (const [name, value] of Object.entries((r.meta?.hidden ?? {}) as Record<string, unknown>)) {
      if (typeof value === "string") (hidden.get(name) ?? hidden.set(name, new Set()).get(name)!).add(value);
    }
    if (r.status !== "partial" && storedFlags(r).length) flagged++;
  }
  const matching = status === "all" ? responses : responses.filter((r) => (r.status ?? "complete") === status);
  return {
    total: matching.length,
    questions: summarizeResponses(survey, matching, 5, locale),
    completion: completionStats(survey, responses, locale),
    scores: quiz ? quizScores(matching) : null,
    flagged,
    hidden: Object.fromEntries([...hidden].map(([name, values]) => [name, [...values].sort()])),
  };
}
