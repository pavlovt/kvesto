import { z } from "@hono/zod-openapi";
import { FileAnswerSchema, ResponseInputSchema, ResponseUpdateSchema, SurveyResponseSchema, SurveySchema } from "@kvesto/schema";

// Zod 4 copies methods onto each schema when it is created, so schemas that @kvesto/schema built before
// @hono/zod-openapi patched Zod (for example when an app imports `kvesto` before `@kvesto/server`) have no
// `.openapi` method of their own. Call the patched prototype method directly so import order never matters.
type OpenApiArgs = Parameters<z.ZodType["openapi"]>;
function named<T extends z.ZodType>(schema: T, ...args: OpenApiArgs): T {
  return (z.ZodType.prototype.openapi as (this: T, ...a: OpenApiArgs) => T).apply(schema, args);
}

// The same Zod schemas the core uses, registered as named OpenAPI components.
export const Survey = named(SurveySchema, "Survey", {
  description: "A survey definition in the Kvesto survey JSON format.",
});
export const ResponseInput = named(ResponseInputSchema, "ResponseInput", {
  description: "Answers submitted by a respondent, keyed by question id.",
});
export const SurveyResponse = named(SurveyResponseSchema, "SurveyResponse");
export const ResponseReplay = z
  .object({ id: z.string(), status: z.enum(["partial", "complete"]).optional(), createdAt: z.string() })
  .openapi("ResponseReplay", { description: "The answer to a retry with a known idempotency key: which response it is, without its answers." });
export const ResponseUpdate = named(ResponseUpdateSchema, "ResponseUpdate", {
  description: "More answers for a partial response, or its submission (status complete), with its resume token.",
});
export const ChoiceSourceParams = z.object({
  id: z.string().openapi({ param: { name: "id", in: "path" }, example: "customer-feedback" }),
  name: z.string().openapi({ param: { name: "name", in: "path" }, example: "cities" }),
});
export const ChoiceSourceRequest = z
  .object({ params: z.record(z.string(), z.unknown()).default({}).openapi({ description: "The answers of the question's `dependsOn` questions, by id" }) })
  .openapi("ChoiceSourceRequest");
export const ChoiceSourceChoices = z
  .array(z.object({ value: z.string(), label: z.string() }))
  .openapi("ChoiceSourceChoices", { description: "The choices a source gave, as `{ value, label }`" });
export const QuotaRefusalBody = z.object({ id: z.string(), name: z.string(), action: z.enum(["end", "skipToPage"]), page: z.string().optional() }).openapi("QuotaRefusal");
export const QuotaCheckRequest = z
  .object({
    answers: z.record(z.string(), z.unknown()).default({}).openapi({ description: "The answers so far" }),
    hidden: z.record(z.string().max(100), z.string().max(500)).optional().openapi({ description: "The respondent's hidden field values, for a quota on one" }),
  })
  .openapi("QuotaCheckRequest");
export const QuotaCheckResult = z.object({ full: z.array(QuotaRefusalBody) }).openapi("QuotaCheckResult", { description: "The quotas that are full for those answers" });
export const TargetingRequest = z
  .object({
    surveyIds: z.array(z.string().min(1).max(200)).min(1).max(50).openapi({ description: "The surveys to check (at most 50)" }),
    event: z.string().max(100).optional().openapi({ description: "The event the host app fired" }),
    url: z.string().max(2000).optional().openapi({ description: "The page's URL" }),
    segments: z.array(z.string().max(100)).max(50).optional().openapi({ description: "The user's segments" }),
    user: z.string().max(200).optional().openapi({ description: "The user's id, for sampling. Without one, a survey with a `sample` is left out" }),
  })
  .openapi("TargetingRequest");
export const TargetingResult = z
  .object({ show: z.array(z.string()).openapi({ description: "The ids of the surveys whose triggers match, that are open, and whose sample includes this user" }) })
  .openapi("TargetingResult");
export const QuotaProgress = z
  .object({
    items: z.array(z.object({ id: z.string(), name: z.string(), limit: z.number().int(), count: z.number().int(), full: z.boolean(), action: z.enum(["end", "skipToPage"]) })),
  })
  .openapi("QuotaProgress");
export const TestResponsesRequest = z
  .object({
    count: z.number().int().min(1).max(500).default(10),
    seed: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional().openapi({ description: "The same seed makes the same responses" }),
  })
  .openapi("TestResponsesRequest");
