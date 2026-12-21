/** What `GET /surveys/{id}/summary` returns, one response at a time (step 4.6). */
import type { Survey } from "@kvesto/schema";
import { storedFlags } from "./quality.js";
import { completionAccumulator, quizAccumulator, summaryAccumulator, type Accumulator, type FeedOrder } from "./summary-stream.js";
import type { ResultsSummary } from "./summary.js";

export interface ResultsAccumulatorOptions {
  /** The responses the question summary, `total` and the quiz scores are over. Default `complete`. The completion counts every response. */
  status?: "complete" | "partial" | "all";
  /** As for `summarizeResponses`. Default 5. */
  sampleSize?: number;
  locale?: string;
  /** The order the responses are added in. Default `oldest-first`. */
  order?: FeedOrder;
  /** Work out the quiz scores. Default: when the survey is a quiz (`settings.quiz`); otherwise `scores` is null. */
  quiz?: boolean;
}

/**
 * The results page's figures: each response goes to the question summary and the quiz scores when its status
 * matches, and to the completion figures, the count of flagged complete responses and the hidden field values always.
 * A server feeds it the responses as the reader may see them (masked).
 */
export function resultsAccumulator(survey: Survey, options: ResultsAccumulatorOptions = {}): Accumulator<ResultsSummary> {
  const status = options.status ?? "complete";
  const questions = summaryAccumulator(survey, { sampleSize: options.sampleSize ?? 5, locale: options.locale, order: options.order ?? "oldest-first" });
  const completion = completionAccumulator(survey, { locale: options.locale });
  const scores = (options.quiz ?? Boolean(survey.settings?.quiz)) ? quizAccumulator({ order: options.order ?? "oldest-first" }) : null;
  const hidden = new Map<string, Set<string>>();
  let total = 0;
  let flagged = 0;
  return {
    add(r) {
      for (const [name, value] of Object.entries((r.meta?.hidden ?? {}) as Record<string, unknown>)) {
        if (typeof value === "string") (hidden.get(name) ?? hidden.set(name, new Set()).get(name)!).add(value);
      }
      if (r.status !== "partial" && storedFlags(r).length) flagged++;
      completion.add(r);
      if (status !== "all" && (r.status ?? "complete") !== status) return;
      total++;
      questions.add(r);
      scores?.add(r);
    },
    result: () => ({
      total,
      questions: questions.result(),
      completion: completion.result(),
      scores: scores ? scores.result() : null,
      flagged,
      hidden: Object.fromEntries([...hidden].map(([name, values]) => [name, [...values].sort()])),
    }),
  };
}
