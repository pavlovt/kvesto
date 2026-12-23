import { createRoute, z } from "@hono/zod-openapi";
import { MAX_LIVE_OPS } from "@kvesto/core";
import { ConditionSchema } from "@kvesto/schema";
import { HOSTED_LOCALES } from "./hosted.js";
import {
  DeleteTestQuery,
  DeleteTestResult,
  TestResponsesRequest,
  TestResponsesResult,
  ChoiceSourceChoices,
  QuotaCheckRequest,
  TargetingRequest,
  TargetingResult,
  QuotaCheckResult,
  QuotaProgress,
  DraftQuery,
  PublishRequest,
  SurveyVersionInfo,
  SurveyVersionList,
  VersionParams,
  ChoiceSourceParams,
  ChoiceSourceRequest,
  ErrorBody,
  FileAnswer,
  FileParams,
  FileUpload,
  ExportQuery,
  ResultsSummary,
  SummaryQuery,
  CreatedWebhook,
  DeliveryList,
  WebhookInput,
  WebhookList,
  WebhookParams,
  Pagination,
  ResponseInput,
  ResponseList,
  ResponseParams,
  ResponseUpdate,
  ResumeRequest,
  Survey,
  SurveyIdParam,
  SurveyList,
  ResponseReplay,
  SurveyResponse,
} from "./openapi-schemas.js";

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  content: { "application/json": { schema } },
  description,
});
const error = (description: string) => json(ErrorBody, description);

/**
 * Marks an operation that needs an API key under the default `apiKeyAuth` policy.
 * Respondent operations (read a survey, submit, upload, download a file) stay public.
 */
const admin: { security: Record<string, string[]>[] } = { security: [{ bearerAuth: [] }] };
const refused = {
  401: error("Missing or invalid API key"),
  403: error("Not allowed"),
};

export const health = createRoute({
  method: "get",
  path: "/health",
  tags: ["System"],
  summary: "Health check",
  responses: { 200: json(z.object({ status: z.literal("ok") }), "Service is up") },
});

export const ready = createRoute({
  method: "get",
  path: "/health/ready",
  tags: ["System"],
  summary: "Readiness check: the database answers",
  description: "For a load balancer or an orchestrator: 503 while the database can't be reached, so no traffic is sent here.",
  responses: { 200: json(z.object({ status: z.literal("ok") }), "Ready for requests"), 503: error("The database does not answer") },
});

export const metrics = createRoute({
  method: "get",
  path: "/metrics",
  tags: ["System"],
  summary: "Counters in the Prometheus text format",
  description:
    "Responses by status class, refusals with 429, webhook deliveries waiting and given up on, uptime. Counted in " +
    "this process since it started (per instance). Needs `audit:read`, like the audit log.",
  ...admin,
  responses: { 200: { content: { "text/plain": { schema: z.string() } }, description: "Prometheus text format 0.0.4" }, ...refused },
});

export const capabilities = createRoute({
  method: "get",
  path: "/capabilities",
  ...admin,
  tags: ["System"],
  summary: "What this server can do beyond storing surveys",
  description:
    "Which optional services are wired in: a CAPTCHA check (`challenge`), email (`mail`: notifications and the autoresponder) " +
    "and the sending of reminders and invitations (`messages`). The editor greys out the settings that would not work.",
  responses: { ...refused, 200: json(z.object({ challenge: z.boolean(), mail: z.boolean(), messages: z.boolean() }), "The services this server has") },
});

export const listSurveys = createRoute({
  method: "get",
  path: "/surveys",
  ...admin,
  tags: ["Surveys"],
  summary: "List surveys",
  responses: {
    ...refused,
    200: json(SurveyList, "Survey summaries, most recently updated first") },
});

export const createSurvey = createRoute({
  method: "post",
  path: "/surveys",
  ...admin,
  tags: ["Surveys"],
  summary: "Create a survey",
  request: { body: { ...json(Survey, "Survey definition"), required: true } },
  responses: {
    ...refused,
    201: json(Survey, "Created"),
    400: error("Invalid survey JSON"),
    409: error("A survey with this id already exists"),
  },
});

export const getSurvey = createRoute({
  method: "get",
  path: "/surveys/{id}",
  tags: ["Surveys"],
  summary: "Get a survey definition",
  description:
    "What respondents see: the published version once there is one. `?draft=true` gives the draft (for editors), with " +
    "`X-Kvesto-Live-Seq`: where the live channel is (`<epoch>:<seq>`, the last live change it holds), to listen from with `GET /surveys/{id}/live?since=`.",
  request: { params: SurveyIdParam, query: DraftQuery },
  responses: { 200: json(Survey, "The survey"), 403: error("Drafts are for editors"), 404: error("Not found") },
});

export const publishSurvey = createRoute({
  method: "post",
  path: "/surveys/{id}/publish",
  ...admin,
  tags: ["Versions"],
  summary: "Publish the draft as a new version",
  description:
    "Freezes the draft as the next version and makes it what respondents see. A version never changes afterwards; " +
    "each response records the version it answered. Editing the survey (PUT) changes only the draft.",
  request: { params: SurveyIdParam, body: { ...json(PublishRequest, "An optional note"), required: false } },
  responses: { 201: json(SurveyVersionInfo, "The new version"), 404: error("Not found"), 501: error("This repository does not keep versions") },
});

export const listVersions = createRoute({
  method: "get",
  path: "/surveys/{id}/versions",
  ...admin,
  tags: ["Versions"],
  summary: "List the published versions, newest first",
  request: { params: SurveyIdParam },
  responses: { 200: json(SurveyVersionList, "The versions"), 404: error("Not found"), 501: error("This repository does not keep versions") },
});

export const getVersion = createRoute({
  method: "get",
  path: "/surveys/{id}/versions/{version}",
  ...admin,
  tags: ["Versions"],
  summary: "One published version, as it was",
  request: { params: VersionParams },
  responses: { 200: json(Survey, "The survey as published"), 404: error("Not found"), 501: error("This repository does not keep versions") },
});

export const rollbackSurvey = createRoute({
  method: "post",
  path: "/surveys/{id}/versions/{version}/rollback",
  ...admin,
  tags: ["Versions"],
  summary: "Go back to an earlier version",
  description: "Copies that version into the draft and publishes it as a new version, so history is never rewritten.",
  request: { params: VersionParams },
  responses: { 201: json(SurveyVersionInfo, "The new version"), 404: error("Not found"), 501: error("This repository does not keep versions") },
});

export const putSurvey = createRoute({
  method: "put",
  path: "/surveys/{id}",
  ...admin,
  tags: ["Surveys"],
  summary: "Create or replace a survey",
  request: { params: SurveyIdParam, body: { ...json(Survey, "Survey definition"), required: true } },
  responses: {
    ...refused,
    200: json(Survey, "Saved"),
    400: error("Invalid survey JSON, or the body id does not match the path"),
  },
});

export const deleteSurvey = createRoute({
  method: "delete",
  path: "/surveys/{id}",
  ...admin,
  tags: ["Surveys"],
  summary: "Delete a survey and its responses",
  request: { params: SurveyIdParam },
  responses: {
    ...refused, 204: { description: "Deleted" }, 404: error("Not found") },
});

export const submitResponse = createRoute({
  method: "post",
  path: "/surveys/{id}/responses",
  tags: ["Responses"],
  summary: "Submit a response",
  description:
    "Answers are validated against the survey's questions with the same rules the core runtime uses. " +
    'With `status: "partial"` the answers are saved as progress (nothing is required yet) and the reply carries a ' +
    "`resumeToken` to update, complete or resume them. The survey's availability settings are enforced: " +
    "`opensAt`/`closesAt` (403), `maxResponses` and `oneResponsePer` (409), `requireRespondent` (401); the error's " +
    "`reason` says which. For `oneResponsePer: \"browser\"` send `meta.browserId` (the runner does). " +
    "`meta.idempotencyKey` (8 to 100 letters, digits, `-` or `_`) makes a retry safe: a second submission with the same " +
    "key stores nothing and returns the stored response's `id`, `status` and `createdAt` (no answers) with status 200.",
  request: { params: SurveyIdParam, body: { ...json(ResponseInput, "Answers"), required: true } },
  responses: {
    200: json(ResponseReplay, "The response stored earlier for this idempotency key: `id`, `status` and `createdAt` only, not its answers"),
    201: json(SurveyResponse, "Stored response"),
    400: error("Answers do not match the survey"),
    401: error("The survey needs an identified respondent"),
    403: error("The survey is not open"),
    404: error("Survey not found"),
    409: error("The survey is full, a quota is full (`quota` says which), this respondent answered already, or the same answers were just sent"),
    413: error("The response's files are over the response quota"),
    429: error("Too many requests (see Retry-After)"),
  },
});

