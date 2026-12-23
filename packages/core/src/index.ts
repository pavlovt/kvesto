import "./locales/index.js";
export * from "./runner.js";
export { z, surveyJsonSchema, SURVEY_JSON_SCHEMA_URL } from "@kvesto/schema";
export {
  translationTable,
  setTranslations,
  markReviewed,
  addLocale,
  exportTranslations,
  importTranslations,
  parseTranslations,
  translateSurvey,
  samePlaceholders,
  type TranslationRow,
  type TranslationResult,
  type TranslationFormat,
  type TranslateFn,
} from "./translations.js";
export { completionStats, type CompletionStats, quizScores, type QuizScores, type ResultsSummary, summarizeResponses, type QuestionSummary, type MetricSummary, ratingMetric, type PanelHeading, type MatrixRowSummary, type GridRowSummary, type GridCellSummary, type RankingSummary, type ShareSummary, type MaxDiffSummary } from "./summary.js";
export { completionAccumulator, OrderedSum, quizAccumulator, ratingMetricOfCounts, summaryAccumulator, type Accumulator, type FeedOrder, type SummaryAccumulatorOptions } from "./summary-stream.js";
export { resultsAccumulator, type ResultsAccumulatorOptions } from "./results-stream.js";
export { filterResponses, responseMatcher, responseMatches, responseColumns, responseRow, type ResponseColumn, type ResponseFilter } from "./table.js";
export { columnShape, columnShapeAccumulator, columnShapeKeys, csvWriter, exportTable, responsesToCsv, safeCell, type ExportOptions } from "./export.js";
export { answerSchema, answersJsonSchema, surveyFromJsonSchema } from "./json-schema-interop.js";
export { mapAnswerPaths, maskAnswers, maskResponse, MASKED, personalKeys, piiPaths, piiQuestions, scoringReadsPersonal, withoutPersonalAnswers, type PersonalData } from "./privacy.js";
export { answerFacts, fileUrlsIn, mapAnswersAt, mapFileAnswers, type AnswerFacts, type StoredFileAnswer } from "./answer-facts.js";

export { generateResponses, type GenerateOptions } from "./generate.js";
export { diffSurveys, type ElementChange, type SurveyDiff } from "./diff.js";
export {
  crossTab,
  crossTabAccumulator,
  crossTabQuestions,
  chiSquareP,
  normalCdf,
  twoSidedP,
  timingSummary,
  timingAccumulator,
  timingsOf,
  totalSeconds,
  funnel,
  funnelAccumulator,
  metricTrend,
  trendAccumulator,
  type CrossTab,
  type CrossTabCell,
  type CrossTabOptions,
  type Category,
  type TimingSummary,
  type FunnelStep,
  type TrendPeriod,
  type TrendPoint,
} from "./crosstab.js";
export { STOP_WORDS, tokenize, textFrequencies, textQuestions, textAnswers, analyzeOpenText, type TermCount, type TextFrequencies, type TextFrequencyOptions, type TextAnalysis, type AnalyzeText } from "./text-analysis.js";
export { qualityFlags, qualityReport, qualityRecount, medianSeconds, isSpeeder, isStraightlining, isLowEffort, failedAttention, answersFingerprint, storedFlags, QUALITY_FLAGS, type QualityFlag, type QualityResult, type QualityContext, type QualityRecount, type QualityRecountOptions, type QualityPass } from "./quality.js";
export { buildReport, reportAccumulator, reportPersonalData, reportQuestions, DEFAULT_REPORT_MINIMUM, type Report, type ReportConfig, type ReportPersonalData, type ReportQuestion } from "./report.js";
export { lintSurvey,type LintIssue, type LintOptions, type LintRule } from "./lint.js";
export { getTemplate, surveyTemplates, type SurveyTemplate } from "./templates.js";
export { libraryElement, type LibraryItem, type LibraryStorage } from "./library.js";
export type { SurveyVersionInfo, VersionStorage } from "./versions.js";
export {
  applyOps,
  diffSurvey,
  MAX_LIVE_OPS,
  type CommentStorage,
  type LiveChange,
  type OpContainer,
  type SequencedChange,
  type SurveyComment,
  type SurveyOp,
  type SyncAdapter,
} from "./collab.js";
