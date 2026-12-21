import { completionAccumulator, feed, quizAccumulator, ratingMetricOfCounts, summaryAccumulator } from "./summary-stream.js";
import type { FileAnswer, Question, Survey, SurveyResponse } from "@kvesto/schema";

export interface MatrixRowSummary {
  value: string;
  label: string;
  answered: number;
  counts: { value: string; label: string; count: number }[];
}

/** One cell column of a grid row. */
export interface GridCellSummary {
  value: string;
  label: string;
  answered: number;
  /** Number columns. */
  average?: number;
  /** Dropdown and boolean columns. */
  counts?: { value: string; label: string; count: number }[];
}

export interface GridRowSummary {
  value: string;
  label: string;
  /** Responses (or items) with anything filled in this row. */
  answered: number;
  columns: GridCellSummary[];
}

export interface RankingSummary {
  value: string;
  label: string;
  /** Mean position, 1 = ranked first. */
  averageRank: number;
  /** How many respondents put this item first. */
  firstPlace: number;
}

/** The average share of a constant-sum question's total that an option got. */
export interface ShareSummary {
  value: string;
  label: string;
  /** Mean share over the answers (options left out count as 0). */
  average: number;
  /** The mean share as a percentage of the question's total. */
  percent: number;
}

/** A MaxDiff option's score: how often it was picked best and worst, out of the times it was shown. */
export interface MaxDiffSummary {
  value: string;
  label: string;
  shown: number;
  best: number;
  worst: number;
  /** `(best - worst) / shown`, from -1 to 1: the usual best-worst score. 0 when never shown. */
  score: number;
}

/** A panel around a summarized question. */
export interface PanelHeading {
  id: string;
  title?: string;
}

/** A standard score for a rating question with a `metric`. */
export interface MetricSummary {
  type: "nps" | "csat" | "ces" | "likert";
  /** NPS: -100 to 100. CSAT and Likert: the % in the top two points. CES: the average. */
  score: number;
  unit: "points" | "%" | "avg";
  /** The groups the score is made of, each as a share of the answers (0 to 100). */
  parts: { key: string; count: number; percent: number }[];
}

export interface QuestionSummary {
  question: Question;
  /** The panels the question sits in, outermost first (for group headings). Empty when it is not in a panel. */
  panels: PanelHeading[];
  /** For questions inside a repeating panel: that panel's id. Counts are then over all items, not responses. */
  repeat?: string;
  answered: number;
  /** For choice, dropdown, boolean and rating questions: count per option. */
  counts?: { value: string; label: string; count: number }[];
  /** For rating questions, and computed questions with numbers. */
  average?: number;
  /** For rating questions with a `metric`: the standard score. */
  metric?: MetricSummary;
  /** For text and comment questions: the most recent answers. */
  samples?: string[];
  /** For choice questions with an "Other": the most recent texts typed into it. */
  otherTexts?: string[];
  /** For matrix questions: column counts per row. */
  matrix?: MatrixRowSummary[];
  /** For grid questions: per row, a summary of each column. */
  grid?: GridRowSummary[];
  /** For ranking questions: items ordered by average rank, best first. */
  ranking?: RankingSummary[];
  /** For constant-sum questions: the average share of each option, largest first. */
  shares?: ShareSummary[];
  /** For MaxDiff questions: each option's best-worst score, highest first. */
  maxdiff?: MaxDiffSummary[];
  /** For file questions: the most recent files, and how many were uploaded in total. */
  files?: FileAnswer[];
  fileCount?: number;
}

/** Aggregate responses per question. Used by the dashboard; handy for custom reports too. */
export function summarizeResponses(survey: Survey, responses: SurveyResponse[], sampleSize = 5, locale?: string): QuestionSummary[] {
  return feed(summaryAccumulator(survey, { sampleSize, locale }), responses);
}

/** How many respondents got how far. */
export interface CompletionStats {
  /** Responses started: partial and complete. */
  started: number;
  completed: number;
  /** `completed / started`, 0 when nothing was started. */
  rate: number;
  /** Per question, in survey order: how many respondents got at least this far (answered it or anything after it) and could see it. */
  reached: { id: string; title: string; count: number }[];
}

/**
 * Completion rate and drop-off: where partial responses stopped. A response
 * counts as having reached a question when it answered that question or any
 * later one, and the question was shown to it: one that `visibleIf` (or a
 * hidden page or panel) kept from it is not reached, even when it finished.
 */
export function completionStats(survey: Survey, responses: SurveyResponse[], locale?: string): CompletionStats {
  return feed(completionAccumulator(survey, { locale }), responses);
}

/** The score of a metric from the numbers people gave. `nums` is not empty. */
export function ratingMetric(type: MetricSummary["type"], min: number, max: number, nums: number[]): MetricSummary {
  const counts = new Map<number, number>();
  let sum = 0;
  for (const v of nums) {
    counts.set(v, (counts.get(v) ?? 0) + 1);
    sum += v;
  }
  return ratingMetricOfCounts(type, min, max, counts, sum);
}

/** The quiz scores of the responses (M90): the average percent, the share that passed and how many got each score. */
export interface QuizScores {
  n: number;
  average: number;
  passRate: number | null;
  distribution: { score: number; count: number }[];
}

/** The scores of the responses that have one (`meta.quiz`, set by the server), or null when none has. */
export function quizScores(responses: SurveyResponse[]): QuizScores | null {
  return feed(quizAccumulator(), responses);
}

/** What the results page shows, worked out by the server (`GET /surveys/{id}/summary`). */
export interface ResultsSummary {
  /** The responses summarized: those with the chosen `status`. */
  total: number;
  questions: QuestionSummary[];
  completion: CompletionStats;
  scores: QuizScores | null;
  /** Complete responses with a quality flag. */
  flagged: number;
  /** The values seen for each hidden field. */
  hidden: Record<string, string[]>;
}