export const updateResponse = createRoute({
  method: "patch",
  path: "/surveys/{id}/responses/{responseId}",
  tags: ["Responses"],
  summary: "Update or complete a partial response",
  description: "Needs the response's resume token. A completed response can't be changed.",
  request: { params: ResponseParams, body: { ...json(ResponseUpdate, "New answers and the resume token"), required: true } },
  responses: {
    200: json(SurveyResponse, "Updated response"),
    400: error("Answers do not match the survey"),
    401: error("The survey needs an identified respondent"),
    403: error("Wrong resume token, or the survey is not open"),
    404: error("Response not found"),
    409: error("The response is already complete, or the survey is full"),
    413: error("The response's files are over the response quota"),
    429: error("Too many requests (see Retry-After)"),
  },
});

export const releaseScore = createRoute({
  method: "post",
  path: "/surveys/{id}/responses/{responseId}/release",
  ...admin,
  tags: ["Responses"],
  summary: "Release a quiz score kept back for review",
  request: { params: ResponseParams },
  responses: {
    ...refused,
    200: json(SurveyResponse, "The response, with its score released"),
    404: error("Response not found"),
    409: error("Not a quiz response"),
  },
});

export const resumeResponse = createRoute({
  method: "post",
  path: "/surveys/{id}/responses/{responseId}/resume",
  tags: ["Responses"],
  summary: "Load a partial response to continue it",
  description: "The resume token goes in the body, never in the URL, so it doesn't end up in logs.",
  request: { params: ResponseParams, body: { ...json(ResumeRequest, "The resume token"), required: true } },
  responses: {
    200: json(SurveyResponse, "The partial response"),
    403: error("Wrong resume token"),
    404: error("Response not found"),
    409: error("The response is already complete"),
  },
});

export const choiceSource = createRoute({
  method: "post",
  path: "/surveys/{id}/choice-sources/{name}",
  tags: ["Surveys"],
  summary: "Get the choices of a remote source",
  description:
    "For a question with `choicesFrom: { source }`. The server calls the URL it was configured with for that name " +
    "(`createApp({ choiceSources })`), never one the request names, checks it is not a private address, and caches the " +
    "answer. Only sources a question of the survey uses can be asked for.",
  request: { params: ChoiceSourceParams, body: { ...json(ChoiceSourceRequest, "The parameters"), required: true } },
  responses: {
    200: json(ChoiceSourceChoices, "The choices"),
    400: error("A parameter the source needs is missing"),
    404: error("No such survey, or the survey has no question using this source"),
    502: error("The source could not be reached, was refused, or answered with something unusable"),
  },
});

export const quotaCheck = createRoute({
  method: "post",
  path: "/surveys/{id}/quota-check",
  tags: ["Surveys"],
  summary: "Which quotas are full for these answers",
  description:
    "For a survey with `quotas`. The runner asks when the respondent leaves a page, so it can end them or skip them " +
    "ahead. It says only which quotas are full, never how many responses there are. Submitting is checked again, " +
    "atomically, whatever this said.",
  request: { params: SurveyIdParam, body: { ...json(QuotaCheckRequest, "The answers so far"), required: true } },
  responses: { 200: json(QuotaCheckResult, "The full quotas that these answers fall in"), 404: error("Survey not found"), 429: error("Too many requests (see Retry-After)") },
});

export const targeting = createRoute({
  method: "post",
  path: "/targeting",
  tags: ["Surveys"],
  summary: "Which surveys to show now (in-app targeting)",
  description:
    "For `@kvesto/intercept` when it keeps its rules on the server. Of the surveys asked about, returns those with " +
    "`settings.targeting` whose triggers match the event, URL and segments, that are open, and whose `sample` " +
    "includes the user. How often a user has seen a survey is kept on their device and checked there. Surveys that " +
    "don't exist or have no targeting are left out without saying which.",
  request: { body: { ...json(TargetingRequest, "What happened in the host app"), required: true } },
  responses: { 200: json(TargetingResult, "The surveys to show"), 429: error("Too many requests (see Retry-After)") },
});

export const quotaProgress = createRoute({
  method: "get",
  path: "/surveys/{id}/quotas",
  ...admin,
  tags: ["Surveys"],
  summary: "How full each quota is",
  description: "The survey's quotas with the completed responses counted towards each. Test responses are not counted.",
  request: { params: SurveyIdParam },
  responses: { 200: json(QuotaProgress, "One entry per quota"), 404: error("Survey not found"), ...refused },
});

export const createTestResponses = createRoute({
  method: "post",
  path: "/surveys/{id}/test-responses",
  ...admin,
  tags: ["Responses"],
  summary: "Fill the survey with test responses",
  description:
    "Makes random responses that follow the survey's logic and rules and stores them with `meta.test: true`. " +
    "Test responses are left out of lists, exports, summaries, response limits and webhooks unless asked for with `test=include`.",
  request: { params: SurveyIdParam, body: { ...json(TestResponsesRequest, "How many"), required: true } },
  responses: {
    201: json(TestResponsesResult, "The stored test responses"),
    404: error("Survey not found"),
  },
});

export const deleteTestResponses = createRoute({
  method: "delete",
  path: "/surveys/{id}/responses",
  ...admin,
  tags: ["Responses"],
  summary: "Delete all test responses",
  description: "Only test responses are removed; real ones are left alone. `test=true` is required.",
  request: { params: SurveyIdParam, query: DeleteTestQuery },
  responses: {
    200: json(DeleteTestResult, "How many were deleted"),
    404: error("Survey not found"),
  },
});

export const listResponses = createRoute({
  method: "get",
  path: "/surveys/{id}/responses",
  ...admin,
  tags: ["Responses"],
  summary: "List responses",
  request: { params: SurveyIdParam, query: Pagination },
  responses: {
    ...refused,
    200: json(ResponseList, "Responses, newest first"),
    400: error("Invalid cursor"),
    404: error("Survey not found"),
  },
});

export const exportResponses = createRoute({
  method: "get",
  path: "/surveys/{id}/responses.csv",
  ...admin,
  tags: ["Responses"],
  summary: "Export responses as CSV",
  description:
    "Every matching response (same filters as the list), one column per answer part, then hidden fields. " +
    "Labels by default; `values=true` for choice values. Cells that would run as spreadsheet formulas are defused.",
  request: { params: SurveyIdParam, query: ExportQuery },
  responses: {
    ...refused,
    200: { content: { "text/csv": { schema: z.string() } }, description: "CSV (UTF-8 with a byte order mark)" },
    404: error("Survey not found"),
  },
});

export const responseSummary = createRoute({
  method: "get",
  path: "/surveys/{id}/summary",
  ...admin,
  tags: ["Responses"],
  summary: "Summarize the responses",
  description:
    "What the dashboard shows, worked out by the server over every matching response (same filters as the list): " +
    "a summary per question, completion and drop-off, quiz scores, the quality-flagged count and the hidden-field values. " +
    "`status` picks the responses summarized; the completion figures count every status within the other filters. " +
    "Personal (`pii`) answers are masked as in the list, and `samples` are the latest answers.",
  request: { params: SurveyIdParam, query: SummaryQuery },
  responses: {
    ...refused,
    200: json(ResultsSummary, "The summary"),
    404: error("Survey not found"),
  },
});

const ACTIONS = z.enum([
  "survey:list", "survey:read", "survey:write", "response:create", "response:read", "response:read-pii",
  "response:delete", "file:upload", "file:read", "webhook:manage", "token:manage", "audit:read",
  "workspace:manage", "workspace:list", "workspace:create", "user:manage", "report:manage", "response:review", "response:edit",
]);
export const ApiToken = z
  .object({
    id: z.string(),
    name: z.string(),
    actions: z.array(ACTIONS),
    surveyIds: z.array(z.string()).nullable(),
    expiresAt: z.string().nullable(),
    createdAt: z.string(),
    lastUsedAt: z.string().nullable(),
    revokedAt: z.string().nullable(),
    userId: z.string().nullable().optional(),
    workspaceId: z.string().nullable().optional(),
  })
  .openapi("ApiToken");
const NewApiToken = z
  .object({
    name: z.string().min(1).max(100),
    /** A role's actions ("owner", "editor", "analyst", "viewer"), or `actions` for a custom set. */
    role: z.enum(["owner", "editor", "analyst", "viewer"]).optional(),
    actions: z.array(ACTIONS).min(1).optional(),
    surveyIds: z.array(z.string().min(1).max(128)).max(1000).optional(),
    /** Days until the token stops working. Default 90; 0 for never. */
    expiresInDays: z.number().int().min(0).max(3650).optional(),
  })
  .openapi("NewApiToken");
const notStored = error("This repository doesn't store tokens");