export const TestResponsesResult = z.object({ created: z.number().int(), ids: z.array(z.string()) }).openapi("TestResponsesResult");
export const DeleteTestQuery = z.object({
  test: z.literal("true").openapi({ param: { name: "test", in: "query", description: "Must be true: only test responses can be deleted this way" } }),
});
export const DeleteTestResult = z.object({ deleted: z.number().int() }).openapi("DeleteTestResult");
export const VersionParams = z.object({
  id: z.string().openapi({ param: { name: "id", in: "path" } }),
  version: z.coerce.number().int().min(1).openapi({ param: { name: "version", in: "path" } }),
});
export const PublishRequest = z.object({ note: z.string().max(300).optional() }).openapi("PublishRequest");
export const SurveyVersionInfo = z
  .object({ version: z.number().int(), createdAt: z.string(), note: z.string().optional() })
  .openapi("SurveyVersionInfo");
export const SurveyVersionList = z.array(SurveyVersionInfo).openapi("SurveyVersionList");
export const DraftQuery = z.object({
  draft: z.enum(["true"]).optional().openapi({ param: { name: "draft", in: "query", description: "The draft being edited, not the published version (needs the survey:write action)" } }),
});
export const ResumeRequest = z.object({ token: z.string().min(1).max(200) }).openapi("ResumeRequest");
export const FileAnswer = named(FileAnswerSchema, "FileAnswer", {
  description: "An uploaded file as it appears in an answer. Put it in the file question's answer array.",
});

export const FileUpload = z
  .object({
    questionId: z.string().min(1).openapi({ description: "Id of the file question", example: "attachment" }),
    file: z
      .custom<File>((v) => typeof File !== "undefined" && v instanceof File, { message: "Expected a file" })
      .openapi({ type: "string", format: "binary", description: "The file" }),
  })
  .openapi("FileUpload");

export const FileParams = z.object({
  id: z.string().openapi({ param: { name: "id", in: "path" }, example: "customer-feedback" }),
  fileId: z.string().openapi({ param: { name: "fileId", in: "path" } }),
});

export const SurveySummary = z
  .object({
    id: z.string(),
    title: z.string(),
    updatedAt: z.string().optional(),
    responseCount: z.number().int().optional(),
    publishedVersion: z.number().int().optional().openapi({ description: "The version respondents see. Left out until the survey is published." }),
    publishedAt: z.string().optional().openapi({ description: "When that version was published: a draft saved later has changes that are not published yet." }),
  })
  .openapi("SurveySummary");

export const SurveyList = z.object({ items: z.array(SurveySummary) }).openapi("SurveyList");

export const ResponseList = z
  .object({
    items: z.array(SurveyResponse),
    total: z.number().int(),
    limit: z.number().int(),
    offset: z.number().int(),
    /** Pass as `cursor` for the next page; absent on the last page. */
    nextCursor: z.string().optional(),
  })
  .openapi("ResponseList");

export const ErrorBody = z
  .object({
    error: z.string(),
    issues: z
      .array(z.object({ path: z.array(z.union([z.string(), z.number()])), message: z.string() }))
      .optional(),
    /** Why a survey takes no responses: "not-open", "closed", "full", "answered" or "sign-in". */
    reason: z.enum(["not-open", "closed", "full", "answered", "sign-in", "spam", "duplicate"]).optional(),
    /** The quota that is full, when that is why the response was refused (`reason` is then "full"). */
    quota: z.object({ id: z.string(), name: z.string(), action: z.enum(["end", "skipToPage"]), page: z.string().optional() }).optional(),
  })
  .openapi("Error");

export const SurveyIdParam = z.object({
  id: z.string().openapi({ param: { name: "id", in: "path" }, example: "customer-feedback" }),
});

