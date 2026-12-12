export * from "@kvesto/schema";
export { SurveyModel, createSurvey, loadSurvey, collectHidden } from "./model.js";
export type { ChoiceSource, HostAction, HostActionContext, CompletionResult, CreateSurveyOptions, Listener, Step, SurveyState } from "./model.js";
export {
  validateAnswer,
  validateAnswers,
  defaultAnswer,
  validateRepeat,
  validationTargets,
  itemKey,
  itemKeyOf,
  type ItemPath,
  validateFile,
  fileMatchesAccept,
  formatBytes,
  type AnswerIssue,
  type ValidateOptions,
} from "./validate.js";
export { runValidators, type CustomValidatorFn, type CustomValidatorContext, type CustomValidators } from "./validators.js";
export { evaluateCondition, resolveLogic, isEmptyAnswer, repeatItems, type SurveyLogic, type ItemLogic, type LogicOptions } from "./logic.js";
export {
  BUILTIN_FUNCTIONS,
  ExpressionEvaluationError,
  compileExpression,
  evaluateExpression,
  evaluateExpressionCondition,
  evaluateNode,
  isEmptyValue,
  isTruthy,
  surveyExpressions,
  surveyVariables,
  toAnswerValue,
  toNumber,
  unknownFunctions,
  type EvaluateOptions,
  type ExpressionFunction,
  type ExpressionFunctions,
} from "./expression.js";
export { MAX_POSITIONS, formatLocation, locationFeature, validateBarcode, validateLocation, type MapAdapter, type ScanResult } from "./location.js";
export { downsizeImage, fileToDataUrl, type ImageTools, isFileUrl } from "./files.js";
export { pipeText, formatAnswer, formatComputed, type PipeOptions } from "./piping.js";
export { scoreQuestion, scoreSurvey, type QuestionScore, type SurveyScore } from "./scoring.js";
export { THEME_PRESETS, THEME_VARIABLES, applyTheme, themePreset, themeToCss, themeVariables, type Theme, type ThemePreset } from "./theme.js";
export {
  addLocalePack,
  detectLocale,
  labelsFor,
  message,
  BUILTIN_LOCALES,
  ENGLISH_LABELS,
  ENGLISH_MESSAGES,
  isRtlLocale,
  type Labels,
  type LocalePack,
  type MessageKey,
  type Messages,
} from "./i18n.js";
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
export { parseMarkdown, parseInline, isSafeHref, type MarkdownBlock, type MarkdownInline } from "./markdown.js";
export {
  registerQuestionType,
  unregisterQuestionType,
  questionType,
  registeredQuestionTypes,
  checkQuestionTypes,
  type QuestionTypeDefinition,
  type QuestionRenderContext,
  type QuestionTypeView,
  type CustomSummary,
} from "./question-types.js";
export { completionStats, type CompletionStats, summarizeResponses, type QuestionSummary, type MetricSummary, ratingMetric, type PanelHeading, type MatrixRowSummary, type GridRowSummary, type GridCellSummary, type RankingSummary, type ShareSummary, type MaxDiffSummary } from "./summary.js";
export type { ProgressDraft, SurveyStorage, SurveySummary } from "./storage.js";
export { memoryStorage } from "./adapters/memory.js";
export { localStorageStorage, type LocalStorageOptions } from "./adapters/local-storage.js";
export { offlineQueue, type OfflineQueue, type OfflineQueueOptions, type QueuedResponse } from "./adapters/offline.js";
export { httpChoiceSource, httpStorage, HttpStorageError, type HttpStorageOptions } from "./adapters/http.js";
export { renderSurvey, mountSurvey, type RenderOptions, type RenderedSurvey } from "./render.js";
export { applyClassMap, type ClassMap } from "./classes.js";
export { maxdiffDesign } from "./maxdiff.js";
export type { RecorderHooks } from "./render-recording.js";
export { defineSurveyElement, type SurveyElementOptions } from "./element.js";
export { filterResponses, responseColumns, responseRow, type ResponseColumn, type ResponseFilter } from "./table.js";
export { exportTable, responsesToCsv, safeCell, type ExportOptions } from "./export.js";
export { answerSchema, answersJsonSchema, surveyFromJsonSchema } from "./json-schema-interop.js";
export { fullQuotas, matchingQuotas, quotaRefusalOf, refusalOf, type QuotaRefusal } from "./quotas.js";
export {
  wildcardMatch,
  matchesTrigger,
  matchesAnyTrigger,
  inSample,
  canShow,
  type Targeting,
  type TargetingTrigger,
  type TargetingContext,
  type ShowHistory,
} from "./targeting.js";
export { surveyAvailability, closedReasonOf, type AvailabilityContext, type ClosedReason } from "./availability.js";
export { maskAnswers, maskResponse, MASKED, piiQuestions } from "./privacy.js";

export { SEED_PATTERN, hasRandomGroups, hasRandomization, newSeed, randomizeSurvey } from "./random.js";
export { estimateMinutes, estimateSeconds, pickEndScreen, redirectUrl } from "./screens.js";
export { applyPattern, matchesPattern, maskPattern, patternLength, typedNumber, formatNumber, currencySymbol, fitsDecimals } from "./mask.js";
export { answerLines, reviewPages, type ReviewEntry, type ReviewLabels, type ReviewPage } from "./review.js";
export { generateResponses, type GenerateOptions } from "./generate.js";
export { defineSurvey, type InferAnswers, type TypedSurveyShape } from "./typed.js";
export { diffSurveys, type ElementChange, type SurveyDiff } from "./diff.js";
export {
  crossTab,
  crossTabQuestions,
  chiSquareP,
  normalCdf,
  twoSidedP,
  timingSummary,
  timingsOf,
  totalSeconds,
  funnel,
  metricTrend,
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
export { qualityFlags, qualityReport, medianSeconds, isSpeeder, isStraightlining, isLowEffort, failedAttention, answersFingerprint, storedFlags, QUALITY_FLAGS, type QualityFlag, type QualityResult, type QualityContext } from "./quality.js";
export { buildReport, reportQuestions, DEFAULT_REPORT_MINIMUM, type Report, type ReportConfig, type ReportQuestion } from "./report.js";
export { lintSurvey,type LintIssue, type LintOptions, type LintRule } from "./lint.js";
export { getTemplate, surveyTemplates, type SurveyTemplate } from "./templates.js";
export { libraryElement, type LibraryItem, type LibraryStorage } from "./library.js";