export const createToken = createRoute({
  method: "post",
  path: "/tokens",
  tags: ["Tokens"],
  summary: "Create a scoped API token",
  description:
    "The token is in this reply only; the server keeps a hash of it. A token made by a signed-in person belongs to them: it works only while they are enabled, " +
    "and never does more than their role (in the token's workspace, or their site role for a token outside any workspace) allows now.",
  ...admin,
  request: { body: { ...json(NewApiToken, "The token's name, role or actions, surveys and expiry"), required: true } },
  responses: { 201: json(ApiToken.extend({ token: z.string() }), "The token, shown once"), 501: notStored, ...refused },
});

export const listTokens = createRoute({
  method: "get",
  path: "/tokens",
  tags: ["Tokens"],
  summary: "List API tokens (never the tokens themselves)",
  ...admin,
  responses: { 200: json(z.object({ items: z.array(ApiToken) }), "Tokens, newest first"), 501: notStored, ...refused },
});

export const revokeToken = createRoute({
  method: "delete",
  path: "/tokens/{tokenId}",
  tags: ["Tokens"],
  summary: "Revoke an API token",
  ...admin,
  request: { params: z.object({ tokenId: z.string().openapi({ param: { name: "tokenId", in: "path" } }) }) },
  responses: { 204: { description: "Revoked" }, 404: error("No such token"), 501: notStored, ...refused },
});

const AuditEntry = z
  .object({
    seq: z.number(),
    at: z.string(),
    actor: z.string(),
    action: z.string(),
    method: z.string(),
    path: z.string(),
    surveyId: z.string().nullable(),
    status: z.number(),
    ip: z.string(),
    requestId: z.string(),
    hash: z.string(),
  })
  .openapi("AuditEntry");
const AuditQuery = z.object({
  actor: z.string().max(200).optional(),
  action: z.string().max(50).optional(),
  surveyId: z.string().max(128).optional(),
  from: z.string().max(40).optional(),
  to: z.string().max(40).optional(),
  /** Entries after this `seq` (from `nextAfter`). */
  after: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(100),
});

export const listAudit = createRoute({
  method: "get",
  path: "/audit",
  tags: ["Audit"],
  summary: "The audit log of admin requests, oldest first",
  ...admin,
  request: { query: AuditQuery },
  responses: {
    200: json(z.object({ items: z.array(AuditEntry), nextAfter: z.number().optional() }), "Entries"),
    501: error("This repository has no audit log"),
    ...refused,
  },
});

export const exportAudit = createRoute({
  method: "get",
  path: "/audit.csv",
  tags: ["Audit"],
  summary: "The audit log as CSV (same filters)",
  ...admin,
  request: { query: AuditQuery.omit({ after: true, limit: true }) },
  responses: { 200: { content: { "text/csv": { schema: z.string() } }, description: "CSV" }, 501: error("This repository has no audit log"), ...refused },
});

export const createWebhook = createRoute({
  method: "post",
  path: "/surveys/{id}/webhooks",
  ...admin,
  tags: ["Webhooks"],
  summary: "Add a webhook",
  description:
    "Each event is POSTed as JSON with `Kvesto-Event`, `Kvesto-Delivery` and `Kvesto-Signature: t=…,v1=…` " +
    "(HMAC-SHA256 of `t.body` with the secret), and retried with growing delays. The URL must be public https.",
  request: { params: SurveyIdParam, body: { ...json(WebhookInput, "Where and what to send"), required: true } },
  responses: {
    ...refused,
    201: json(CreatedWebhook, "The webhook, with its secret (shown only this once)"),
    400: error("The URL can't be used"),
    404: error("Survey not found"),
  },
});

export const listWebhooks = createRoute({
  method: "get",
  path: "/surveys/{id}/webhooks",
  ...admin,
  tags: ["Webhooks"],
  summary: "List webhooks",
  request: { params: SurveyIdParam },
  responses: { ...refused, 200: json(WebhookList, "Webhooks (without secrets)"), 404: error("Survey not found") },
});

export const deleteWebhook = createRoute({
  method: "delete",
  path: "/surveys/{id}/webhooks/{webhookId}",
  ...admin,
  tags: ["Webhooks"],
  summary: "Remove a webhook",
  request: { params: WebhookParams },
  responses: { ...refused, 204: { description: "Removed" }, 404: error("Webhook not found") },
});

export const listDeliveries = createRoute({
  method: "get",
  path: "/surveys/{id}/webhooks/{webhookId}/deliveries",
  ...admin,
  tags: ["Webhooks"],
  summary: "A webhook's delivery log, newest first",
  request: { params: WebhookParams },
  responses: { ...refused, 200: json(DeliveryList, "Deliveries"), 404: error("Webhook not found") },
});

const text = (type: string, description: string) => ({ content: { [type]: { schema: z.string() } }, description });

export const hostedSurvey = createRoute({
  method: "get",
  path: "/s/{id}",
  tags: ["Hosted"],
  summary: "A page that shows the survey",
  description:
    "For links and iframes. Takes `?lang=`, `?layout=page|question`, `?theme=` and the survey's declared hidden fields as " +
    "query parameters. Served with a strict Content Security Policy and no inline script.",
  request: { params: SurveyIdParam },
  responses: { 200: text("text/html", "The survey page"), 404: text("text/html", "No such survey") },
});

export const shortLink = createRoute({
  method: "get",
  path: "/l/{id}",
  tags: ["Hosted"],
  summary: "A short link to the survey page",
  description: "Redirects to `/s/{id}`, for links that are printed or shown as a QR code.",
  request: { params: SurveyIdParam },
  responses: { 302: { description: "Redirect to the survey page" }, 404: text("text/html", "No such survey") },
});

export const embedScript = createRoute({
  method: "get",
  path: "/s/embed.js",
  tags: ["Hosted"],
  summary: "The embed script",
  description: "Turns `<div data-kvesto-survey=\"id\" data-mode=\"inline|popup|slide-in\">` into an embedded survey.",
  responses: { 200: text("text/javascript", "JavaScript") },
});

export const swScript = createRoute({
  method: "get",
  path: "/s/sw.js",
  tags: ["Hosted"],
  summary: "The hosted page's service worker",
  description: "Lets a survey that was opened once open again without a connection.",
  responses: { 200: text("text/javascript", "JavaScript") },
});

export const hostedAsset = createRoute({
  method: "get",
  path: "/s/assets/{file}",
  tags: ["Hosted"],
  summary: "Files the survey page loads",
  request: {
    params: z.object({
      file: z
        .enum(["kvesto.js", "kvesto.css", "page.css", "run.js", ...HOSTED_LOCALES.map((l) => `locale-${l}.js`)])
        .openapi({ param: { name: "file", in: "path" }, description: "`locale-<l>.js` adds a language's labels to `kvesto.js`, which has English only" }),
    }),
  },
  responses: { 200: text("text/plain", "The file") },
});

const TokenBody = z.object({ token: z.string().min(1).max(200) }).openapi("ResponseToken");

export const deleteResponse = createRoute({
  method: "delete",
  path: "/surveys/{id}/responses/{responseId}",
  tags: ["Responses"],
  summary: "Delete a response and its files",
  ...admin,
  request: { params: ResponseParams },
  responses: { 204: { description: "Deleted" }, 404: error("Response not found"), ...refused },
});

export const myResponse = createRoute({
  method: "post",
  path: "/surveys/{id}/responses/{responseId}/mine",
  tags: ["Responses"],
  summary: "A respondent downloads their own response",
  description: "With the token returned when the response was created (`resumeToken`), whether it is complete or not.",
  request: { params: ResponseParams, body: { ...json(TokenBody, "The response's token"), required: true } },
  responses: { 200: json(SurveyResponse, "The response"), 403: error("Wrong token"), 404: error("Response not found") },
});

export const forgetResponse = createRoute({
  method: "post",
  path: "/surveys/{id}/responses/{responseId}/forget",
  tags: ["Responses"],
  summary: "A respondent deletes their own response",
  description: "With the response's token. Deletes the response and its files.",
  request: { params: ResponseParams, body: { ...json(TokenBody, "The response's token"), required: true } },
  responses: { 204: { description: "Deleted" }, 403: error("Wrong token"), 404: error("Response not found") },
});

export const uploadFile = createRoute({
  method: "post",
  path: "/surveys/{id}/files",
  tags: ["Files"],
  summary: "Upload a file for a file question",
  description:
    "Checks the file against the question's `accept` and `maxSize` and the server's own size limit, stores it, " +
    "and returns the entry to put in the question's answer.",
  request: {
    params: SurveyIdParam,
    body: { content: { "multipart/form-data": { schema: FileUpload } }, required: true },
  },
  responses: {
    201: json(FileAnswer, "Stored file"),
    400: error("Not a file question, the file breaks the question's rules, or its content doesn't match its type"),
    403: error("The survey is closed or not open yet"),
    404: error("Survey not found"),
    413: error("File larger than the server allows, or the survey's storage is full"),
    422: error("Refused by the file scanner"),
  },
});