export const Pagination = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(50).openapi({ param: { name: "limit", in: "query" } }),
  offset: z.coerce.number().int().min(0).default(0).openapi({ param: { name: "offset", in: "query" } }),
  /** Which responses: completed ones (default), partial ones, or all. */
  status: z.enum(["complete", "partial", "all"]).default("complete").openapi({ param: { name: "status", in: "query" } }),
  /** `name:value`, repeatable: keep responses whose hidden field has that value. */
  hidden: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .openapi({ param: { name: "hidden", in: "query", description: "name:value, repeatable" } }),
  /** `questionId:value`, repeatable: keep responses whose answer is exactly that value, or a list answer containing it (top-level questions). */
  answer: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .openapi({ param: { name: "answer", in: "query", description: "questionId:value, repeatable" } }),
  /** Created on or after this date or date-time (ISO 8601). */
  from: z.string().max(40).optional().openapi({ param: { name: "from", in: "query" } }),
  /** Created on or before this date (the whole day) or date-time. */
  to: z.string().max(40).optional().openapi({ param: { name: "to", in: "query" } }),
  /** Only the responses to this published version of the survey. */
  version: z.coerce.number().int().min(1).optional().openapi({ param: { name: "version", in: "query" } }),
  /** Test responses: left out (default), `include`d, or `only` them. */
  test: z.enum(["exclude", "include", "only"]).default("exclude").openapi({ param: { name: "test", in: "query" } }),
  /** Review status (M78): `new`, `in-review`, `approved`, `rejected` or one of the survey's own. `new` includes responses nobody has touched. */
  review: z.string().max(40).optional().openapi({ param: { name: "review", in: "query" } }),
  /** Only the responses assigned to this user (id or email). */
  assignee: z.string().max(200).optional().openapi({ param: { name: "assignee", in: "query" } }),
  /** Only the responses with this tag. */
  tag: z.string().max(40).optional().openapi({ param: { name: "tag", in: "query" } }),
  /** Quality flag (M79): `speeder`, `straightline`, `duplicate`, `lowEffort` or `attentionFailed`. */
  flag: z.enum(["speeder", "straightline", "duplicate", "lowEffort", "attentionFailed"]).optional().openapi({ param: { name: "flag", in: "query" } }),
  /** `true`: leave out every response with a quality flag. */
  unflagged: z.enum(["true", "false"]).optional().openapi({ param: { name: "unflagged", in: "query" } }),
  /** The `nextCursor` of the previous page: faster than `offset` for large surveys. */
  cursor: z.string().max(200).optional().openapi({ param: { name: "cursor", in: "query" } }),
});

/** The list filters, plus how to write choices. */
export const ExportQuery = Pagination.omit({ limit: true, offset: true, cursor: true }).extend({
  values: z
    .enum(["true", "false"])
    .default("false")
    .openapi({ param: { name: "values", in: "query", description: "true for choice values instead of labels" } }),
  /** The answers as submitted (`original`) or as corrected since (`current`, default; M78). */
  answers_as: z.enum(["current", "original"]).default("current").openapi({ param: { name: "answers_as", in: "query" } }),
});

/** The list filters, plus the locale of the texts in the summary. */
export const SummaryQuery = Pagination.omit({ limit: true, offset: true, cursor: true }).extend({
  locale: z.string().max(35).optional().openapi({ param: { name: "locale", in: "query" } }),
});

export const ResultsSummary = z
  .object({
    total: z.number().int().openapi({ description: "The responses summarized: those with the chosen `status`" }),
    questions: z.array(z.record(z.string(), z.unknown())).openapi({ description: "A QuestionSummary of @kvesto/core per question, in survey order" }),
    completion: z.object({
      started: z.number().int(),
      completed: z.number().int(),
      rate: z.number(),
      reached: z.array(z.object({ id: z.string(), title: z.string(), count: z.number().int() })),
    }),
    scores: z
      .object({
        n: z.number().int(),
        average: z.number(),
        passRate: z.number().nullable(),
        distribution: z.array(z.object({ score: z.number(), count: z.number().int() })),
      })
      .nullable(),
    flagged: z.number().int().openapi({ description: "Complete responses with a quality flag" }),
    hidden: z.record(z.string(), z.array(z.string())).openapi({ description: "The values seen for each hidden field" }),
  })
  .openapi("ResultsSummary");

export const WebhookInput = z
  .object({
    url: z.string().url().max(2000).openapi({ example: "https://example.com/hooks/kvesto" }),
    events: z.array(z.enum(["response.completed", "response.updated", "response.reviewed"])).min(1).default(["response.completed"]),
  })
  .openapi("WebhookInput");

export const Webhook = z
  .object({ id: z.string(), url: z.string(), events: z.array(z.string()), createdAt: z.string() })
  .openapi("Webhook");

export const CreatedWebhook = Webhook.extend({
  /** The signing secret. Shown only now: store it where the receiver can check signatures. */
  secret: z.string(),
}).openapi("CreatedWebhook");

export const WebhookList = z.object({ items: z.array(Webhook) }).openapi("WebhookList");

export const Delivery = z
  .object({
    id: z.string(),
    event: z.string(),
    status: z.enum(["pending", "succeeded", "failed"]),
    attempts: z.number().int(),
    lastStatusCode: z.number().int().nullable(),
    lastError: z.string().nullable(),
    nextAttemptAt: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("WebhookDelivery");

export const DeliveryList = z.object({ items: z.array(Delivery) }).openapi("WebhookDeliveryList");

export const WebhookParams = z.object({
  id: z.string().openapi({ param: { name: "id", in: "path" } }),
  webhookId: z.string().openapi({ param: { name: "webhookId", in: "path" } }),
});

export const ResponseParams = z.object({
  id: z.string().openapi({ param: { name: "id", in: "path" }, example: "customer-feedback" }),
  responseId: z.string().openapi({ param: { name: "responseId", in: "path" } }),
});