export const getFile = createRoute({
  method: "get",
  path: "/surveys/{id}/files/{fileId}",
  tags: ["Files"],
  summary: "Download an uploaded file",
  description: "With signed file URLs on, `expires` and `signature` are required, and an expired link answers 403.",
  request: {
    params: FileParams,
    query: z.object({ expires: z.string().max(20).optional(), signature: z.string().max(100).optional() }),
  },
  responses: {
    200: {
      content: { "application/octet-stream": { schema: z.string().openapi({ type: "string", format: "binary" }) } },
      description: "The file's bytes, with its original content type",
    },
    403: error("The link has expired or isn't signed"),
    404: error("Not found"),
  },
});

// ── Users and workspaces (M85) ──

const RoleName = z.enum(["owner", "editor", "analyst", "viewer"]);
const UserBody = z
  .object({
    id: z.string(),
    email: z.string().nullable(),
    name: z.string().nullable(),
    createdAt: z.string(),
    lastSeenAt: z.string(),
    disabled: z.boolean(),
    twoFactor: z.boolean().openapi({ description: "Signs in with a code from an authenticator app as well as the password" }),
  })
  .openapi("User");
const WorkspaceBody = z.object({ id: z.string(), name: z.string(), slug: z.string(), createdAt: z.string() }).openapi("Workspace");
const WorkspaceWithRole = WorkspaceBody.extend({ role: RoleName }).openapi("WorkspaceWithRole");
const InvitationBody = z
  .object({
    id: z.string(),
    workspaceId: z.string(),
    email: z.string(),
    role: RoleName,
    expiresAt: z.string(),
    createdBy: z.string().nullable(),
    createdAt: z.string(),
    usedAt: z.string().nullable(),
    revokedAt: z.string().nullable(),
  })
  .openapi("Invitation");
const workspaceParam = z.string().openapi({ param: { name: "workspaceId", in: "path" } });
const userParam = z.string().openapi({ param: { name: "userId", in: "path" } });
const notUsers = error("This repository does not store users");
const noUser = error("No such user, workspace or member");

export const getMe = createRoute({
  method: "get",
  path: "/me",
  tags: ["Workspaces"],
  summary: "The signed-in user and their workspaces",
  ...admin,
  responses: {
    200: json(
      z.object({
        user: UserBody,
        workspaces: z.array(WorkspaceWithRole),
        workspaceOnly: z.boolean().openapi({ description: "Has access only through workspaces, so a new survey needs one" }),
      }),
      "The user, and each workspace with their role",
    ),
    404: error("Not signed in as a user (an API key has no user)"),
    501: notUsers,
    ...refused,
  },
});

export const listUsers = createRoute({
  method: "get",
  path: "/users",
  tags: ["Workspaces"],
  summary: "List every user (site administrators)",
  ...admin,
  responses: { 200: json(z.object({ items: z.array(UserBody) }), "Users, oldest first"), 501: notUsers, ...refused },
});

export const setUserDisabled = createRoute({
  method: "put",
  path: "/users/{userId}/disabled",
  tags: ["Workspaces"],
  summary: "Disable or enable a user",
  description: "A disabled user is refused on their next request, and the tokens they created are revoked.",
  ...admin,
  request: {
    params: z.object({ userId: userParam }),
    body: { ...json(z.object({ disabled: z.boolean() }), "Whether the user is disabled"), required: true },
  },
  responses: { 204: { description: "Done" }, 404: noUser, 501: notUsers, ...refused },
});

export const createWorkspace = createRoute({
  method: "post",
  path: "/workspaces",
  tags: ["Workspaces"],
  summary: "Create a workspace",
  description: "The creator becomes its owner. Signed in only: an API token is refused (403).",
  ...admin,
  request: {
    body: {
      ...json(
        z.object({ name: z.string().min(1).max(100), slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,59}$/).optional() }),
        "The name, and a slug (default: made from the name)",
      ),
      required: true,
    },
  },
  responses: { 201: json(WorkspaceBody, "The workspace"), 404: error("Not signed in as a user"), 409: error("The slug is taken"), 501: notUsers, ...refused },
});

export const listWorkspaces = createRoute({
  method: "get",
  path: "/workspaces",
  tags: ["Workspaces"],
  summary: "The workspaces you belong to",
  ...admin,
  responses: { 200: json(z.object({ items: z.array(WorkspaceWithRole) }), "Workspaces with your role"), 501: notUsers, ...refused },
});

export const listMembers = createRoute({
  method: "get",
  path: "/workspaces/{workspaceId}/members",
  tags: ["Workspaces"],
  summary: "List a workspace's members",
  ...admin,
  request: { params: z.object({ workspaceId: workspaceParam }) },
  responses: { 200: json(z.object({ items: z.array(z.object({ user: UserBody, role: RoleName })) }), "Members"), 404: noUser, 501: notUsers, ...refused },
});

export const setMember = createRoute({
  method: "put",
  path: "/workspaces/{workspaceId}/members/{userId}",
  tags: ["Workspaces"],
  summary: "Change a member's role",
  description: "The workspace always keeps at least one owner.",
  ...admin,
  request: {
    params: z.object({ workspaceId: workspaceParam, userId: userParam }),
    body: { ...json(z.object({ role: RoleName }), "The new role"), required: true },
  },
  responses: { 204: { description: "Done" }, 404: noUser, 409: error("That would leave no owner"), 501: notUsers, ...refused },
});

export const removeMember = createRoute({
  method: "delete",
  path: "/workspaces/{workspaceId}/members/{userId}",
  tags: ["Workspaces"],
  summary: "Remove a member",
  description: "They are refused on their next request, and the tokens they created in the workspace are revoked.",
  ...admin,
  request: { params: z.object({ workspaceId: workspaceParam, userId: userParam }) },
  responses: { 204: { description: "Removed" }, 404: noUser, 409: error("The last owner can not be removed"), 501: notUsers, ...refused },
});

export const createInvitation = createRoute({
  method: "post",
  path: "/workspaces/{workspaceId}/invitations",
  tags: ["Workspaces"],
  summary: "Invite someone by email",
  description:
    "The reply has the invitation's token once, and its link. With `sendMail` set, the link is also mailed. " +
    "The link works once, for the person who signs in with that email, until it expires.",
  ...admin,
  request: {
    params: z.object({ workspaceId: workspaceParam }),
    body: {
      ...json(z.object({ email: z.string().email().max(254), role: RoleName, expiresInDays: z.number().int().min(1).max(30).optional() }), "Who, with which role"),
      required: true,
    },
  },
  responses: {
    201: json(z.object({ invitation: InvitationBody, token: z.string(), link: z.string() }), "The invitation, shown once"),
    404: noUser,
    501: notUsers,
    ...refused,
  },
});

export const listInvitations = createRoute({
  method: "get",
  path: "/workspaces/{workspaceId}/invitations",
  tags: ["Workspaces"],
  summary: "List a workspace's invitations",
  ...admin,
  request: { params: z.object({ workspaceId: workspaceParam }) },
  responses: { 200: json(z.object({ items: z.array(InvitationBody) }), "Invitations"), 404: noUser, 501: notUsers, ...refused },
});

export const revokeInvitation = createRoute({
  method: "delete",
  path: "/workspaces/{workspaceId}/invitations/{invitationId}",
  tags: ["Workspaces"],
  summary: "Revoke an invitation that has not been used",
  ...admin,
  request: { params: z.object({ workspaceId: workspaceParam, invitationId: z.string().openapi({ param: { name: "invitationId", in: "path" } }) }) },
  responses: { 204: { description: "Revoked" }, 404: error("No such open invitation"), 501: notUsers, ...refused },
});

export const acceptInvitation = createRoute({
  method: "post",
  path: "/invitations/accept",
  tags: ["Workspaces"],
  summary: "Accept an invitation",
  description: "The signed-in user joins the workspace with the invited role. Only the invited email may accept, and only once.",
  ...admin,
  request: { body: { ...json(z.object({ token: z.string().min(3).max(200) }), "The token from the invitation link"), required: true } },
  responses: {
    200: json(z.object({ workspace: WorkspaceBody, role: RoleName }), "The workspace joined"),
    404: error("No such invitation, or not signed in as a user"),
    410: error("The invitation expired, was used, or was revoked"),
    501: notUsers,
    ...refused,
  },
});

// ── Local accounts (M85): only on a server with `localAccounts` ──

const NewPassword = z.string().max(256);
const Email = z.string().trim().email().max(254);
const crossSite = error("A cross-site request");
const tooMany = error("Too many attempts, try again later");
const signedIn = (description: string) => json(z.object({ user: UserBody }), description);
const body = <T extends z.ZodType>(schema: T, description: string) => ({ body: { ...json(schema, description), required: true } });

export const authOptions = createRoute({
  method: "get",
  path: "/auth/options",
  tags: ["Accounts"],
  summary: "How people sign in here",
  responses: {
    200: json(z.object({ password: z.boolean(), setupNeeded: z.boolean(), externalSignIn: z.boolean() }).openapi("SignInOptions"), "The options"),
  },
});

// ── Sign-in with OpenID Connect (`oidcLogin`): only on a server that mounts its routes ──

const SessionBody = z
  .object({
    sub: z.string(),
    email: z.string().optional(),
    name: z.string().optional(),
    role: z.enum(["owner", "editor", "analyst", "viewer"]),
    exp: z.number().describe("When the session ends, in seconds since 1970"),
    iat: z.number().optional().describe("When it was issued, in milliseconds since 1970"),
  })
  .openapi("OidcSession");
const redirect = (description: string) => ({ description, headers: z.object({ location: z.string() }) });

export const oidcLoginStart = createRoute({
  method: "get",
  path: "/auth/login",
  tags: ["Accounts"],
  summary: "Start signing in with the identity provider",
  description: "Sets the sign-in flow cookie and redirects to the provider's authorization endpoint (authorization code flow with PKCE).",
  responses: { 302: redirect("Redirect to the identity provider") },
});

export const oidcCallback = createRoute({
  method: "get",
  path: "/auth/callback",
  tags: ["Accounts"],
  summary: "Where the identity provider sends people back",
  description: "Checks the code, state and the ID token, sets the session cookie and redirects to the page after sign-in.",
  request: { query: z.object({ code: z.string().optional(), state: z.string().optional() }) },
  responses: {
    302: redirect("Signed in: redirect to the page after sign-in"),
    400: error("The sign-in expired or was tampered with"),
    401: error("The provider refused the sign-in, or sent an ID token that is not valid"),
    403: error("This account has no access"),
  },
});

export const oidcMe = createRoute({
  method: "get",
  path: "/auth/me",
  tags: ["Accounts"],
  summary: "Who is signed in with the identity provider",
  responses: { 200: json(SessionBody, "The session in the cookie"), 401: error("Not signed in") },
});

export const oidcLogout = createRoute({
  method: "post",
  path: "/auth/logout",
  tags: ["Accounts"],
  summary: "Sign out of an identity provider session",
  responses: { 204: { description: "Signed out" }, 403: crossSite },
});

export const setup = createRoute({
  method: "post",
  path: "/setup",
  tags: ["Accounts"],
  summary: "Create the first owner of a new server",
  description: "Needs the one-time setup code the server printed when it started. Works only while there are no users.",
  request: body(z.object({ code: z.string().max(200), email: Email, password: NewPassword, name: z.string().max(200).optional() }), "The code and the account"),
  responses: {
    201: signedIn("The owner, signed in"),
    400: error("The password is too short or is the email"),
    403: error("Wrong setup code, or a cross-site request"),
    404: error("This server has no setup code"),
    409: error("Already set up"),
    429: tooMany,
  },
});

export const localLogin = createRoute({
  method: "post",
  path: "/auth/local/login",
  tags: ["Accounts"],
  summary: "Sign in with an email and password",
  description: "Sets the session cookie. For browsers on this server's origin; scripts use API tokens.",
  request: body(z.object({ email: z.string().max(254), password: NewPassword, code: z.string().max(40).optional().openapi({ description: "The 6-digit code of the authenticator app, or a recovery code, for an account with a second factor" }) }), "The email and password"),
  responses: { 200: signedIn("Signed in"), 401: json(z.object({ error: z.string(), twoFactor: z.boolean().optional().openapi({ description: "True when the password was right and a code is needed" }) }), "Wrong email or password, or a code is needed (`twoFactor: true`) or wrong"), 403: error("The account is disabled, or a cross-site request"), 429: tooMany },
});

export const localLogout = createRoute({
  method: "post",
  path: "/auth/local/logout",
  tags: ["Accounts"],
  summary: "Sign out",
  responses: { 204: { description: "Signed out" }, 403: crossSite },
});

export const changePassword = createRoute({
  method: "put",
  path: "/auth/local/password",
  tags: ["Accounts"],
  summary: "Change your password",
  description: "Ends your other sessions. Signed in only: an API token is refused (403).",
  ...admin,
  request: body(z.object({ current: z.string().max(256), password: NewPassword }), "The current and the new password"),
  responses: {
    204: { description: "Changed; a new session cookie is set" },
    400: error("The new password is too short or is the email"),
    404: error("Not signed in with a local account"),
    429: tooMany,
    ...refused,
  },
});

export const startTwoFactor = createRoute({
  method: "post",
  path: "/auth/local/two-factor",
  tags: ["Accounts"],
  summary: "Start setting up a second factor",
  description:
    "Makes a secret for an authenticator app (TOTP, 6 digits, 30 seconds). Nothing changes until `/auth/local/two-factor/confirm` gets a code from it. " +
    "Needs your password. Signed in only: an API token is refused (403).",
  ...admin,
  request: body(z.object({ password: NewPassword }), "Your password"),
  responses: {
    ...refused,
    200: json(z.object({ secret: z.string(), uri: z.string().openapi({ description: "An `otpauth://` address, for a QR code" }), enrollment: z.string().openapi({ description: "Send this back with the code; it is good for 10 minutes" }) }), "The secret"),
    401: error("Not signed in, or the password is wrong"),
    404: error("Not signed in with a local account"),
    409: error("The second factor is on already"),
    429: tooMany,
  },
});

export const confirmTwoFactor = createRoute({
  method: "post",
  path: "/auth/local/two-factor/confirm",
  tags: ["Accounts"],
  summary: "Turn the second factor on",
  description: "With a current code from the app. The reply has ten recovery codes, shown this once: each signs in once when the phone is lost. Signed in only: an API token is refused (403).",
  ...admin,
  request: body(z.object({ enrollment: z.string().max(1000), code: z.string().max(40) }), "The enrollment and a code"),
  responses: {
    ...refused,
    200: json(z.object({ recoveryCodes: z.array(z.string()) }), "On; the recovery codes"),
    400: error("The enrollment expired or is not yours"),
    401: error("Not signed in, or the code is wrong"),
    404: error("Not signed in with a local account"),
    409: error("The second factor is on already"),
    429: tooMany,
  },
});

export const stopTwoFactor = createRoute({
  method: "post",
  path: "/auth/local/two-factor/disable",
  tags: ["Accounts"],
  summary: "Turn your second factor off",
  description: "Needs your password and a code (or a recovery code). Signed in only: an API token is refused (403).",
  ...admin,
  request: body(z.object({ password: NewPassword, code: z.string().max(40) }), "Your password and a code"),
  responses: {
    ...refused,
    204: { description: "Off" },
    401: error("Not signed in, or the password or the code is wrong"),
    404: error("Not signed in with a local account"),
    429: tooMany,
  },
});

export const resetTwoFactor = createRoute({
  method: "delete",
  path: "/users/{userId}/two-factor",
  tags: ["Accounts"],
  summary: "Take a user's second factor away",
  description: "A site administrator's, for someone who lost their phone and recovery codes. They sign in with the password alone, and can set it up again.",
  ...admin,
  request: { params: z.object({ userId: userParam }) },
  responses: { 204: { description: "Off" }, 404: error("No such user"), ...refused },
});

export const registerInvitation = createRoute({
  method: "post",
  path: "/invitations/register",
  tags: ["Accounts"],
  summary: "Create an account from an invitation",
  description: "A new account for the invited email, a member of that workspace only. The invitation is used up.",
  request: body(z.object({ token: z.string().min(3).max(200), password: NewPassword, name: z.string().max(200).optional() }), "The invitation and the account"),
  responses: {
    201: json(z.object({ user: UserBody, workspace: WorkspaceBody, role: RoleName }), "The account, signed in"),
    400: error("The password is too short or is the email"),
    403: crossSite,
    404: error("No such invitation"),
    409: error("There is already an account with this email"),
    410: error("The invitation expired, was used, or was revoked"),
    429: tooMany,
  },
});

export const createPasswordReset = createRoute({
  method: "post",
  path: "/users/{userId}/password-reset",
  tags: ["Accounts"],
  summary: "Make a password reset link",
  description: "A site administrator's: a single-use link good for 24 hours, also mailed when the server sends mail.",
  ...admin,
  request: { params: z.object({ userId: userParam }) },
  responses: {
    201: json(z.object({ link: z.string(), expiresAt: z.string() }), "The link"),
    404: error("No such user"),
    409: error("This user has no password here"),
    ...refused,
  },
});

export const resetPassword = createRoute({
  method: "post",
  path: "/auth/local/reset",
  tags: ["Accounts"],
  summary: "Set a new password from a reset link",
  request: body(z.object({ token: z.string().min(3).max(200), password: NewPassword }), "The token from the link and the new password"),
  responses: {
    204: { description: "Changed and signed in" },
    400: error("The password is too short or is the email"),
    403: error("The account is disabled, or a cross-site request"),
    404: error("No such reset link"),
    410: error("The link expired or was used"),
    429: tooMany,
  },
});

export const invitationPage = createRoute({
  method: "get",
  path: "/accept-invitation",
  tags: ["App"],
  summary: "The page behind an invitation link",
  description: "The self-hosted app, only with `app` on. The token is in the link's fragment, which isn't sent here.",
  responses: { 200: text("text/html", "The app"), 501: text("text/plain", "The app's packages are not installed") },
});

export const shareSurvey = createRoute({
  method: "put",
  path: "/surveys/{id}/shares/{userId}",
  tags: ["Workspaces"],
  summary: "Give a user a role on one survey",
  description: "For someone outside the survey's workspace. `null` takes the role away.",
  ...admin,
  request: {
    params: z.object({ id: z.string().openapi({ param: { name: "id", in: "path" } }), userId: userParam }),
    body: { ...json(z.object({ role: RoleName.nullable() }), "The role, or null"), required: true },
  },
  responses: { 204: { description: "Done" }, 404: noUser, 501: notUsers, ...refused },
});

// ── The self-hosted app (M86) ──

export const appPage = createRoute({
  method: "get",
  path: "/app",
  tags: ["App"],
  summary: "The self-hosted app: survey list, editor and results in one page",
  description: "Only with `createApp({ app: true })`. Signs in with the server's own sign-in or an admin key.",
  responses: { 200: text("text/html", "The app"), 501: text("text/html", "The editor and dashboard packages are not installed") },
});

export const appAsset = createRoute({
  method: "get",
  path: "/app/assets/{file}",
  tags: ["App"],
  summary: "Files the app page loads",
  request: { params: z.object({ file: z.string().regex(/^[a-z]+(\.[0-9a-f]{10})?\.(js|css)$/).openapi({ param: { name: "file", in: "path" }, description: "`app.js`, `app.css`, `kvesto.js`, `kvesto.css`, `editor.js` or `dashboard.js`, also with a hash of the file before the extension (`app.1a2b3c4d5e.js`), which the file can be kept under for ever" }) }) },
  responses: { 200: text("text/plain", "The file"), 404: text("text/plain", "No such file, or a hash that is no longer the current one"), 501: text("text/plain", "The editor and dashboard packages are not installed") },
});

// ── The question library (M64) ──

const LibraryItemBody = z
  .object({
    id: z.string(),
    name: z.string(),
    element: z.record(z.string(), z.unknown()).openapi({ description: "A question or panel, in the survey JSON format" }),
    createdAt: z.string(),
    createdBy: z.string().optional(),
  })
  .openapi("LibraryItem");
const noLibrary = error("This repository does not store a library");

export const listLibrary = createRoute({
  method: "get",
  path: "/library",
  tags: ["Library"],
  summary: "The saved questions and panels of the workspace",
  description: "Name the workspace with the `X-Kvesto-Workspace` header; without it, the items that belong to no workspace.",
  ...admin,
  responses: { 200: json(z.object({ items: z.array(LibraryItemBody) }), "Saved items, oldest first"), 501: noLibrary, ...refused },
});

export const saveLibraryItem = createRoute({
  method: "post",
  path: "/library",
  tags: ["Library"],
  summary: "Save a question or panel for reuse",
  description: "The element is checked as part of a survey, so it must be valid on its own.",
  ...admin,
  request: {
    body: {
      ...json(z.object({ name: z.string().min(1).max(100), element: z.record(z.string(), z.unknown()) }), "A name and the element"),
      required: true,
    },
  },
  responses: { 201: json(LibraryItemBody, "The saved item"), 400: json(ErrorBody, "Not a valid element"), 501: noLibrary, ...refused },
});

export const deleteLibraryItem = createRoute({
  method: "delete",
  path: "/library/{itemId}",
  tags: ["Library"],
  summary: "Delete a saved item",
  ...admin,
  request: { params: z.object({ itemId: z.string().openapi({ param: { name: "itemId", in: "path" } }) }) },
  responses: { 204: { description: "Deleted" }, 404: error("No such item in this workspace"), 501: noLibrary, ...refused },
});

// ── Shared reports (M61) ──

export const ReportConfigBody = z
  .object({
    status: z.enum(["complete", "all"]).optional(),
    from: z.string().max(40).optional(),
    to: z.string().max(40).optional(),
    hidden: z.record(z.string().max(100), z.string().max(500)).optional(),
    where: ConditionSchema.optional(),
    excludeFlagged: z.boolean().optional(),
    crossTabs: z.array(z.object({ row: z.string().max(100), column: z.string().max(100) })).max(20).optional(),
    funnel: z.boolean().optional(),
    timing: z.boolean().optional(),
    locale: z.string().max(35).optional(),
  })
  .openapi("ReportConfig");
const ReportInfo = z
  .object({
    id: z.string(),
    surveyId: z.string(),
    name: z.string(),
    config: ReportConfigBody,
    minimum: z.number().int().nullable(),
    expiresAt: z.string().nullable(),
    createdBy: z.string().nullable(),
    createdAt: z.string(),
    revokedAt: z.string().nullable(),
  })
  .openapi("Report");
const reportParams = z.object({ id: z.string().openapi({ param: { name: "id", in: "path" } }), reportId: z.string().openapi({ param: { name: "reportId", in: "path" } }) });
const noReports = error("This repository does not store reports");

export const createReport = createRoute({
  method: "post",
  path: "/surveys/{id}/reports",
  tags: ["Reports"],
  summary: "Save a view of the results and share it with a link",
  description:
    "The reply holds the token once; open `GET /reports/shared` with it as `Authorization: Bearer`. A shared report holds numbers only: no answers, texts, files or `pii` questions, and nothing for a group smaller than the minimum (the survey's `settings.reportMinimum`, default 5, or `minimum` here if it is higher). A `where` or `hidden` filter (or `excludeFlagged` with an attention check) that rests on a `pii` question, now or in the past, or on anything worked out from one, is refused; so is a `where` naming a question the survey doesn't have.",
  ...admin,
  request: {
    params: SurveyIdParam,
    body: {
      ...json(
        z.object({ name: z.string().min(1).max(100), config: ReportConfigBody.default({}), minimum: z.number().int().min(1).max(1000).optional(), expiresAt: z.string().datetime().optional() }),
        "The report's name, what it shows, and when the link stops working",
      ),
      required: true,
    },
  },
  responses: { 201: json(ReportInfo.extend({ token: z.string() }), "The report and its token, shown once"), 400: json(ErrorBody, "Not a valid report"), 404: error("Survey not found"), 501: noReports, ...refused },
});

export const listReports = createRoute({
  method: "get",
  path: "/surveys/{id}/reports",
  tags: ["Reports"],
  summary: "The saved reports of a survey",
  ...admin,
  request: { params: SurveyIdParam },
  responses: { 200: json(z.object({ items: z.array(ReportInfo) }), "Reports, oldest first, without tokens"), 404: error("Survey not found"), 501: noReports, ...refused },
});

export const revokeReport = createRoute({
  method: "delete",
  path: "/surveys/{id}/reports/{reportId}",
  tags: ["Reports"],
  summary: "Stop sharing a report",
  ...admin,
  request: { params: reportParams },
  responses: { 204: { description: "Revoked" }, 404: error("No such report"), 501: noReports, ...refused },
});

export const sharedReport = createRoute({
  method: "get",
  path: "/reports/shared",
  tags: ["Reports"],
  summary: "A shared report, with its token",
  description: "Needs only the report's own token (`Authorization: Bearer kvr_…`); it opens nothing else. A report with too few matching responses has `suppressed: true` and no figures, not even `base`. A saved report that filters on personal data is not served (403).",
  responses: {
    200: json(z.record(z.string(), z.unknown()).openapi({ description: "The report: counts per question, cross-tabs and optionally the funnel and time spent" }), "The report"),
    401: error("Missing, invalid, revoked or expired token"),
    403: error("The report filters on personal data"),
    501: noReports,
  },
});

// ── Response management and approvals (M78) ──

const ReviewBody = z
  .object({
    responseId: z.string(),
    status: z.string(),
    assignee: z.string().nullable(),
    tags: z.array(z.string()),
    notes: z.array(z.object({ id: z.string(), at: z.string(), by: z.string(), text: z.string() })),
    decisions: z.array(z.object({ step: z.string(), nth: z.number().int().optional(), by: z.string(), decision: z.enum(["approve", "reject"]), comment: z.string().optional(), at: z.string() })),
    /** The approval step waiting for a decision, if the survey has a workflow and it is not finished. */
    pendingStep: z.object({ name: z.string(), approvers: z.array(z.string()) }).nullable(),
    updatedAt: z.string().nullable(),
  })
  .openapi("ResponseReview");
const noReviews = error("This repository does not store reviews");

export const getReview = createRoute({
  method: "get",
  path: "/surveys/{id}/responses/{responseId}/review",
  tags: ["Review"],
  summary: "How a response is being handled",
  description: "A response nobody has touched is `new`, with no assignee, tags or notes.",
  ...admin,
  request: { params: ResponseParams },
  responses: { 200: json(ReviewBody, "The review"), 404: error("No such response"), 501: noReviews, ...refused },
});

export const updateReview = createRoute({
  method: "patch",
  path: "/surveys/{id}/responses/{responseId}/review",
  tags: ["Review"],
  summary: "Change a response's status, assignee or tags, or add a note",
  description:
    "Statuses are `new`, `in-review`, `approved`, `rejected` and the survey's `settings.reviewStatuses`. With an approval workflow, `approved` and `rejected` are reached through `POST …/decisions`. The answers are never touched.",
  ...admin,
  request: {
    params: ResponseParams,
    body: {
      ...json(
        z.object({
          status: z.string().min(1).max(40).optional(),
          assignee: z.string().min(1).max(200).nullable().optional(),
          tags: z.array(z.string().min(1).max(40)).max(30).optional(),
          note: z.string().min(1).max(5000).optional(),
        }),
        "What to change",
      ),
      required: true,
    },
  },
  responses: { 200: json(ReviewBody, "The review"), 400: json(ErrorBody, "Not a valid change"), 404: error("No such response"), 501: noReviews, ...refused },
});

export const decideResponse = createRoute({
  method: "post",
  path: "/surveys/{id}/responses/{responseId}/decisions",
  tags: ["Review"],
  summary: "Approve or reject a response at its current approval step",
  description:
    "For surveys with `settings.workflow`. A signed-in user must be one of the step's approvers (or an owner). Approving the last step approves the response, rejecting at any step rejects it. Sends mail to the next step's approvers and, with `reply`, to the respondent; emits `response.reviewed`. `reply.to` must be an address of this response: one of its email answers, the contact whose invitation it answered, or a respondent id that is an email address. For any other address, a caller with `response:read-pii` gets 400 and nothing is decided; for a caller without it the decision is taken and no mail is sent, with the same reply, so it can't be used to test addresses. A step whose `when` reads a `pii` question (or anything worked out from one) applies to every response.",
  ...admin,
  request: {
    params: ResponseParams,
    body: {
      ...json(
        z.object({
          decision: z.enum(["approve", "reject"]),
          comment: z.string().max(2000).optional(),
          reply: z.object({ to: z.string().email().max(200), message: z.string().min(1).max(5000) }).optional(),
        }),
        "The decision",
      ),
      required: true,
    },
  },
  responses: { 200: json(ReviewBody, "The review after the decision"), 400: json(ErrorBody, "No step is waiting"), 404: error("No such response"), 501: noReviews, ...refused },
});

const RevisionBody = z
  .object({ id: z.string(), responseId: z.string(), at: z.string(), by: z.string(), reason: z.string().nullable(), before: z.record(z.string(), z.unknown()), after: z.record(z.string(), z.unknown()) })
  .openapi("ResponseRevision");

export const editResponse = createRoute({
  method: "put",
  path: "/surveys/{id}/responses/{responseId}/answers",
  tags: ["Review"],
  summary: "Correct a response's answers",
  description:
    "Only for surveys with `settings.responseEdits`. The given answers replace those of the same questions and are validated like a submission; the answers before are kept as a revision (who, when, why). A quiz response is scored again on the corrected answers (`meta.quiz`); a score that was released stays released. `GET …/revisions` lists them, and `responses.csv?answers_as=original` exports the answers as first submitted. When an approval step that applies to the new answers has not approved an approved response, it goes back to `in-review`. For a caller without `response:read-pii`, the survey's conditions see no personal answer, and a quiz score that rests on one is left as it was.",
  ...admin,
  request: {
    params: ResponseParams,
    body: { ...json(z.object({ answers: z.record(z.string(), z.unknown()), reason: z.string().max(500).optional() }), "The corrected answers"), required: true },
  },
  responses: { 200: json(RevisionBody, "The revision"), 400: json(ErrorBody, "Invalid answers, or edits are off"), 404: error("No such response"), 501: noReviews, ...refused },
});

export const listRevisions = createRoute({
  method: "get",
  path: "/surveys/{id}/responses/{responseId}/revisions",
  tags: ["Review"],
  summary: "The corrections made to a response, oldest first",
  ...admin,
  request: { params: ResponseParams },
  responses: { 200: json(z.object({ items: z.array(RevisionBody) }), "Revisions; the first one's `before` is the original"), 404: error("No such response"), 501: noReviews, ...refused },
});

export const recomputeQuality = createRoute({
  method: "post",
  path: "/surveys/{id}/quality/recompute",
  tags: ["Responses"],
  summary: "Work out the quality flags of every completed response again",
  description:
    "For surveys with `settings.quality`. The median time moves as responses arrive, so `speeder` flags change; this updates `meta.quality` on all completed responses. Flags never block or delete a response.",
  ...admin,
  request: { params: SurveyIdParam },
  responses: { 200: json(z.object({ checked: z.number().int(), flagged: z.number().int() }), "How many responses were checked and how many have a flag"), 400: error("The survey has no quality settings"), 404: error("Survey not found"), ...refused },
});

// ── Invitations and reminders (M56) ──

const noInvitations = error("This repository does not store invitations");
const ContactInput = z
  .object({ email: z.string().max(200).optional(), phone: z.string().max(40).optional(), name: z.string().max(200).optional() })
  .openapi("ContactInput");
const ContactListInfo = z
  .object({
    id: z.string(),
    name: z.string(),
    createdAt: z.string(),
    contacts: z.number().int(),
    invited: z.number().int(),
    started: z.number().int(),
    completed: z.number().int(),
    unsubscribed: z.number().int(),
    rate: z.number().nullable().openapi({ description: "Completed invitations out of invitations sent, or null before any is sent" }),
  })
  .openapi("ContactList");
const listParams = z.object({
  id: z.string().openapi({ param: { name: "id", in: "path" } }),
  listId: z.string().openapi({ param: { name: "listId", in: "path" } }),
});
const SendResult = z.object({ sent: z.number().int(), skipped: z.number().int(), failed: z.number().int() }).openapi("SendResult");

export const createContactList = createRoute({
  method: "post",
  path: "/surveys/{id}/contact-lists",
  tags: ["Invitations"],
  summary: "Add a list of people to invite",
  description: "Up to 10,000 people, each with an email address (`a@b.co`) or a phone number in international form (`+359…`), or both. Unsubscribed addresses are remembered per survey.",
  ...admin,
  request: {
    params: SurveyIdParam,
    body: { ...json(z.object({ name: z.string().min(1).max(100), contacts: z.array(ContactInput).min(1).max(10_000) }), "The list's name and its people"), required: true },
  },
  responses: { 201: json(ContactListInfo, "The list"), 400: json(ErrorBody, "Not a valid list"), 404: error("Survey not found"), 501: noInvitations, ...refused },
});

export const listContactLists = createRoute({
  method: "get",
  path: "/surveys/{id}/contact-lists",
  tags: ["Invitations"],
  summary: "The contact lists of a survey, with response rates",
  ...admin,
  request: { params: SurveyIdParam },
  responses: { 200: json(z.object({ items: z.array(ContactListInfo) }), "Lists, oldest first"), 404: error("Survey not found"), 501: noInvitations, ...refused },
});

export const deleteContactList = createRoute({
  method: "delete",
  path: "/surveys/{id}/contact-lists/{listId}",
  tags: ["Invitations"],
  summary: "Delete a contact list and its invitations",
  ...admin,
  request: { params: listParams },
  responses: { 204: { description: "Deleted" }, 404: error("No such list"), 501: noInvitations, ...refused },
});

export const sendInvitations = createRoute({
  method: "post",
  path: "/surveys/{id}/contact-lists/{listId}/send",
  tags: ["Invitations"],
  summary: "Invite the people of a list who have not been invited yet",
  description:
    "Each person gets a personal link that works until they have completed the survey once. `{link}`, `{name}` and `{unsubscribe}` in the message are filled in; the link and the unsubscribe link are added if missing. " +
    "With `remind`, `POST /surveys/{id}/reminders` (or `app.invitations.remind()`) sends up to `max` reminders, `afterDays` apart, to those who have not completed. " +
    "Replies 501 when the server has no way to send (`sendMessage`, or `sendMail` for email).",
  ...admin,
  request: {
    params: listParams,
    body: {
      ...json(
        z.object({
          channel: z.enum(["email", "sms"]),
          subject: z.string().max(200).optional(),
          message: z.string().min(1).max(2000),
          remind: z.object({ afterDays: z.number().int().min(1).max(60), max: z.number().int().min(1).max(5), subject: z.string().max(200).optional(), message: z.string().max(2000).optional() }).optional(),
        }),
        "The channel, the message and an optional reminder rule",
      ),
      required: true,
    },
  },
  responses: { 200: json(SendResult, "How many were sent, skipped (no address for the channel, or unsubscribed) and failed"), 404: error("No such list"), 501: error("The server cannot send messages"), ...refused },
});

export const sendReminders = createRoute({
  method: "post",
  path: "/surveys/{id}/reminders",
  tags: ["Invitations"],
  summary: "Send the reminders that are due",
  description: "To people who have not completed the survey, are not unsubscribed, whose wait is over and who are under the reminder limit. Call it from a scheduler.",
  ...admin,
  request: { params: SurveyIdParam },
  responses: { 200: json(SendResult.omit({ skipped: true }), "How many were sent and failed"), 404: error("Survey not found"), 501: error("The server cannot send messages"), ...refused },
});

export const unsubscribe = createRoute({
  method: "post",
  path: "/surveys/{id}/unsubscribe",
  tags: ["Invitations"],
  summary: "Stop invitations and reminders for a survey",
  description: "The token from the unsubscribe link (`#unsubscribe=…`) allows it. The person is left out of every list of the survey from then on.",
  request: { params: SurveyIdParam, body: { ...json(z.object({ token: z.string().min(1).max(200) }), "The unsubscribe token"), required: true } },
  responses: { 204: { description: "Unsubscribed" }, 403: error("Wrong token"), 501: noInvitations },
});

// ── Collaborative editing (M67): comments on elements, live co-editing ──
export const COMMENT_MAX_LENGTH = 5000;
const SurveyComment = z
  .object({
    id: z.string(),
    surveyId: z.string(),
    elementId: z.string().nullable().openapi({ description: "The element it is about; null: the survey itself" }),
    parentId: z.string().nullable().openapi({ description: "The comment it replies to" }),
    text: z.string(),
    authorId: z.string().nullable(),
    authorName: z.string().nullable(),
    createdAt: z.string(),
    resolvedAt: z.string().nullable(),
  })
  .openapi("SurveyComment");
const commentParams = z.object({ id: z.string().openapi({ param: { name: "id", in: "path" } }), commentId: z.string().openapi({ param: { name: "commentId", in: "path" } }) });
const noComments = error("This repository does not store comments");
const CommentText = z.string().trim().min(1).max(COMMENT_MAX_LENGTH);

export const listComments = createRoute({
  method: "get",
  path: "/surveys/{id}/comments",
  tags: ["Collaboration"],
  summary: "The comments on a survey and its elements",
  description: "Needs `survey:write`, like the draft they are about.",
  ...admin,
  request: { params: SurveyIdParam },
  responses: { 200: json(z.object({ comments: z.array(SurveyComment) }), "Comments, oldest first"), 404: error("Survey not found"), 501: noComments, ...refused },
});

export const addComment = createRoute({
  method: "post",
  path: "/surveys/{id}/comments",
  tags: ["Collaboration"],
  summary: "Comment on a survey element, or reply to a comment",
  description: "Needs `survey:write`. The signed-in user (or the user of the token) is the author.",
  ...admin,
  request: {
    params: SurveyIdParam,
    body: {
      ...json(z.object({ elementId: z.string().min(1).max(200).nullable().optional(), parentId: z.string().min(1).max(200).nullable().optional(), text: CommentText }), "The comment"),
      required: true,
    },
  },
  responses: { 201: json(SurveyComment, "The comment"), 400: error("Not a valid comment, or no such parent comment"), 404: error("Survey not found"), 501: noComments, ...refused },
});

export const updateComment = createRoute({
  method: "patch",
  path: "/surveys/{id}/comments/{commentId}",
  tags: ["Collaboration"],
  summary: "Change a comment's text, or resolve or reopen it",
  description: "Needs `survey:write`. Only the author, or a workspace owner, may change the text.",
  ...admin,
  request: {
    params: commentParams,
    body: { ...json(z.object({ text: CommentText.optional(), resolved: z.boolean().optional() }), "What changes"), required: true },
  },
  responses: { 200: json(SurveyComment, "The comment"), 404: error("No such comment"), 501: noComments, ...refused },
});

export const deleteComment = createRoute({
  method: "delete",
  path: "/surveys/{id}/comments/{commentId}",
  tags: ["Collaboration"],
  summary: "Delete a comment and its replies",
  description: "Needs `survey:write`. Only the author, or a workspace owner, may delete it.",
  ...admin,
  request: { params: commentParams },
  responses: { 204: { description: "Deleted" }, 404: error("No such comment"), 501: noComments, ...refused },
});

/** An object key a survey operation may set: never one that would reach a prototype. */
const OpKey = z.string().min(1).max(200).refine((k) => k !== "prototype" && !(k in Object.prototype), "Not allowed as a key");
const OpId = z.string().min(1).max(200);
const OpProps = z.record(OpKey, z.unknown());
const OpUnset = z.array(OpKey).max(200).optional();
const OpAfter = OpId.nullable();
const OpContainer = z.union([z.object({ page: OpId }), z.object({ panel: OpId })]);
export const SurveyOpSchema = z
  .discriminatedUnion("op", [
    z.object({ op: z.literal("survey"), key: OpKey, value: z.unknown().optional().openapi({ description: "No value removes the field" }) }),
    z.object({ op: z.literal("page"), id: OpId, props: OpProps, unset: OpUnset }),
    z.object({ op: z.literal("addPage"), id: OpId, value: OpProps, after: OpAfter }),
    z.object({ op: z.literal("removePage"), id: OpId }),
    z.object({ op: z.literal("placePage"), id: OpId, after: OpAfter }),
    z.object({ op: z.literal("element"), id: OpId, props: OpProps, unset: OpUnset }),
    z.object({ op: z.literal("add"), id: OpId, value: OpProps, container: OpContainer, after: OpAfter }),
    z.object({ op: z.literal("remove"), id: OpId }),
    z.object({ op: z.literal("place"), id: OpId, container: OpContainer, after: OpAfter }),
  ])
  .openapi("SurveyOp", { description: "One change to a survey, by page and element id (see `applyOps` in `@kvesto/core`)" });
const LiveChange = z
  .object({ clientId: z.string().min(1).max(200), changeId: z.string().min(1).max(200), ops: z.array(SurveyOpSchema).max(MAX_LIVE_OPS) })
  .openapi("LiveChange");

export const sendLiveChange = createRoute({
  method: "post",
  path: "/surveys/{id}/live",
  tags: ["Collaboration"],
  summary: "Send an editor's change to the survey's other editors",
  description:
    "Needs `survey:write`. The server applies the operations to the draft, in the order changes arrive, saves it and gives the change a sequence number; every listener of `GET /surveys/{id}/live` gets it, the sender included. Sending the same `clientId` and `changeId` again returns the first sequence number and changes nothing. The order is kept in the server process: run several instances with sticky sessions per survey.",
  ...admin,
  request: { params: SurveyIdParam, body: { ...json(LiveChange, "The change"), required: true } },
  responses: {
    200: json(z.object({ seq: z.number().int() }), "The change's sequence number"),
    400: error("Not a valid change"),
    404: error("Survey not found"),
    422: error("The survey would not be valid after the change; it was not applied"),
    ...refused,
  },
});

export const liveChanges = createRoute({
  method: "get",
  path: "/surveys/{id}/live",
  tags: ["Collaboration"],
  summary: "Follow the editors' changes to a survey (server-sent events)",
  description:
    "Needs `survey:write` (it shows the draft as it changes). A stream of `event: change` messages, each a `SequencedChange` (the change with its `seq`; the event `id` is `<epoch>:<seq>`), in sequence order: first the kept changes after `since`, then new ones as they come. A saved survey (`PUT`) or a rollback comes as a change of `clientId` `kvesto-server`. `event: reset` (data `{ \"seq\": n, \"epoch\": \"…\" }`) means the changes after `since` are no longer kept, or `since` is from another epoch (the server restarted, or forgot an idle survey): load the survey again. A reconnecting `EventSource`'s `Last-Event-ID` wins over `since`. A comment line every 25 seconds keeps the connection open. A browser's `EventSource` sends the session cookie; other clients send `Authorization`.",
  ...admin,
  request: {
    params: SurveyIdParam,
    query: z.object({
      since: z
        .string()
        .regex(/^(?:[A-Za-z0-9_-]{1,64}:)?\d{1,15}$/)
        .optional()
        .openapi({ description: "Where the client is: `<epoch>:<seq>` from `X-Kvesto-Live-Seq` or an event id. A bare seq above 0 (no epoch) gets a reset.", example: "Xk3v9QaB:12" }),
    }),
  },
  responses: {
    200: {
      content: { "text/event-stream": { schema: z.string().openapi({ example: 'event: change\ndata: {"clientId":"a","changeId":"1","ops":[],"seq":1}\nid: Xk3v9QaB:1\n\n' }) } },
      description: "Server-sent events",
    },
    404: error("Survey not found"),
    429: error("The survey already has as many streams as it may have"),
    ...refused,
  },
});
