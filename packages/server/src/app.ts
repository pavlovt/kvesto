import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { gzipSync } from "node:zlib";
import type { Context } from "hono";
import { OpenAPIHono } from "@hono/zod-openapi";
import { Scalar } from "@scalar/hono-api-reference";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { requestId } from "hono/request-id";
import { secureHeaders } from "hono/secure-headers";
import { streamSSE } from "hono/streaming";
import {
  applyOps,
  diffSurvey,
  type LiveChange,
  type SequencedChange,
  answerLimitIssues,
  checkQuestionTypes,
  collectHidden,
  maskResponse,
  piiQuestions,
  walkElements,
  surveyAvailability,
  matchesAnyTrigger,
  inSample,
  surveyLimitIssues,
  type AnswerLimits,
  type SurveyLimits,
  textOf,
  type ClosedReason,
  responsesToCsv,
  resolveLogic,
  surveyExpressions,
  scoreSurvey,
  fileRules,
  isFileLike,
  findElement,
  allQuestions,
  buildReport,
  DEFAULT_REPORT_MINIMUM,
  type ReportConfig,
  registerQuestionType,
  formatBytes,
  unknownFunctions,
  validateAnswers,
  validateFile,
  type CustomValidators,
  type ExpressionFunctions,
  type QuestionTypeDefinition,
  type Answers,
  type SurveyResponse,
  type Survey,
  SEED_PATTERN,
  hasRandomGroups,
  matchingQuotas,
  refusalOf,
  medianSeconds,
  qualityFlags,
  qualityReport,
  generateResponses,
  newSeed,
  randomizeSurvey,
  SurveySchema,
} from "@kvesto/core";
import { responseMails, type SendMail } from "./mail.js";
import { openAccess, type Authorize, type KvestoAction } from "./auth.js";
import {
  clientAddress,
  DEFAULT_BUDGETS,
  memoryRateLimitStore,
  startTime,
  startToken,
  type BudgetName,
  type ClientAddressOptions,
  type RateLimitOptions,
  type VerifyChallenge,
} from "./abuse.js";
import { QuotaFullError, ResponseCompleteError, SurveyFullError, type QuotaLimit, type RespondentRecord, type SurveyRepository } from "./repository.js";
import * as routes from "./routes.js";
import { getGuarded, guardOutboundUrl, OutboundUrlError, readCapped } from "./outbound.js";
import { APP_CSP, APP_CSS, APP_JS, appBundles, appPage } from "./selfhosted.js";
import { EMBED_JS, HOSTED_CSP, fullBundle, hostedAssets, hostedLocale, hostedPage, PAGE_CSS, RUN_JS, SW_JS } from "./hosted.js";
import { checkUploadType, fileUrlValid, imageSize, mediaDuration, safeFileName, signFileUrl } from "./uploads.js";
import { ROLE_ACTIONS, newToken, type TokenStore } from "./tokens.js";
import { isUniqueViolation, roleCovers, roleOf, slugOf, userOf, workspaceOf, type LocalAccountStore, type User, type WorkspaceStore } from "./workspaces.js";
import { clearSession, issueSession, LOCAL_SUBJECT, sameOriginWrite } from "./oidc.js";
import { hashPassword, NO_ACCOUNT_HASH, sameSecret, verifyPassword } from "./local-accounts.js";
import type { LibraryStore, ReportStore, ResponseReview, ReviewStore, SurveyScope } from "./repository.js";
import { applicableSteps, emptyReview, pendingStep, reviewStatuses, type WorkflowStep } from "./reviews.js";
import { newReportToken, parseReportToken } from "./reports.js";
import { fillMessage, newInviteToken, parseInviteToken, EMAIL, PHONE, type Channel, type Contact, type Invite, type InvitationStore, type SendMessage } from "./invitations.js";
import { actorOf, createAuditLog, setActor, type AuditEntry, type AuditStore } from "./audit.js";
import { createWebhookDispatcher, newWebhookSecret, type WebhookEvent, type WebhookOptions } from "./webhooks.js";
import { SEALED_PREFIX } from "./encryption.js";
import { liveHub, parseLivePosition } from "./live.js";

export interface UploadOptions {
  /** Bytes all of a survey's uploads may take. Default: no limit. */
  surveyQuota?: number;
  /** Bytes the files of one response may take. Default: no limit. */
  responseQuota?: number;
  /** Files no response refers to are deleted by `app.uploads.sweep()` once they are this old. Default one day. */
  orphanAfterSeconds?: number;
  /** Run `sweep()` this often (in seconds). Default: never on its own. */
  sweepEverySeconds?: number;
  /**
   * Scan each upload (antivirus). Return true to keep it, or false or a reason to refuse it (422). Throwing refuses it
   * too, as a server error.
   */
  scanFile?: (file: { name: string; type: string; size: number; surveyId: string; questionId: string }, bytes: Uint8Array) => boolean | string | Promise<boolean | string>;
  /** Hand out signed file URLs that stop working after this many seconds, instead of permanent ones. */
  signedUrls?: { ttlSeconds: number };
}

/** What `createApp({ logger })` takes: `console` fits, and so do pino, winston and the like. */
export interface Logger {
  error(...args: unknown[]): void;
  warn(...args: unknown[]): void;
}

export interface CreateAppOptions {
  repository: SurveyRepository;
  /**
   * CORS origin(s) for the respondent routes (loading a survey, submitting and resuming responses, uploads, the
   * hosted page). Default "*" so surveys can be embedded on any site. Pass false for no CORS.
   */
  cors?: string | string[] | false;
  /**
   * CORS origin(s) for the admin routes (editing surveys, reading responses, exports, webhooks), such as your
   * editor's and dashboard's origins. Default none: only pages on the server's own origin can call them.
   */
  adminCors?: string | string[] | false;
  /**
   * Lower the size limits: survey documents (`SURVEY_LIMITS`), answers (`ANSWER_LIMITS`), and request bodies in
   * bytes (default 5 MB for surveys, 1 MB for responses and other JSON).
   */
  limits?: { survey?: Partial<SurveyLimits>; answers?: Partial<AnswerLimits>; surveyBytes?: number; jsonBytes?: number };
  /**
   * Rate limits: `true` for the defaults (`DEFAULT_BUDGETS`), or a store (shared, such as Redis, when you run several
   * servers) and budgets. Over a budget the server answers 429 with `Retry-After`. Off unless set; the
   * `kvesto-server` command turns it on.
   */
  rateLimit?: boolean | RateLimitOptions;
  /** Where the client's address comes from: `trustProxy` (proxies allowed to set X-Forwarded-For) or `clientIp`. */
  clientAddress?: ClientAddressOptions;
  /** Checks CAPTCHA tokens for surveys with `settings.antiSpam.challenge`, e.g. `turnstileChallenge(secret)`. */
  verifyChallenge?: VerifyChallenge;
  /**
   * Signs the "loaded at" tokens that `settings.antiSpam.minSeconds` checks. Default: random for this process, so
   * set one when several servers share the work or restarts are common.
   */
  signingSecret?: string;
  /** Upload limits and checks beyond each question's `accept` and `maxSize`. */
  uploads?: UploadOptions;
  /**
   * The audit log of admin requests, kept when the repository can store it (the Drizzle one can). `onAudit` gets each
   * entry, e.g. to forward it to a SIEM; `false` turns the log off.
   */
  audit?: false | { onAudit?: (entry: AuditEntry) => void | Promise<void> };
  /** Run `app.privacy.purge()` (deleting responses older than each survey's `retentionDays`) this often, in seconds. */
  purgeEverySeconds?: number;
  /** Serve /openapi.json and the /docs UI. Default true. */
  docs?: boolean;
  /**
   * Serve the self-hosted app at `/app`: the survey list, the editor and the results in one page, on this origin
   * (needs `@kvesto/editor` and `@kvesto/dashboard` installed next to the server). Default false.
   */
  app?: boolean | { title?: string };
  /**
   * Sign-in with an email and password kept by this server (M85), for deployments with no identity provider. Off
   * unless set. `authorize` must include `userAuth` with the same `sessionSecret`.
   */
  localAccounts?: {
    /** Signs the session cookie: a long random string. */
    sessionSecret: string;
    /** How long a session lasts. Default 8 hours. */
    sessionSeconds?: number;
    /** Origins (besides the server's own and `publicUrl`'s) whose pages may sign in. */
    trustedOrigins?: string[];
    /** Allows `POST /setup` to create the first owner, while there are no users. Make one with `newSetupCode()`. */
    setupCode?: string;
    /** Default 12. */
    minPasswordLength?: number;
    /** There is another sign-in at `auth/login` (`oidcLogin`), so the app offers it too. */
    externalSignIn?: boolean;
  };
  /** Largest accepted upload in bytes, whatever a question allows. Default 10 MB. */
  maxFileSize?: number;
  /**
   * Where the app writes its warnings and errors (a failed request, a webhook or an email that could not be sent).
   * Default `console`. Each call gets a message that starts with `[kvesto]`, and often the error after it.
   */
  logger?: Logger;
  /**
   * Who may do what. Called before every API action (not for /health or the docs).
   * Use `apiKeyAuth({ keys })`, or your own check. Without it every request is
   * allowed and a warning is logged; pass `openAccess` to allow everything quietly.
   */
  authorize?: Authorize;
  /** Functions for surveys' `custom` validators, by name: the same ones the runner uses. */
  validators?: CustomValidators;
  /** Functions surveys' expressions may call, by name: the same ones the runner uses. */
  functions?: ExpressionFunctions;
  /**
   * Custom question types (`x-…`), registered with `registerQuestionType`: the same ones the runner uses, so
   * surveys using them can be saved and their answers are validated with the type's `validate`.
   */
  questionTypes?: QuestionTypeDefinition[];
  /**
   * Checks what a custom type can't check from the answer alone, because it needs a provider or a database: a
   * payment is paid, a booking exists. Called once for each completed response, after the other checks and before it
   * is stored, with every answer given; return the problems (an empty list accepts). Partial responses are not
   * checked. `@kvesto/payments` and `@kvesto/scheduling` make one each; pass a list to use several. A verifier given
   * as `{ verify, commit, release }` has its `commit` called only once every verifier has accepted the answers and the
   * response is ready to be stored, to use up what they checked (a payment can pay for one response). Its optional
   * `release` gives that back: it is called when a later verifier's `commit` refuses or the response can't be stored
   * (a quota or the survey filled up, a database error), so neither costs the respondent their payment or booking.
   * When a completed response is edited (`settings.allowEdit`), all three also get its stored answers as a third
   * argument: what those hold was used up by this response already, so a verifier skips it (doesn't check it, use it
   * up again or give it back).
   */
  verifyAnswers?: AnswerVerifier | AnswerVerifier[];
  /**
   * Remote choice sources (M45), by the name a survey uses in `choicesFrom: { source }`. The server fetches the
   * URL through the same checks as webhooks (`webhooks.outbound`), so a survey can only ask for what the host listed.
   */
  choiceSources?: Record<string, ChoiceSourceConfig>;
  /** How the server fetches choice sources (default `fetch`). */
  choiceFetch?: typeof fetch;
  /** How webhooks are sent (fetch, retry delays, allowed URLs). */
  webhooks?: WebhookOptions;
  /**
   * Called after a response is stored: "response.completed" when it is submitted, "response.updated" when a
   * partial one is saved. For in-process integrations; errors are logged, never shown to the respondent.
   */
  onResponse?: (event: WebhookEvent, response: SurveyResponse, survey: Survey) => void | Promise<void>;
  /**
   * Sends an email, for `settings.notify` (owners are told about each completed response) and
   * `settings.autoresponder` (the respondent gets a message). Without it those settings do nothing. A failure is
   * logged and never reaches the respondent.
   */
  sendMail?: SendMail;
  /**
   * Sends an invitation or reminder (M56) by email or SMS: plug in an SMTP client, an SMS service, anything. Without
   * it email goes through `sendMail` and SMS is not available. A failure counts that message as failed.
   */
  sendMessage?: SendMessage;
  /** The address people open this server at, for the links in emails. Default: the address of the request. */
  publicUrl?: string;
  /**
   * Who is answering: a stable id from the host's session or token, or null for nobody. Kept with each response
   * (as `respondentId`, unless the survey is anonymous), and needed for `settings.requireRespondent` and
   * `settings.oneResponsePer: "respondent"`.
   */
  identifyRespondent?: (c: Context) => string | null | undefined | Promise<string | null | undefined>;
  /**
   * The key for the respondent and browser hashes that `oneResponsePer` compares. Set a long random secret so
   * nobody with the database can test guessed ids against the hashes. Default: a fixed key.
   */
  respondentSecret?: string;
}

/** `stored`: the answers a completed response being edited has now (see `CreateAppOptions.verifyAnswers`). */
type VerifyAnswers = (survey: Survey, answers: Answers, stored?: Answers) => AnswerProblem[] | Promise<AnswerProblem[]>;

/** A check of a completed response's answers (see `CreateAppOptions.verifyAnswers`). */
export type AnswerVerifier =
  | VerifyAnswers
  | { verify: VerifyAnswers; commit?: VerifyAnswers; release?: (survey: Survey, answers: Answers, stored?: Answers) => void | Promise<void> };

/** One answer `verifyAnswers` refuses. */
export interface AnswerProblem {
  questionId: string;
  message: string;
}

/** A remote list of choices the server may fetch for surveys. */
export interface ChoiceSourceConfig {
  /** `{name}` is replaced by the parameter of that name, URL-encoded: `https://api.example.com/cities?region={region}`. */
  url: string;
  /** Where the array is in the JSON answer, as dotted keys (`data.items`). Default: the answer itself. */
  items?: string;
  /** The keys of an item holding its value and label. Items may also be plain strings. Defaults `value` and `label`. */
  valueField?: string;
  labelField?: string;
  /** How long an answer is kept (seconds). Default 300. */
  cacheSeconds?: number;
}

const CLOSED: Record<ClosedReason, [401 | 403 | 409, string]> = {
  "not-open": [403, "This survey isn't open yet"],
  closed: [403, "This survey is closed"],
  full: [409, "This survey has all the responses it takes"],
  answered: [409, "This survey takes one response per person, and there is one already"],
  "sign-in": [401, "This survey needs a signed-in respondent"],
};
const BROWSER_ID = /^[A-Za-z0-9_-]{16,64}$/;

/** The routes respondents use, which any site may call (`cors`). Everything else is an admin route (`adminCors`). */
const PUBLIC_ROUTES: [string, RegExp][] = [
  ["GET", /\/health(\/ready)?$/],
  ["GET", /\/surveys\/[^/]+$/],
  ["POST", /\/surveys\/[^/]+\/responses$/],
  ["PATCH", /\/surveys\/[^/]+\/responses\/[^/]+$/],
  ["POST", /\/surveys\/[^/]+\/responses\/[^/]+\/(?:resume|mine|forget)$/],
  ["POST", /\/surveys\/[^/]+\/files$/],
  ["POST", /\/surveys\/[^/]+\/choice-sources\/[^/]+$/],
  ["POST", /\/surveys\/[^/]+\/quota-check$/],
  ["POST", /\/targeting$/],
  ["GET", /\/surveys\/[^/]+\/files\/[^/]+$/],
  ["GET", /\/s\/[^/]+(?:\/[^/]+)?$/],
  ["GET", /\/l\/[^/]+$/],
  // A shared report (M61) is opened with its own token, checked in the handler.
  ["GET", /\/reports\/shared$/],
  // An invitation's unsubscribe token (M56) allows it.
  ["POST", /\/surveys\/[^/]+\/unsubscribe$/],
];
export function isRespondentRoute(method: string, path: string): boolean {
  const m = method === "HEAD" ? "GET" : method;
  return PUBLIC_ROUTES.some(([pm, re]) => pm === m && re.test(path));
}
const originIn = (list: string | string[] | false, origin: string): string | null => {
  if (list === false) return null;
  const all = Array.isArray(list) ? list : [list];
  return all.includes("*") ? "*" : all.includes(origin) ? origin : null;
};

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,100}$/;
const CLIENT_META = ["browserId", "honeypot", "start", "challenge", "test", "quality", "idempotencyKey"];
/** The response's meta without what the client sends only for checks (browser id, honeypot, start token, CAPTCHA). */
function withoutBrowserId<T extends { meta?: Record<string, unknown> }>(input: T): T {
  if (!input.meta) return input;
  const meta: Record<string, unknown> = Object.fromEntries(Object.entries(input.meta).filter(([k]) => !CLIENT_META.includes(k)));
  // Times per page and question (M59): keep only what is a plausible number of seconds, and not too many of them.
  if ("timings" in meta) {
    const raw = meta.timings;
    const kept =
      raw && typeof raw === "object" && !Array.isArray(raw)
        ? Object.entries(raw).filter(([, v]) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 86_400).slice(0, 200)
        : [];
    if (kept.length) meta.timings = Object.fromEntries(kept);
    else delete meta.timings;
  }
  if (Object.keys(meta).length === Object.keys(input.meta).length && meta.timings === input.meta.timings) return input;
  return { ...input, meta: Object.keys(meta).length ? meta : undefined };
}

/** The path of the first string in the answers that would be read as an encrypted value, if any. */
function sealedLookingPath(v: unknown, path: (string | number)[] = []): (string | number)[] | null {
  if (typeof v === "string") return v.startsWith(SEALED_PREFIX) ? path : null;
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) {
      const found = sealedLookingPath(v[i], [...path, i]);
      if (found) return found;
    }
  } else if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) {
      const found = sealedLookingPath(x, [...path, k]);
      if (found) return found;
    }
  }
  return null;
}

/** Which rate-limit budget a request uses, if any. */
function budgetFor(method: string, path: string): BudgetName | null {
  if (method === "OPTIONS") return null;
  if (method === "POST" && /\/surveys\/[^/]+\/responses$/.test(path)) return "response:create";
  if ((method === "PATCH" && /\/responses\/[^/]+$/.test(path)) || (method === "POST" && /\/responses\/[^/]+\/(?:resume|mine|forget)$/.test(path))) return "response:update";
  if (method === "POST" && /\/surveys\/[^/]+\/(?:files|quota-check|choice-sources\/[^/]+)$/.test(path)) return "file:upload";
  if (method === "POST" && /\/targeting$/.test(path)) return "file:upload";
  // Reads every response of the survey on each call.
  if (method === "GET" && /\/reports\/shared$/.test(path)) return "admin";
  return isRespondentRoute(method, path) ? null : "admin";
}

/** The declared hidden fields' values in a response's `meta.hidden`: strings only, cut to 500 characters. */
function hiddenOf(survey: Survey, meta: Record<string, unknown> | undefined): Record<string, string> {
  const given = meta?.hidden;
  if (!given || typeof given !== "object") return {};
  const strings = Object.fromEntries(Object.entries(given).filter(([, v]) => typeof v === "string")) as Record<string, string>;
  return collectHidden(survey, strings);
}

/** The response with only the declared hidden fields kept in `meta.hidden`. */
function withHidden<T extends { meta?: Record<string, unknown> }>(input: T, hidden: Record<string, string>): T {
  if (!input.meta?.hidden) return input;
  const { hidden: _given, ...meta } = input.meta;
  const next = { ...meta, ...(Object.keys(hidden).length ? { hidden } : {}) };
  return { ...input, ...(Object.keys(next).length ? { meta: next } : { meta: undefined }) };
}

/** `name:value` query values as an object; names must be ids (letters, digits, - and _). */
function pairs(values: string[] | undefined): Record<string, string> {
  return Object.fromEntries(
    (values ?? [])
      .filter((v) => v.includes(":"))
      .map((v) => [v.slice(0, v.indexOf(":")), v.slice(v.indexOf(":") + 1)] as const)
      .filter(([k]) => /^[A-Za-z0-9_-]+$/.test(k)),
  );
}

const encodeCursor = (r: { createdAt: string; id: string }) => Buffer.from(`${r.createdAt}|${r.id}`).toString("base64url");
function decodeCursor(cursor: string): { createdAt: string; id: string } | undefined {
  const [createdAt, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  return createdAt && id && /^\d{4}-\d{2}-\d{2}T/.test(createdAt) ? { createdAt, id } : undefined;
}

/** Whether the client says a time limit ran out. Only a claim: see `lateFor` in `createApp` for when it is believed. */
function timedOut(survey: Survey, meta: Record<string, unknown> | undefined): boolean {
  const claimed = Boolean((meta?.quiz as { timedOut?: unknown } | undefined)?.timedOut ?? meta?.timedOut);
  return claimed && timeLimitOf(survey) !== null;
}

/** The shortest time limit of the survey (its quiz's or a page's) in seconds: the soonest one can run out. */
function timeLimitOf(survey: Survey): number | null {
  const limits = [survey.settings?.quiz?.timeLimit, ...survey.pages.map((p) => p.timeLimit)].filter((t): t is number => typeof t === "number" && t > 0);
  return limits.length ? Math.min(...limits) : null;
}

/** The meta without a claim that a time limit ran out. */
function withoutTimeout(meta: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!meta) return meta;
  const { timedOut: _claim, ...rest } = meta;
  const quiz = rest.quiz as Record<string, unknown> | undefined;
  if (quiz && typeof quiz === "object" && "timedOut" in quiz) {
    const { timedOut: _q, ...left } = quiz;
    rest.quiz = left;
  }
  return rest;
}

/** Clock difference allowed between the server that signed the start time and the one checking a time-out. */
const TIMEOUT_SLACK_MS = 5_000;

/** The response with its quiz score worked out here, never taken from the client. */
function withQuiz<T extends { meta?: Record<string, unknown> }>(
  survey: Survey,
  input: T,
  answers: Answers,
  hidden: Record<string, string>,
  partial: boolean,
): T {
  const quiz = survey.settings?.quiz;
  const { quiz: _given, ...meta } = input.meta ?? {};
  if (!quiz || partial) return input.meta?.quiz ? { ...input, meta } : input;
  const logic = resolveLogic(survey, answers, Object.keys(hidden).length ? { hidden } : {});
  const s = scoreSurvey(survey, logic.answers, logic.visibleQuestions);
  return {
    ...input,
    meta: {
      ...meta,
      quiz: {
        score: s.score,
        max: s.max,
        ...(s.passed !== undefined ? { passed: s.passed } : {}),
        ...(timedOut(survey, input.meta) ? { timedOut: true } : {}),
        released: quiz.releaseScores !== "manual",
      },
    },
  };
}

/** A respondent's reply: an unreleased quiz result is not theirs to see yet. */
function forRespondent<T extends { meta?: Record<string, unknown> | undefined }>(response: T): T {
  const quiz = response.meta?.quiz as { released?: boolean } | undefined;
  return quiz?.released === false ? ({ ...response, meta: { ...response.meta, quiz: { released: false } } } as T) : response;
}

const ANSWER_KEYS = new Set(["correctAnswer", "points", "partialCredit", "penalty", "feedback"]);

/**
 * The survey without its quiz answer keys. Done only when the score is released by hand and nothing in the survey
 * works the score out in the browser; otherwise the browser needs the keys, and they are public.
 */
function withoutAnswerKeys(survey: Survey): Survey {
  const quiz = survey.settings?.quiz;
  if (quiz?.releaseScores !== "manual" || surveyExpressions(survey).some((t) => /\b(?:max)?[sS]core\s*\(/.test(t))) return survey;
  return JSON.parse(
    JSON.stringify(survey, (key, value) => (ANSWER_KEYS.has(key) || (key === "score" && typeof value === "number") ? undefined : value)),
  ) as Survey;
}

/** The stored form of a resume token's secret. */
const hashSecret = (secret: string) => createHash("sha256").update(secret).digest("hex");

/** The first Accept-Language tag the survey is translated into, else its default locale. */
function preferredLocale(header: string | undefined, survey: Survey): string | undefined {
  const offered = new Set([survey.defaultLocale ?? "en", ...(survey.locales ?? [])]);
  const tags = (header ?? "")
    .split(",")
    .map((part) => part.split(";")[0]!.trim())
    .filter(Boolean);
  for (const tag of tags) {
    if (offered.has(tag)) return tag;
    const lang = tag.split("-")[0]!;
    if (offered.has(lang)) return lang;
  }
  return survey.defaultLocale;
}

/** Types a browser may show inline. Anything else is served as a download, so an uploaded page can't run as this origin. */
const INLINE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf", "text/plain"]);

/**
 * Build the Kvesto REST API as a Hono app. Mount it anywhere:
 * `parent.route("/api/kvesto", createApp({ repository }))`, or serve it
 * standalone (see serve.ts). Runs on Node, Bun, Deno and edge runtimes
 * given a compatible repository.
 */
export function createApp(options: CreateAppOptions) {
  const log = options.logger ?? console;
  const repo = options.repository;
  const live = liveHub();
  /** Event streams one survey may have at a time, and changes one of them may have waiting to be sent. */
  const LIVE_MAX_STREAMS = 100;
  const LIVE_MAX_WAITING = 1000;
  const dispatcher = createWebhookDispatcher(repo, options.webhooks, log);
  /** Tell webhooks and `onResponse` about a stored response, without delaying the reply. */
  const notify = (survey: Survey, response: SurveyResponse) => {
    const event: WebhookEvent = response.status === "partial" ? "response.updated" : "response.completed";
    void (async () => {
      try {
        await options.onResponse?.(event, response, survey);
      } catch (e) {
        log.error("[kvesto] onResponse failed", e);
      }
      try {
        // Webhooks never carry `pii` answers: receivers can fetch them with a key that may read them.
        await dispatcher.emit(survey, event, maskResponse(survey, response));
      } catch (e) {
        log.error("[kvesto] queuing webhooks failed", e);
      }
    })();
  };
  /** Email about a response that has just been completed (see `sendMail`). */
  const mail = (c: Context, survey: Survey, response: SurveyResponse) => {
    const send = options.sendMail;
    if (!send || (!survey.settings?.notify && !survey.settings?.autoresponder)) return;
    const origin = (options.publicUrl ?? new URL(c.req.url).origin).replace(/\/$/, "");
    const link = `${origin}/surveys/${encodeURIComponent(survey.id)}/responses/${encodeURIComponent(response.id)}`;
    void (async () => {
      for (const m of responseMails(survey, response, link)) {
        try {
          await send(m);
        } catch (e) {
          log.error("[kvesto] sending an email failed", e);
        }
      }
    })();
  };
  for (const type of options.questionTypes ?? []) registerQuestionType(type);

  /**
   * Whether the survey takes this response now (its availability settings), and who it is from. `creating` for a
   * new response, `completing` when it is submitted.
   */
  const admit = async (
    c: Context,
    survey: Survey,
    meta: Record<string, unknown> | undefined,
    { creating, completing, invite }: { creating: boolean; completing: boolean; invite?: { id: string; contactId: string } },
  ): Promise<{ respondent: RespondentRecord } | { status: 400 | 401 | 403 | 409; body: { error: string; reason?: ClosedReason } }> => {
    const s = survey.settings ?? {};
    const given = options.identifyRespondent ? await options.identifyRespondent(c) : null;
    const id = typeof given === "string" && given.length > 0 && given.length <= 200 ? given : null;
    const hash = (kind: string, value: string) =>
      createHmac("sha256", options.respondentSecret ?? "kvesto-respondent").update(`${survey.id}\0${kind}\0${value}`).digest("hex");
    let key: string | null = null;
    if (creating && s.oneResponsePer === "respondent" && id) key = hash("respondent", id);
    if (creating && s.oneResponsePer === "browser") {
      const browser = meta?.browserId;
      if (typeof browser !== "string" || !BROWSER_ID.test(browser)) {
        return { status: 400, body: { error: "This survey takes one response per browser: send meta.browserId (the runner does)" } };
      }
      key = hash("browser", browser);
    }
    // A personal link works once: a second response from it (draft or not) is refused by the unique key. A draft gets
    // the key when it starts, so finishing it without the header still uses the link up.
    if (creating && invite && !key) key = hash("invite", invite.id);
    const counted = s.maxResponses !== undefined && (creating || completing);
    const available = surveyAvailability(survey, {
      ...(counted ? { completeResponses: await repo.countResponses(survey.id) } : {}),
      answered: key ? await repo.hasRespondent(survey.id, key) : false,
      identified: id !== null,
    });
    if (!available.open) {
      const [status, error] = CLOSED[available.reason];
      return { status, body: { error, reason: available.reason } };
    }
    return { respondent: { id: s.anonymous ? null : (id ?? (invite ? `contact:${invite.contactId}` : null)), key } };
  };
  /** A second response with the same respondent key, stored at the same moment, fails the unique index. */
  const duplicate = isUniqueViolation;
  const maxFileSize = options.maxFileSize ?? 10 * 1024 * 1024;
  const app = new OpenAPIHono({
    defaultHook: (result, c) => {
      if (!result.success) {
        const issues = result.error.issues.map((i) => ({
          path: i.path.filter((p): p is string | number => typeof p !== "symbol"),
          message: i.message,
        }));
        return c.json({ error: "Validation failed", issues }, 400);
      }
    },
  });

  // Every response carries a request id, and errors are logged under it instead of being shown.
  app.use("*", requestId());
  // Retries live in timers, which a restart loses: requests pick up what was left waiting.
  app.use("*", async (_c, next) => {
    dispatcher.poll();
    await next();
  });
  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse();
    const id = c.get("requestId");
    log.error(`[kvesto] request ${id} failed:`, err);
    return c.json({ error: "Internal server error", requestId: id }, 500);
  });

  // Secure headers on everything. The hosted page may be framed by any site (its CSP says so); nothing else may.
  app.use("*", secureHeaders({ xFrameOptions: false, crossOriginResourcePolicy: false, strictTransportSecurity: false, referrerPolicy: "strict-origin-when-cross-origin" }));
  app.use("*", async (c, next) => {
    await next();
    const h = c.res.headers;
    const path = c.req.path;
    h.set("Cross-Origin-Resource-Policy", isRespondentRoute(c.req.method, path) ? "cross-origin" : "same-origin");
    if (!/\/s\/[^/]+(?:\/[^/]+)?$/.test(path)) h.set("X-Frame-Options", "DENY");
    // The API reference page loads its UI from a CDN, so it keeps its own defaults.
    if (!h.has("content-security-policy") && !/\/docs$/.test(path)) h.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
    const https = new URL(c.req.url).protocol === "https:" || c.req.header("x-forwarded-proto") === "https";
    if (https) h.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  });

  // CORS by route: respondent routes for any site, admin routes only for the origins you list.
  const publicCors = options.cors ?? "*";
  const adminCors = options.adminCors ?? false;
  if (adminCors !== false && originIn(adminCors, "") === "*") {
    log.warn(
      "[kvesto] adminCors allows any origin: any website can call the admin API from a browser that has a key. " +
        "List your editor's and dashboard's origins instead.",
    );
  }
  if (publicCors !== false || adminCors !== false) {
    app.use(
      "*",
      cors({
        exposeHeaders: ["X-Kvesto-Start", "X-Kvesto-Live-Seq", "X-Request-Id", "Retry-After"],
        origin: (origin, c) => {
          // A preflight asks for the method it is about to use.
          const method = c.req.method === "OPTIONS" ? (c.req.header("access-control-request-method") ?? "GET") : c.req.method;
          return originIn(isRespondentRoute(method, c.req.path) ? publicCors : adminCors, origin);
        },
      }),
    );
  }

  // The audit log: after each admin request, one entry with who, what, the outcome and where from.
  const auditStore = options.audit !== false && "appendAudit" in repo ? (repo as unknown as AuditStore) : null;
  const auditLog = auditStore ? createAuditLog(auditStore, options.audit ? options.audit.onAudit : undefined, log) : null;
  // Live co-editing sends a change per keystroke: its accepted changes are recorded as a session, the first one per
  // person and survey and then at most one every 10 minutes (refused ones always). Kept in this process.
  const LIVE_AUDIT_MS = 10 * 60 * 1000;
  const liveAudited = new Map<string, number>();
  const liveSessionSeen = (actor: string, surveyId: string | null): boolean => {
    const now = Date.now();
    const key = `${actor}\u0000${surveyId}`;
    const last = liveAudited.get(key);
    if (last !== undefined && now - last < LIVE_AUDIT_MS) return true;
    if (liveAudited.size > 10_000) for (const [k, at] of liveAudited) if (now - at >= LIVE_AUDIT_MS) liveAudited.delete(k);
    liveAudited.set(key, now);
    return false;
  };
  if (auditLog) {
    app.use("*", async (c, next) => {
      await next();
      const action = (c as unknown as { get(k: string): unknown }).get("kvestoAction") as string | undefined;
      if (!action || isRespondentRoute(c.req.method, c.req.path)) return;
      const actor = actorOf(c) ?? "unknown";
      const surveyId = c.req.path.match(/\/surveys\/([^/]+)/)?.[1]?.replace(/\.csv$/, "") ?? null;
      if (c.req.method === "POST" && /^\/surveys\/[^/]+\/live$/.test(c.req.path) && c.res.ok && liveSessionSeen(actor, surveyId)) return;
      try {
        await auditLog.write({
          at: new Date().toISOString(),
          actor,
          action,
          method: c.req.method,
          path: c.req.path,
          surveyId,
          status: c.res.status,
          ip: clientAddress(c, options.clientAddress),
          requestId: c.get("requestId"),
        });
      } catch (e) {
        log.error("[kvesto] writing the audit log failed", e);
      }
    });
  }

  // Rate limits, per address (and survey for the respondent budgets).
  const ipOf = (c: Context) => clientAddress(c, options.clientAddress);
  const limiter = options.rateLimit
    ? {
        store: (typeof options.rateLimit === "object" && options.rateLimit.store) || memoryRateLimitStore(),
        budgets: { ...DEFAULT_BUDGETS, ...(typeof options.rateLimit === "object" ? options.rateLimit.budgets : {}) },
      }
    : null;
  if (limiter) {
    app.use("*", async (c, next) => {
      const name = budgetFor(c.req.method, c.req.path);
      if (!name) return next();
      const budget = limiter.budgets[name];
      const surveyId = name === "admin" ? "" : (c.req.path.match(/\/surveys\/([^/]+)/)?.[1] ?? "");
      const { count, resetAt } = await limiter.store.hit(`${name}:${ipOf(c)}:${surveyId}`, budget.windowSeconds * 1000);
      if (count > budget.limit) {
        const retry = Math.max(1, Math.ceil((resetAt - Date.now()) / 1000));
        return c.json({ error: "Too many requests, try again later" }, 429, { "retry-after": String(retry) });
      }
      await next();
    });
  }
  // Duplicate detection counts in the same store (or its own one when rate limits are off).
  const spamStore = limiter?.store ?? memoryRateLimitStore();
  const signingSecret = options.signingSecret ?? randomBytes(32).toString("hex");
  /**
   * Whether a claimed time-out is believed: only when the signed start time (sent back as `meta.start`; for a draft,
   * the one it was created with, else when it was created) shows that the survey's shortest time limit has passed.
   */
  const lateFor = (survey: Survey, meta: Record<string, unknown> | undefined, draft?: { meta?: Record<string, unknown>; createdAt: string }) => {
    if (!timedOut(survey, meta)) return false;
    const started = startTime(signingSecret, survey.id, meta?.start) ?? startTime(signingSecret, survey.id, draft?.meta?.start) ?? (draft ? Date.parse(draft.createdAt) : null);
    return started !== null && Date.now() - started >= timeLimitOf(survey)! * 1000 - TIMEOUT_SLACK_MS;
  };

  /**
   * Bot friction from `settings.antiSpam`: the honeypot on every save, and on submission the minimum time (from the
   * signed start token, or when a partial response was created) and the CAPTCHA.
   */
  const spamCheck = async (
    c: Context,
    survey: Survey,
    meta: Record<string, unknown> | undefined,
    { completing, createdAt }: { completing: boolean; createdAt?: string },
  ): Promise<{ status: 400; body: { error: string; reason?: "spam" } } | null> => {
    const rules = survey.settings?.antiSpam;
    if (!rules) return null;
    const spam = (error: string) => ({ status: 400 as const, body: { error, reason: "spam" as const } });
    if (rules.honeypot && typeof meta?.honeypot === "string" && meta.honeypot !== "") return spam("Refused as spam");
    if (!completing) return null;
    if (rules.minSeconds) {
      const started = startTime(signingSecret, survey.id, meta?.start) ?? (createdAt ? Date.parse(createdAt) : null);
      if (started === null || Date.now() - started < rules.minSeconds * 1000) return spam("Submitted too fast");
    }
    if (rules.challenge) {
      if (!options.verifyChallenge) throw new Error(`Survey "${survey.id}" needs a challenge, but createApp() has no verifyChallenge`);
      const token = meta?.challenge;
      if (typeof token !== "string" || token === "" || token.length > 4096 || !(await options.verifyChallenge(c, token, ipOf(c)))) {
        return spam("The challenge was not passed");
      }
    }
    return null;
  };
  /** Whether the same answers came from the same address and browser within `antiSpam.duplicateWindow`. */
  const isDuplicate = async (c: Context, survey: Survey, answers: Answers) => {
    const window = survey.settings?.antiSpam?.duplicateWindow;
    if (!window) return false;
    const print = createHash("sha256").update(`${ipOf(c)}\0${c.req.header("user-agent") ?? ""}\0${JSON.stringify(answers)}`).digest("hex");
    return (await spamStore.hit(`duplicate:${survey.id}:${print}`, window * 1000)).count > 1;
  };
  const DUPLICATE = { error: "The same answers were just submitted", reason: "duplicate" as const };

  // ── Uploads ──
  const FILE_PATH = /\/surveys\/([^/?]+)\/files\/([^/?]+)$/;
  /**
   * The survey and file ids of a URL that is one of this server's files: a path (`/surveys/S/files/F`), or an absolute
   * URL on `publicUrl`'s origin or the request's. A respondent's URL to any other host is not ours. With neither origin
   * known (the purge, without `publicUrl`) any host passes, so the files of a purged response are still removed.
   */
  const FILE_BASE = "http://file.invalid";
  const ownFile = (url: string, origin?: string): RegExpExecArray | null => {
    let u: URL;
    try {
      u = new URL(url, FILE_BASE);
    } catch {
      return null;
    }
    const relative = u.origin === FILE_BASE && /^\/(?![/\\])/.test(url);
    const own = [origin, options.publicUrl ? new URL(options.publicUrl).origin : undefined].filter((o): o is string => !!o);
    if (!relative && own.length && !own.includes(u.origin)) return null;
    if (!relative && !/^https?:$/.test(u.protocol)) return null;
    return FILE_PATH.exec(u.pathname);
  };
  const originOfRequest = (c: Context) => new URL(c.req.url).origin;
  /** A file's URL, signed for `uploads.signedUrls.ttlSeconds` when that is on. */
  const fileUrl = (url: string, surveyId: string, fileId: string) => {
    const ttl = options.uploads?.signedUrls?.ttlSeconds;
    return ttl ? `${url.split("?")[0]}?${signFileUrl(signingSecret, surveyId, fileId, Math.floor(Date.now() / 1000) + ttl)}` : url;
  };
  /** The same answers with every file URL of this server signed again, for admins reading them later. */
  const resignFiles = <T extends SurveyResponse>(response: T, origin?: string): T => {
    if (!options.uploads?.signedUrls) return response;
    const visit = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(visit);
      if (!v || typeof v !== "object") return v;
      const o = v as Record<string, unknown>;
      const m = typeof o.url === "string" ? ownFile(o.url, origin) : null;
      if (m && m[1] === response.surveyId) return { ...o, url: fileUrl(o.url as string, m[1]!, decodeURIComponent(m[2]!)) };
      return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, visit(x)]));
    };
    return { ...response, answers: visit(response.answers) as Answers };
  };
  /** Bytes the files in these answers take (this server's files by their stored size, data: URLs by length). */
  const answerFileBytes = async (surveyId: string, answers: Answers, origin?: string) => {
    const ids: string[] = [];
    let inline = 0;
    const visit = (v: unknown) => {
      if (Array.isArray(v)) return v.forEach(visit);
      if (!v || typeof v !== "object") return;
      const o = v as Record<string, unknown>;
      if (typeof o.url === "string") {
        const m = ownFile(o.url, origin);
        if (m && m[1] === surveyId) ids.push(decodeURIComponent(m[2]!));
        else if (o.url.startsWith("data:")) inline += Math.floor(o.url.length * 0.75);
        return;
      }
      Object.values(o).forEach(visit);
    };
    visit(answers);
    const sizes = await repo.fileSizes(surveyId, [...new Set(ids)]);
    return inline + Object.values(sizes).reduce((a, b) => a + b, 0);
  };
  const overResponseQuota = async (surveyId: string, answers: Answers, origin?: string) => {
    const quota = options.uploads?.responseQuota;
    return quota !== undefined && (await answerFileBytes(surveyId, answers, origin)) > quota
      ? { error: `The files of one response are limited to ${formatBytes(quota)}` }
      : null;
  };
  /** May this request see `pii` answers unmasked? */
  const canReadPii = async (c: Context, surveyId: string) => (await authorize(c, { action: "response:read-pii", surveyId })) === true;
  /** File ids of this server that the answers refer to. */
  const fileIdsIn = (surveyId: string, answers: Answers, origin?: string) => {
    const ids: string[] = [];
    const visit = (v: unknown) => {
      if (Array.isArray(v)) return v.forEach(visit);
      if (!v || typeof v !== "object") return;
      const o = v as Record<string, unknown>;
      const m = typeof o.url === "string" ? ownFile(o.url, origin) : null;
      if (m) {
        if (m[1] === surveyId) ids.push(decodeURIComponent(m[2]!));
        return;
      }
      Object.values(o).forEach(visit);
    };
    visit(answers);
    return [...new Set(ids)];
  };
  /** Delete a response's files along with it. */
  const deleteWithFiles = async (surveyId: string, deleted: SurveyResponse[], origin?: string) => {
    const ids = [...new Set(deleted.flatMap((r) => fileIdsIn(surveyId, r.answers, origin)))];
    if (ids.length) await repo.deleteFiles(surveyId, ids);
  };
  /**
   * What is stored, after privacy rules: consent questions get the text and time they were agreed to, and an
   * anonymous survey keeps only non-identifying meta and the hidden fields in `anonymousHidden`.
   */
  const finalize = <T extends { answers: Answers; meta?: Record<string, unknown> }>(survey: Survey, input: T, partial: boolean): T => {
    const { consent: _given, ...rest } = input.meta ?? {};
    let meta: Record<string, unknown> = rest;
    if (!partial) {
      const consent: Record<string, { text: string; at: string }> = {};
      const at = new Date().toISOString();
      walkElements(survey, (el) => {
        if (el.type === "boolean" && el.consent && input.answers[el.id] === true) {
          consent[el.id] = { text: textOf(el.title, survey.defaultLocale, survey.defaultLocale), at };
        }
      });
      if (Object.keys(consent).length) meta = { ...meta, consent };
    }
    if (survey.settings?.anonymous) {
      const keep = new Set(survey.settings.anonymousHidden ?? []);
      const hidden = Object.fromEntries(Object.entries((meta.hidden ?? {}) as Record<string, string>).filter(([k]) => keep.has(k)));
      meta = Object.fromEntries(Object.entries(meta).filter(([k]) => ["progress", "quiz", "timedOut", "consent"].includes(k)));
      if (Object.keys(hidden).length) meta.hidden = hidden;
    }
    return { ...input, meta: Object.keys(meta).length ? meta : undefined };
  };
  const privacy = {
    /** Delete responses (and their files) older than each survey's `retentionDays`. Returns how many. */
    async purge(): Promise<number> {
      let n = 0;
      for (const { id } of await repo.listSurveys()) {
        const days = (await repo.loadSurvey(id))?.settings?.retentionDays;
        if (!days) continue;
        const deleted = await repo.deleteResponsesBefore(id, new Date(Date.now() - days * 86_400_000).toISOString());
        await deleteWithFiles(id, deleted);
        n += deleted.length;
      }
      return n;
    },
  };
  if (options.purgeEverySeconds) {
    const timer = setInterval(() => void privacy.purge().catch((e) => log.error("[kvesto] purging old responses failed", e)), options.purgeEverySeconds * 1000);
    (timer as { unref?: () => void }).unref?.();
  }
  const uploads = {
    /** Delete files that no response refers to and that are older than `orphanAfterSeconds`. Returns how many. */
    sweep: () => repo.deleteOrphanFiles(new Date(Date.now() - (options.uploads?.orphanAfterSeconds ?? 86_400) * 1000).toISOString()),
  };
  if (options.uploads?.sweepEverySeconds) {
    const timer = setInterval(() => void uploads.sweep().catch((e) => log.error("[kvesto] removing unused uploads failed", e)), options.uploads.sweepEverySeconds * 1000);
    (timer as { unref?: () => void }).unref?.();
  }

  // Request body sizes, and document limits checked on the raw JSON before it is parsed (so hostile nesting
  // can't exhaust the stack in validation).
  const tooLarge = (bytes: number) =>
    bodyLimit({ maxSize: bytes, onError: (c) => c.json({ error: `Request bodies are limited to ${formatBytes(bytes)}` }, 413) });
  const surveyBytes = options.limits?.surveyBytes ?? 5 * 1024 * 1024;
  const jsonBytes = options.limits?.jsonBytes ?? 1024 * 1024;
  const checkSurveyLimits = async (c: Context, next: () => Promise<void>) => {
    const body: unknown = await c.req.json().catch(() => undefined);
    const issues = body === undefined ? [] : surveyLimitIssues(body, options.limits?.survey);
    if (issues.length) return c.json({ error: "The survey is too large", issues }, 400);
    await next();
  };
  const checkAnswerLimits = async (c: Context, next: () => Promise<void>) => {
    const body: unknown = await c.req.json().catch(() => undefined);
    const answers = body && typeof body === "object" ? (body as { answers?: unknown }).answers : undefined;
    const issues = answers === undefined ? [] : answerLimitIssues(answers, options.limits?.answers).map((i) => ({ ...i, path: ["answers", ...i.path] }));
    if (issues.length) return c.json({ error: "The answers are too large", issues }, 400);
    // Values starting with the encryption prefix are opened when responses are read, so one planted in a plain
    // answer would make reading the whole survey fail. Answers never need it.
    const sealed = sealedLookingPath(answers);
    if (sealed) {
      const message = `Answers can't start with "${SEALED_PREFIX}"`;
      return c.json({ error: message, issues: [{ path: ["answers", ...sealed], message }] }, 400);
    }
    await next();
  };
  app.on("POST", "/surveys", tooLarge(surveyBytes), checkSurveyLimits);
  app.on("PUT", "/surveys/:id", tooLarge(surveyBytes), checkSurveyLimits);
  app.on("POST", "/surveys/:id/responses", tooLarge(jsonBytes), checkAnswerLimits);
  app.on("PATCH", "/surveys/:id/responses/:responseId", tooLarge(jsonBytes), checkAnswerLimits);
  // A live change can add a whole page.
  app.on("POST", "/surveys/:id/live", tooLarge(surveyBytes));
  app.on("PATCH", "/surveys/:id/comments/:commentId", tooLarge(jsonBytes));
  app.on(
    "POST",
    [
      "/surveys/:id/responses/:responseId/resume",
      "/surveys/:id/responses/:responseId/release",
      "/surveys/:id/responses/:responseId/mine",
      "/surveys/:id/responses/:responseId/forget",
      "/surveys/:id/webhooks",
      "/surveys/:id/unsubscribe",
      "/surveys/:id/comments",
      "/targeting",
      "/surveys/:id/contact-lists/:listId/send",
      "/tokens",
      "/surveys/:id/quota-check",
      "/surveys/:id/choice-sources/:name",
    ],
    tooLarge(jsonBytes),
  );
  // A list of up to 10,000 people is larger than an ordinary body.
  app.on("POST", "/surveys/:id/contact-lists", tooLarge(Math.max(jsonBytes, 4 * 1024 * 1024)));

  if (!options.authorize) {
    log.warn(
      "[kvesto] createApp() has no `authorize` option: anyone can edit surveys and read responses. " +
        "Use apiKeyAuth({ keys }) or your own check before exposing this server.",
    );
  }
  const authorize = options.authorize ?? openAccess;
  const guard = (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, action: KvestoAction) =>
    app.on(method, path, async (c, next) => {
      (c as unknown as { set(k: string, v: unknown): void }).set("kvestoAction", action);
      const verdict = await authorize(c, { action, ...(c.req.param("id") ? { surveyId: c.req.param("id") } : {}) });
      if (verdict instanceof Response) return verdict;
      if (verdict !== true) return c.json({ error: "Forbidden" }, 403);
      await next();
    });
  // Registered before the routes (and before the upload body limit), so refused requests stop here.
  guard("GET", "/surveys", "survey:list");
  guard("POST", "/surveys", "survey:write");
  guard("GET", "/surveys/:id", "survey:read");
  guard("PUT", "/surveys/:id", "survey:write");
  guard("DELETE", "/surveys/:id", "survey:write");
  guard("POST", "/surveys/:id/responses", "response:create");
  // Respondent actions too: the resume token in the body is what allows them.
  app.on("PATCH", "/surveys/:id/responses/:responseId", async (c, next) => {
    const verdict = await authorize(c, { action: "response:create", surveyId: c.req.param("id") });
    if (verdict instanceof Response) return verdict;
    if (verdict !== true) return c.json({ error: "Forbidden" }, 403);
    await next();
  });
  guard("POST", "/surveys/:id/responses/:responseId/resume", "response:create");
  guard("POST", "/surveys/:id/responses/:responseId/release", "survey:write");
  guard("DELETE", "/surveys/:id/responses/:responseId", "response:delete");
  // Respondent actions: the token in the body is what allows them.
  guard("POST", "/surveys/:id/responses/:responseId/mine", "response:create");
  guard("POST", "/surveys/:id/responses/:responseId/forget", "response:create");
  guard("GET", "/surveys/:id/responses", "response:read");
  guard("GET", "/surveys/:id/responses.csv", "response:read");
  guard("GET", "/s/:id", "survey:read");
  guard("GET", "/l/:id", "survey:read");
  guard("GET", "/audit", "audit:read");
  guard("GET", "/audit.csv", "audit:read");
  guard("POST", "/tokens", "token:manage");
  guard("GET", "/tokens", "token:manage");
  guard("DELETE", "/tokens/:tokenId", "token:manage");
  guard("GET", "/me", "workspace:list");
  guard("GET", "/users", "user:manage");
  guard("PUT", "/users/:userId/disabled", "user:manage");
  guard("POST", "/workspaces", "workspace:create");
  guard("GET", "/workspaces", "workspace:list");
  guard("POST", "/invitations/accept", "workspace:list");
  guard("GET", "/workspaces/:workspaceId/members", "workspace:manage");
  guard("PUT", "/workspaces/:workspaceId/members/:userId", "workspace:manage");
  guard("DELETE", "/workspaces/:workspaceId/members/:userId", "workspace:manage");
  guard("GET", "/workspaces/:workspaceId/invitations", "workspace:manage");
  guard("POST", "/workspaces/:workspaceId/invitations", "workspace:manage");
  guard("DELETE", "/workspaces/:workspaceId/invitations/:invitationId", "workspace:manage");
  guard("PUT", "/surveys/:id/shares/:userId", "workspace:manage");
  guard("GET", "/surveys/:id/responses/:responseId/review", "response:read");
  guard("PATCH", "/surveys/:id/responses/:responseId/review", "response:review");
  guard("POST", "/surveys/:id/responses/:responseId/decisions", "response:review");
  guard("PUT", "/surveys/:id/responses/:responseId/answers", "response:edit");
  guard("GET", "/surveys/:id/responses/:responseId/revisions", "response:read");
  guard("POST", "/surveys/:id/quality/recompute", "survey:write");
  guard("GET", "/surveys/:id/reports", "report:manage");
  guard("POST", "/surveys/:id/reports", "report:manage");
  guard("DELETE", "/surveys/:id/reports/:reportId", "report:manage");
  guard("POST", "/surveys/:id/contact-lists", "survey:write");
  guard("GET", "/surveys/:id/contact-lists", "response:read");
  guard("DELETE", "/surveys/:id/contact-lists/:listId", "survey:write");
  guard("POST", "/surveys/:id/contact-lists/:listId/send", "survey:write");
  guard("POST", "/surveys/:id/reminders", "survey:write");
  // Respondent action: the token in the body is what allows it.
  guard("POST", "/surveys/:id/unsubscribe", "response:create");
  guard("GET", "/library", "survey:list");
  guard("POST", "/library", "survey:write");
  guard("DELETE", "/library/:itemId", "survey:write");
  guard("POST", "/surveys/:id/webhooks", "webhook:manage");
  guard("GET", "/surveys/:id/webhooks", "webhook:manage");
  guard("DELETE", "/surveys/:id/webhooks/:webhookId", "webhook:manage");
  guard("GET", "/surveys/:id/webhooks/:webhookId/deliveries", "webhook:manage");
  guard("POST", "/surveys/:id/files", "file:upload");
  guard("POST", "/surveys/:id/choice-sources/:name", "survey:read");
  guard("POST", "/surveys/:id/quota-check", "survey:read");
  guard("POST", "/targeting", "survey:read");
  guard("GET", "/surveys/:id/quotas", "response:read");
  guard("GET", "/surveys/:id/files/:fileId", "file:read");

  app.openapi(routes.health, (c) => c.json({ status: "ok" as const }, 200));
  // One cheap query. A failure is the answer, not a log line: this is asked every few seconds.
  app.openapi(routes.ready, async (c) => {
    try {
      await repo.surveyExists("");
      return c.json({ status: "ok" as const }, 200);
    } catch {
      return c.json({ error: "The database does not answer" }, 503);
    }
  });

  // ── The audit log ──
  const NO_AUDIT = { error: "This repository has no audit log" };
  app.openapi(routes.listAudit, async (c) => {
    if (!auditStore) return c.json(NO_AUDIT, 501);
    const { limit, ...filter } = c.req.valid("query");
    const items = await auditStore.listAudit({ ...filter, limit });
    return c.json({ items, ...(items.length === limit ? { nextAfter: items.at(-1)!.seq } : {}) }, 200);
  });
  app.openapi(routes.exportAudit, async (c) => {
    if (!auditStore) return c.json(NO_AUDIT, 501);
    const filter = c.req.valid("query");
    const cols = ["seq", "at", "actor", "action", "method", "path", "surveyId", "status", "ip", "requestId", "hash"] as const;
    const cell = (v: unknown) => {
      const s = v === null || v === undefined ? "" : String(v);
      // Defuse spreadsheet formulas, then quote.
      const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
      return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    const lines = [cols.join(",")];
    for (let after = 0; ; ) {
      const page = await auditStore.listAudit({ ...filter, after, limit: 1000 });
      for (const e of page) lines.push(cols.map((k) => cell(e[k])).join(","));
      if (page.length < 1000) break;
      after = page.at(-1)!.seq;
    }
    return c.body(`${lines.join("\r\n")}\r\n`, 200, { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="audit.csv"' });
  });

  // ── API tokens, when the repository stores them (the Drizzle one does) ──
  const tokenStore = "createToken" in repo ? (repo as unknown as TokenStore) : null;
  const NO_TOKENS = { error: "This repository doesn't store tokens" };
  app.openapi(routes.createToken, async (c) => {
    if (!tokenStore) return c.json(NO_TOKENS, 501);
    const { name, role, actions, surveyIds, expiresInDays = 90 } = c.req.valid("json");
    const expiresAt = expiresInDays ? new Date(Date.now() + expiresInDays * 86_400_000).toISOString() : null;
    // A token never does more than the person who makes it (their role in the workspace), and belongs to them.
    const mine = roleOf(c);
    const wanted = actions ?? ROLE_ACTIONS[role ?? "viewer"];
    if (mine && wanted.some((a) => !ROLE_ACTIONS[mine].includes(a))) return c.json({ error: "A token can't do more than your own role" }, 403);
    const owner = userOf(c);
    const inWorkspace = workspaceOf(c);
    const { token, record } = newToken({ name, role, actions, surveyIds, expiresAt, ...(owner && inWorkspace ? { userId: owner.id, workspaceId: inWorkspace } : {}) });
    await tokenStore.createToken(record);
    const { hash: _h, ...shown } = record;
    return c.json({ ...shown, token }, 201);
  });
  app.openapi(routes.listTokens, async (c) => {
    if (!tokenStore) return c.json(NO_TOKENS, 501);
    return c.json({ items: await tokenStore.listTokens(workspaceOf(c)) }, 200);
  });
  app.openapi(routes.revokeToken, async (c) => {
    if (!tokenStore) return c.json(NO_TOKENS, 501);
    return (await tokenStore.revokeToken(c.req.valid("param").tokenId, new Date().toISOString(), workspaceOf(c)))
      ? c.body(null, 204)
      : c.json({ error: "No such token" }, 404);
  });

  // ── Users and workspaces (M85), when the repository stores them (the Drizzle one does) ──
  const people = "createWorkspace" in repo ? (repo as unknown as WorkspaceStore) : null;
  const scoped = "listSurveysScoped" in repo ? (repo as unknown as { listSurveysScoped(scope: SurveyScope): ReturnType<typeof repo.listSurveys> }) : null;
  const NO_USERS = { error: "This repository doesn't store users" };
  const userBody = (u: User) => ({ id: u.id, email: u.email, name: u.name, createdAt: u.createdAt, lastSeenAt: u.lastSeenAt, disabled: u.disabled });
  const nowIso = () => new Date().toISOString();

  app.openapi(routes.getMe, async (c) => {
    if (!people) return c.json(NO_USERS, 501);
    const user = userOf(c);
    if (!user) return c.json({ error: "Not signed in as a user" }, 404);
    const mine = await people.listWorkspaces(user.id);
    const workspaceOnly = user.local && !user.siteRole;
    return c.json({ user: userBody(user), workspaces: mine.map((m) => ({ ...m.workspace, role: m.role })), workspaceOnly }, 200);
  });
  app.openapi(routes.listUsers, async (c) => {
    if (!people) return c.json(NO_USERS, 501);
    return c.json({ items: (await people.listUsers()).map(userBody) }, 200);
  });
  app.openapi(routes.setUserDisabled, async (c) => {
    if (!people) return c.json(NO_USERS, 501);
    const ok = await people.setDisabled(c.req.valid("param").userId, c.req.valid("json").disabled, nowIso());
    return ok ? c.body(null, 204) : c.json({ error: "No such user" }, 404);
  });
  app.openapi(routes.createWorkspace, async (c) => {
    if (!people) return c.json(NO_USERS, 501);
    const user = userOf(c);
    if (!user) return c.json({ error: "Not signed in as a user" }, 404);
    const { name, slug } = c.req.valid("json");
    const made = await people.createWorkspace({ name, slug: slug ?? slugOf(name) }, user.id, nowIso());
    return made ? c.json(made, 201) : c.json({ error: "That slug is taken" }, 409);
  });
  app.openapi(routes.listWorkspaces, async (c) => {
    if (!people) return c.json(NO_USERS, 501);
    const user = userOf(c);
    const mine = user ? await people.listWorkspaces(user.id) : [];
    return c.json({ items: mine.map((m) => ({ ...m.workspace, role: m.role })) }, 200);
  });
  app.openapi(routes.listMembers, async (c) => {
    if (!people) return c.json(NO_USERS, 501);
    const { workspaceId } = c.req.valid("param");
    if (!(await people.getWorkspace(workspaceId))) return c.json({ error: "No such workspace" }, 404);
    return c.json({ items: (await people.listMembers(workspaceId)).map((m) => ({ user: userBody(m.user), role: m.role })) }, 200);
  });
  app.openapi(routes.setMember, async (c) => {
    if (!people) return c.json(NO_USERS, 501);
    const { workspaceId, userId } = c.req.valid("param");
    if (!(await people.getWorkspace(workspaceId)) || !(await people.getUser(userId))) return c.json({ error: "No such workspace or user" }, 404);
    return (await people.setMember(workspaceId, userId, c.req.valid("json").role, nowIso())) ? c.body(null, 204) : c.json({ error: "A workspace needs at least one owner" }, 409);
  });
  app.openapi(routes.removeMember, async (c) => {
    if (!people) return c.json(NO_USERS, 501);
    const { workspaceId, userId } = c.req.valid("param");
    if ((await people.roleIn(userId, workspaceId)) === null) return c.json({ error: "No such member" }, 404);
    return (await people.removeMember(workspaceId, userId, nowIso())) ? c.body(null, 204) : c.json({ error: "The last owner can't be removed" }, 409);
  });
  app.openapi(routes.createInvitation, async (c) => {
    if (!people) return c.json(NO_USERS, 501);
    const { workspaceId } = c.req.valid("param");
    const body = c.req.valid("json");
    const workspace = await people.getWorkspace(workspaceId);
    if (!workspace) return c.json({ error: "No such workspace" }, 404);
    const mine = roleOf(c);
    if (mine && !roleCovers(mine, body.role)) return c.json({ error: "You can't invite someone with a higher role than your own" }, 403);
    const { invitation, token } = await people.createInvitation({ workspaceId, email: body.email, role: body.role, createdBy: userOf(c)?.id ?? null, ...(body.expiresInDays ? { expiresInDays: body.expiresInDays } : {}) }, nowIso());
    // The token travels in the fragment, so it isn't sent to servers or written to their logs.
    const link = `${(options.publicUrl ?? new URL(c.req.url).origin).replace(/\/$/, "")}/accept-invitation#token=${encodeURIComponent(token)}`;
    if (options.sendMail) {
      const send = options.sendMail;
      void Promise.resolve(send({ to: invitation.email, subject: `You are invited to ${workspace.name}`, text: `You were invited to the workspace "${workspace.name}" as ${invitation.role}.\n\nAccept the invitation (sign in with this email address): ${link}\n\nThe link works once and expires on ${invitation.expiresAt.slice(0, 10)}.` })).catch((e) =>
        log.error("[kvesto] sending an invitation failed", e),
      );
    }
    return c.json({ invitation, token, link }, 201);
  });
  app.openapi(routes.listInvitations, async (c) => {
    if (!people) return c.json(NO_USERS, 501);
    const { workspaceId } = c.req.valid("param");
    if (!(await people.getWorkspace(workspaceId))) return c.json({ error: "No such workspace" }, 404);
    return c.json({ items: await people.listInvitations(workspaceId) }, 200);
  });
  app.openapi(routes.revokeInvitation, async (c) => {
    if (!people) return c.json(NO_USERS, 501);
    const { workspaceId, invitationId } = c.req.valid("param");
    return (await people.revokeInvitation(workspaceId, invitationId, nowIso())) ? c.body(null, 204) : c.json({ error: "No such open invitation" }, 404);
  });
  app.openapi(routes.acceptInvitation, async (c) => {
    if (!people) return c.json(NO_USERS, 501);
    const user = userOf(c);
    if (!user) return c.json({ error: "Not signed in as a user" }, 404);
    const result = await people.acceptInvitation(c.req.valid("json").token, user, nowIso());
    if (result.ok) return c.json({ workspace: result.workspace, role: result.role }, 200);
    if (result.reason === "invalid") return c.json({ error: "No such invitation" }, 404);
    if (result.reason === "email") return c.json({ error: "This invitation is for another email address" }, 403);
    return c.json({ error: `The invitation was ${result.reason === "expired" ? "expired" : result.reason === "used" ? "already used" : "revoked"}` }, 410);
  });
  // ── Local accounts (M85) ──
  if (options.localAccounts) {
    const local = options.localAccounts;
    if (!("createFirstOwner" in repo)) throw new Error("localAccounts needs a repository that stores users (the Drizzle one does)");
    const accounts = repo as unknown as WorkspaceStore & LocalAccountStore;
    const minLength = local.minPasswordLength ?? 12;
    const trusted = [...(local.trustedOrigins ?? []), ...(options.publicUrl ? [new URL(options.publicUrl).origin] : [])];
    const originOf = (c: Context) => (options.publicUrl ?? new URL(c.req.url).origin).replace(/\/$/, "");
    /** `endedAt`: the time this request ended the user's other sessions (a new password), as an ISO string. */
    const signInAs = (c: Context, userId: string, endedAt?: string) =>
      // The role in the cookie isn't used for local accounts: `userAuth` reads theirs from the database.
      issueSession(c, local.sessionSecret, { sub: `${LOCAL_SUBJECT}${userId}`, role: "viewer" }, local.sessionSeconds ?? 8 * 3600, endedAt === undefined ? undefined : Date.parse(endedAt));
    // These routes have no `guard`, so what they do is named for the audit log here.
    const record = (c: Context, action: string, userId?: string) => {
      (c as unknown as { set(k: string, v: unknown): void }).set("kvestoAction", action);
      if (userId) setActor(c, `user:${userId}`);
    };
    const CROSS_SITE = { error: "Cross-site request refused" };
    const weak = (password: string, email: string) =>
      password.length < minLength
        ? { error: `The password needs at least ${minLength} characters` }
        : password.toLowerCase() === email.trim().toLowerCase()
          ? { error: "The password can't be your email address" }
          : null;
    // Guessing is limited whether or not `rateLimit` is on: per address, and per account being guessed at.
    const attempt = async (c: Context, subject?: string) => {
      const counted = [{ ...(await spamStore.hit(`password:${ipOf(c)}`, 900_000)), limit: 30 }];
      if (subject) counted.push({ ...(await spamStore.hit(`password-for:${createHash("sha256").update(subject).digest("hex")}`, 900_000)), limit: 10 });
      const over = counted.find((h) => h.count > h.limit);
      return over ? { "retry-after": String(Math.max(1, Math.ceil((over.resetAt - Date.now()) / 1000))) } : null;
    };
    const TOO_MANY = { error: "Too many attempts, try again later" };
    for (const path of ["/setup", "/auth/local/login", "/auth/local/reset", "/invitations/register"]) app.on("POST", path, tooLarge(16 * 1024));
    guard("PUT", "/auth/local/password", "workspace:list");
    guard("POST", "/users/:userId/password-reset", "user:manage");

    app.openapi(routes.authOptions, async (c) => {
      const setupNeeded = !!local.setupCode && (await accounts.countUsers()) === 0;
      return c.json({ password: true, setupNeeded, externalSignIn: !!local.externalSignIn }, 200);
    });

    app.openapi(routes.setup, async (c) => {
      if (!local.setupCode) return c.json({ error: "This server has no setup code" }, 404);
      record(c, "account:setup");
      const { count, resetAt } = await spamStore.hit(`setup:${ipOf(c)}`, 900_000);
      if (count > 5) return c.json(TOO_MANY, 429, { "retry-after": String(Math.max(1, Math.ceil((resetAt - Date.now()) / 1000))) });
      if (!sameOriginWrite(c, trusted)) return c.json(CROSS_SITE, 403);
      const { code, email, password, name } = c.req.valid("json");
      const DONE = { error: "Already set up" };
      if ((await accounts.countUsers()) > 0) return c.json(DONE, 409);
      if (!sameSecret(code.trim(), local.setupCode)) return c.json({ error: "Wrong setup code" }, 403);
      const problem = weak(password, email);
      if (problem) return c.json(problem, 400);
      const user = await accounts.createFirstOwner({ email, name: name?.trim() || null, passwordHash: await hashPassword(password) }, nowIso());
      if (!user) return c.json(DONE, 409);
      record(c, "account:setup", user.id);
      signInAs(c, user.id);
      return c.json({ user: userBody(user) }, 201);
    });

    app.openapi(routes.localLogin, async (c) => {
      record(c, "account:sign-in");
      if (!sameOriginWrite(c, trusted)) return c.json(CROSS_SITE, 403);
      const { email, password } = c.req.valid("json");
      const wait = await attempt(c, email.trim().toLowerCase());
      if (wait) return c.json(TOO_MANY, 429, wait);
      const found = await accounts.localCredentials(email);
      const check = await verifyPassword(password, found?.passwordHash ?? NO_ACCOUNT_HASH);
      // One answer whether the account or the password is wrong, so nobody learns who has an account.
      if (!found || !check.ok) return c.json({ error: "Wrong email or password" }, 401);
      record(c, "account:sign-in", found.user.id);
      if (found.user.disabled) return c.json({ error: "This account is disabled" }, 403);
      if (check.rehash) await accounts.setPassword(found.user.id, await hashPassword(password), null);
      signInAs(c, found.user.id);
      return c.json({ user: userBody(found.user) }, 200);
    });

    app.openapi(routes.localLogout, (c) => {
      if (!sameOriginWrite(c, trusted)) return c.json(CROSS_SITE, 403);
      clearSession(c);
      return c.body(null, 204);
    });

    app.openapi(routes.changePassword, async (c) => {
      const user = userOf(c);
      const NOT_LOCAL = { error: "Not signed in with a local account" };
      if (!user?.local || !user.email) return c.json(NOT_LOCAL, 404);
      const wait = await attempt(c, user.email);
      if (wait) return c.json(TOO_MANY, 429, wait);
      const { current, password } = c.req.valid("json");
      const found = await accounts.localCredentials(user.email);
      if (!found) return c.json(NOT_LOCAL, 404);
      if (!(await verifyPassword(current, found.passwordHash)).ok) return c.json({ error: "The current password is wrong" }, 401);
      const problem = weak(password, user.email);
      if (problem) return c.json(problem, 400);
      const at = nowIso();
      await accounts.setPassword(user.id, await hashPassword(password), at);
      signInAs(c, user.id, at);
      return c.body(null, 204);
    });

    app.openapi(routes.registerInvitation, async (c) => {
      record(c, "account:register");
      if (!sameOriginWrite(c, trusted)) return c.json(CROSS_SITE, 403);
      const { token, password, name } = c.req.valid("json");
      const wait = await attempt(c, `invitation:${token.split(".")[0]}`);
      if (wait) return c.json(TOO_MANY, 429, wait);
      const short = weak(password, "");
      if (short) return c.json(short, 400);
      const input = { name: name?.trim() || null, passwordHash: await hashPassword(password), refusedEmail: password.trim().toLowerCase() };
      const result = await accounts.registerFromInvitation(token, input, nowIso());
      if (!result.ok) {
        if (result.reason === "weak") return c.json({ error: "The password can't be your email address" }, 400);
        if (result.reason === "invalid") return c.json({ error: "No such invitation" }, 404);
        if (result.reason === "exists") return c.json({ error: "There is already an account with this email: sign in, then accept the invitation" }, 409);
        return c.json({ error: `The invitation was ${result.reason === "expired" ? "expired" : result.reason === "used" ? "already used" : "revoked"}` }, 410);
      }
      record(c, "account:register", result.user.id);
      signInAs(c, result.user.id);
      return c.json({ user: userBody(result.user), workspace: result.workspace, role: result.role }, 201);
    });

    app.openapi(routes.createPasswordReset, async (c) => {
      const { userId } = c.req.valid("param");
      if (!(await accounts.getUser(userId))) return c.json({ error: "No such user" }, 404);
      const reset = await accounts.createPasswordReset(userId, nowIso());
      if (!reset) return c.json({ error: "This user has no password here" }, 409);
      const link = `${originOf(c)}/app#reset=${encodeURIComponent(reset.token)}`;
      if (options.sendMail) {
        const send = options.sendMail;
        void Promise.resolve(send({ to: reset.email, subject: "Set a new password", text: `Set a new password for your account: ${link}\n\nThe link works once and expires on ${reset.expiresAt.slice(0, 16).replace("T", " ")} UTC.` })).catch((e) =>
          log.error("[kvesto] sending a password reset failed", e),
        );
      }
      return c.json({ link, expiresAt: reset.expiresAt }, 201);
    });

    app.openapi(routes.resetPassword, async (c) => {
      record(c, "account:password-reset");
      if (!sameOriginWrite(c, trusted)) return c.json(CROSS_SITE, 403);
      const { token, password } = c.req.valid("json");
      const userId = token.split(".")[0]!;
      const wait = await attempt(c, `reset:${userId}`);
      if (wait) return c.json(TOO_MANY, 429, wait);
      const problem = weak(password, (await accounts.getUser(userId))?.email ?? "");
      if (problem) return c.json(problem, 400);
      const at = nowIso();
      const result = await accounts.usePasswordReset(token, await hashPassword(password), at);
      if (!result.ok) {
        if (result.reason === "invalid") return c.json({ error: "No such reset link" }, 404);
        if (result.reason === "disabled") return c.json({ error: "This account is disabled" }, 403);
        return c.json({ error: "This reset link was already used or has expired" }, 410);
      }
      record(c, "account:password-reset", result.user.id);
      signInAs(c, result.user.id, at);
      return c.body(null, 204);
    });
  }

  app.openapi(routes.shareSurvey, async (c) => {
    if (!people) return c.json(NO_USERS, 501);
    const { id, userId } = c.req.valid("param");
    const { role } = c.req.valid("json");
    if (!(await repo.surveyExists(id)) || !(await people.getUser(userId))) return c.json({ error: "No such survey or user" }, 404);
    const mine = roleOf(c);
    if (role && mine && !roleCovers(mine, role)) return c.json({ error: "You can't share with a higher role than your own" }, 403);
    await people.shareSurvey(id, userId, role);
    return c.body(null, 204);
  });

  // ── The question library (M64) ──
  const library = "addLibraryItem" in repo ? (repo as unknown as LibraryStore) : null;
  const NO_LIBRARY = { error: "This repository doesn't store a library" };
  app.openapi(routes.listLibrary, async (c) => (library ? c.json({ items: await library.listLibraryItems(workspaceOf(c) ?? null) }, 200) : c.json(NO_LIBRARY, 501)));
  app.openapi(routes.saveLibraryItem, async (c) => {
    if (!library) return c.json(NO_LIBRARY, 501);
    const { name, element } = c.req.valid("json");
    if (JSON.stringify(element).length > 65_536) return c.json({ error: "The element is too large" }, 400);
    // Valid as part of a survey (its own id and the ids inside it checked together).
    const probe = SurveySchema.safeParse({ schemaVersion: 1, id: "library", title: "Library", pages: [{ id: "page", elements: [element] }] });
    if (!probe.success) {
      return c.json({ error: "Not a valid question or panel", issues: probe.error.issues.map((i) => ({ path: i.path.slice(4).map(String), message: i.message })) }, 400);
    }
    return c.json(await library.addLibraryItem({ name, element }, workspaceOf(c) ?? null, userOf(c)?.id ?? null), 201);
  });
  app.openapi(routes.deleteLibraryItem, async (c) => {
    if (!library) return c.json(NO_LIBRARY, 501);
    return (await library.removeLibraryItem(c.req.valid("param").itemId, workspaceOf(c) ?? null)) ? c.body(null, 204) : c.json({ error: "No such item" }, 404);
  });

  app.openapi(routes.listSurveys, async (c) => {
    // A signed-in user sees the surveys of their workspaces and those with no workspace; a request inside a workspace, only its.
    const inWorkspace = workspaceOf(c);
    const user = userOf(c);
    if (scoped && people && inWorkspace) return c.json({ items: await scoped.listSurveysScoped({ workspaceIds: [inWorkspace], includeUnassigned: false }) }, 200);
    if (scoped && people && user) {
      const mine = await people.listWorkspaces(user.id);
      const includeUnassigned = !user.local || user.siteRole !== null;
      return c.json({ items: await scoped.listSurveysScoped({ workspaceIds: mine.map((m) => m.workspace.id), includeUnassigned }) }, 200);
    }
    return c.json({ items: await repo.listSurveys() }, 200);
  });

  /** A 400 body when the survey calls expression functions this server doesn't have, so they can't silently fail later. */
  const missingFunctions = (survey: Survey) => {
    const messages = [
      ...unknownFunctions(survey, options.functions).map((name) => `Unknown expression function "${name}"`),
      ...checkQuestionTypes(survey),
    ];
    return messages.length
      ? { error: "Invalid survey JSON", issues: messages.map((message) => ({ path: [] as (string | number)[], message })) }
      : null;
  };

  /** Validate answers (partial ones need nothing yet), in the respondent's language when the survey has it. */
  const check = (
    survey: Survey,
    answers: Answers,
    partial: boolean,
    acceptLanguage: string | undefined,
    hidden: Record<string, string> = {},
    meta?: Record<string, unknown>,
    /** A time limit ran out (see `lateFor`): required answers may be missing, consent may not. */
    late = false,
  ) => {
    // What this respondent was shown: A/B groups reduced to the member the seed picks (the order doesn't matter here).
    const seed = meta?.seed;
    if (hasRandomGroups(survey)) {
      if (typeof seed !== "string" || !SEED_PATTERN.test(seed)) {
        return { bad: { error: "This survey shows each respondent one of several groups: send meta.seed (the runner does)" } };
      }
      survey = randomizeSurvey(survey, seed);
    } else if (seed !== undefined && (typeof seed !== "string" || !SEED_PATTERN.test(seed))) {
      return { bad: { error: "meta.seed must be 1 to 64 letters, digits, _ or -" } };
    }
    const settings = { hidden, validators: options.validators, functions: options.functions, locale: preferredLocale(acceptLanguage, survey) };
    const result = validateAnswers(survey, answers, { ...settings, partial: partial || late });
    if (late && !partial) {
      // Consent is never skipped: the full check's issues about consent boxes count.
      const consent = new Set<string>();
      walkElements(survey, (el) => void (el.type === "boolean" && el.consent && consent.add(el.id)));
      if (consent.size) result.issues.push(...validateAnswers(survey, answers, { ...settings, partial: false }).issues.filter((i) => consent.has(String(i.path[0]))));
    }
    if (!result.issues.length) return { answers: result.answers };
    return {
      bad: {
        error: "Answers do not match the survey",
        issues: result.issues.map((i) => ({ path: ["answers", ...i.path], message: i.message })),
      },
    };
  };

  const verifiers = [options.verifyAnswers ?? []].flat().map((v): Exclude<AnswerVerifier, VerifyAnswers> => (typeof v === "function" ? { verify: v } : v));
  const refusal = (problems: AnswerProblem[]) =>
    problems.length
      ? { error: "Answers do not match the survey", issues: problems.map((p) => ({ path: ["answers", p.questionId], message: p.message })) }
      : null;

  /** The 400 body when `verifyAnswers` refuses a completed response's answers, or null. `stored`: see `verifyAnswers`. */
  const verified = async (survey: Survey, answers: Answers, partial: boolean, stored?: Answers) => {
    if (partial) return null;
    const problems: AnswerProblem[] = [];
    for (const v of verifiers) problems.push(...(await v.verify(survey, answers, stored)));
    return refusal(problems);
  };

  /**
   * Stores a response with `store` once every verifier's `commit` has used up what it checked, and gives that back
   * (`release`) when a later commit refuses or storing throws: a payment or booking is only used by a stored response.
   * `refused` is the 400 body of a commit's refusal (nothing was stored); a partial response commits nothing.
   * `stored`: the answers of the completed response being edited, see `verifyAnswers`.
   */
  const storeCommitted = async <T>(survey: Survey, answers: Answers, partial: boolean, store: () => Promise<T>, stored?: Answers) => {
    const committed: typeof verifiers = [];
    const release = async () => {
      for (const v of committed) {
        try {
          await v.release?.(survey, answers, stored);
        } catch (e) {
          log.error("[kvesto] verifyAnswers release failed", e);
        }
      }
    };
    for (const v of partial ? [] : verifiers) {
      let problems: AnswerProblem[];
      try {
        problems = (await v.commit?.(survey, answers, stored)) ?? [];
      } catch (e) {
        await release();
        throw e;
      }
      if (problems.length) {
        await release();
        return { refused: refusal(problems)! };
      }
      committed.push(v);
    }
    try {
      return { stored: await store() };
    } catch (e) {
      await release();
      throw e;
    }
  };

  /** Quality flags (M79): with `settings.quality`, a completed response gets `meta.quality` (the flags it triggers and how long it took). */
  const withQuality = async <T extends { answers: Answers; meta?: Record<string, unknown> }>(survey: Survey, record: T, partial: boolean): Promise<T> => {
    if (partial || !survey.settings?.quality) return record;
    const recent = await repo.listResponsesPage(survey.id, { limit: 500, offset: 0, status: "complete" });
    const candidate = { id: "", surveyId: survey.id, createdAt: new Date().toISOString(), answers: record.answers, meta: record.meta } as SurveyResponse;
    return { ...record, meta: { ...record.meta, quality: qualityFlags(survey, candidate, { median: medianSeconds(survey, recent), others: recent }) } };
  };

  /** A new survey belongs to the workspace the request works in, and to the user who made it. */
  const assignToCreator = async (c: Context, surveyId: string) => {
    const store = "assignSurvey" in repo ? (repo as unknown as WorkspaceStore) : null;
    const user = userOf(c);
    if (store && user) await store.assignSurvey(surveyId, workspaceOf(c) ?? null, user.id);
  };

  app.openapi(routes.createSurvey, async (c) => {
    const survey = c.req.valid("json");
    const bad = missingFunctions(survey);
    if (bad) return c.json(bad, 400);
    if (await repo.surveyExists(survey.id)) {
      return c.json({ error: `Survey "${survey.id}" already exists` }, 409);
    }
    const created = await repo.createSurvey(survey);
    await assignToCreator(c, survey.id);
    return c.json(created, 201);
  });

  // ── Survey versions (M63) ──
  guard("POST", "/surveys/:id/publish", "survey:write");
  guard("GET", "/surveys/:id/versions", "survey:write");
  guard("GET", "/surveys/:id/versions/:version", "survey:write");
  guard("POST", "/surveys/:id/versions/:version/rollback", "survey:write");
  const NO_VERSIONS = { error: "This repository does not keep survey versions" };
  app.openapi(routes.publishSurvey, async (c) => {
    if (!repo.publishSurvey) return c.json(NO_VERSIONS, 501);
    const note = (await c.req.json().catch(() => ({})) as { note?: unknown }).note;
    const info = await repo.publishSurvey(c.req.valid("param").id, typeof note === "string" && note ? note.slice(0, 300) : undefined);
    return info ? c.json(info, 201) : c.json({ error: "Survey not found" }, 404);
  });
  app.openapi(routes.listVersions, async (c) => {
    if (!repo.listVersions) return c.json(NO_VERSIONS, 501);
    const { id } = c.req.valid("param");
    if (!(await repo.surveyExists(id))) return c.json({ error: "Survey not found" }, 404);
    return c.json(await repo.listVersions(id), 200);
  });
  app.openapi(routes.getVersion, async (c) => {
    if (!repo.loadVersion) return c.json(NO_VERSIONS, 501);
    const { id, version } = c.req.valid("param");
    const survey = await repo.loadVersion(id, version);
    return survey ? c.json(survey, 200) : c.json({ error: "Version not found" }, 404);
  });
  app.openapi(routes.rollbackSurvey, async (c) => {
    if (!repo.loadVersion || !repo.publishSurvey) return c.json(NO_VERSIONS, 501);
    const { id, version } = c.req.valid("param");
    const old = await repo.loadVersion(id, version);
    if (!old) return c.json({ error: "Version not found" }, 404);
    // Between the live changes, and sent to the editors as one change, so every editor ends with the rolled-back draft.
    const info = await live.write(id, async () => {
      const before = await (repo.loadDraft ?? repo.loadSurvey)(id);
      await repo.saveSurvey(old);
      return { result: await repo.publishSurvey!(id, `Rolled back to version ${version}`), ops: before ? diffSurvey(before, old) : [] };
    });
    return c.json(info!, 201);
  });

  app.openapi(routes.getSurvey, async (c) => {
    if (c.req.valid("query").draft) {
      if ((await authorize(c, { action: "survey:write", surveyId: c.req.valid("param").id })) !== true) return c.json({ error: "Drafts are for editors" }, 403);
      // Read between live changes, so the seq it comes with is the last change it has: listen with `?since=` that.
      const { value: draft, seq, epoch } = await live.read(c.req.valid("param").id, () => (repo.loadDraft ?? repo.loadSurvey)(c.req.valid("param").id));
      if (!draft) return c.json({ error: "Survey not found" }, 404);
      c.header("X-Kvesto-Live-Seq", `${epoch}:${seq}`);
      return c.json(draft, 200);
    }
    const survey = await repo.loadSurvey(c.req.valid("param").id);
    // A signed "loaded at" time, sent back with the response, for the minimum time to complete and to show that a
    // time limit has really run out.
    if (survey && (survey.settings?.antiSpam?.minSeconds || timeLimitOf(survey) !== null)) c.header("X-Kvesto-Start", startToken(signingSecret, survey.id));
    if (!survey) return c.json({ error: "Survey not found" }, 404);
    const stripped = withoutAnswerKeys(survey);
    // Editors get the whole survey, so that saving it back never loses the answer keys.
    if (stripped !== survey && (await authorize(c, { action: "survey:write", surveyId: survey.id })) === true) return c.json(survey, 200);
    return c.json(stripped, 200);
  });

  app.openapi(routes.putSurvey, async (c) => {
    const { id } = c.req.valid("param");
    const survey = c.req.valid("json");
    if (survey.id !== id) {
      return c.json({ error: "Body id must match the path", issues: [{ path: ["id"], message: `Expected "${id}"` }] }, 400);
    }
    const bad = missingFunctions(survey);
    if (bad) return c.json(bad, 400);
    const existed = await repo.surveyExists(id);
    // Between the live changes, and sent to the editors as one change (what it changed in the draft): live changes
    // after it apply to what was saved, and every editor ends with it.
    const saved = await live.write(id, async () => {
      const before = existed ? await (repo.loadDraft ?? repo.loadSurvey)(id) : null;
      const result = await repo.saveSurvey(survey);
      return { result, ops: before ? diffSurvey(before, result) : [] };
    });
    if (!existed) await assignToCreator(c, id);
    return c.json(saved, 200);
  });

  app.openapi(routes.deleteSurvey, async (c) => {
    const { id } = c.req.valid("param");
    if (!(await repo.surveyExists(id))) return c.json({ error: "Survey not found" }, 404);
    await repo.deleteSurvey(id);
    return c.body(null, 204);
  });

  /** The quotas a completed response counts towards, with their limits. Test responses count towards none. */
  const quotasOf = (survey: Survey, answers: Answers, meta: Record<string, unknown> | undefined): QuotaLimit[] | undefined => {
    if (!survey.quotas?.length) return undefined;
    return meta?.test === true ? [] : matchingQuotas(survey, answers).map((q) => ({ id: q.id, limit: q.limit }));
  };
  /** The refusal for a response that would go over quota `id`. */
  const quotaFull = (survey: Survey, id: string) => {
    const quota = survey.quotas?.find((q) => q.id === id);
    return { error: CLOSED.full[1], reason: "full" as const, ...(quota ? { quota: refusalOf(quota) } : {}) };
  };

  app.openapi(routes.quotaCheck, async (c) => {
    const { id } = c.req.valid("param");
    const survey = await repo.loadSurvey(id);
    if (!survey) return c.json({ error: "Survey not found" }, 404);
    const mine = matchingQuotas(survey, c.req.valid("json").answers as Answers);
    if (!mine.length) return c.json({ full: [] }, 200);
    const counts = await repo.quotaCounts(id);
    return c.json({ full: mine.filter((q) => (counts[q.id] ?? 0) >= q.limit).map(refusalOf) }, 200);
  });

  app.openapi(routes.targeting, async (c) => {
    const body = c.req.valid("json");
    const ctx = { ...(body.event ? { event: body.event } : {}), ...(body.url ? { url: body.url } : {}), segments: body.segments ?? [] };
    const show: string[] = [];
    for (const id of new Set(body.surveyIds)) {
      const survey = await repo.loadSurvey(id);
      const rules = survey?.settings?.targeting;
      if (!survey || !rules || !matchesAnyTrigger(rules, ctx)) continue;
      if (rules.sample !== undefined && (!body.user || !inSample(rules.sample, body.user, id))) continue;
      const counted = survey.settings?.maxResponses !== undefined ? { completeResponses: await repo.countResponses(id) } : {};
      if (surveyAvailability(survey, counted).open) show.push(id);
    }
    return c.json({ show }, 200);
  });

  app.openapi(routes.quotaProgress, async (c) => {
    const { id } = c.req.valid("param");
    const survey = await repo.loadSurvey(id);
    if (!survey) return c.json({ error: "Survey not found" }, 404);
    const counts = await repo.quotaCounts(id);
    return c.json({ items: (survey.quotas ?? []).map((q) => ({ id: q.id, name: q.name, limit: q.limit, count: counts[q.id] ?? 0, full: (counts[q.id] ?? 0) >= q.limit, action: q.action })) }, 200);
  });

  // ── Invitations (M56): a personal link carries its token in the X-Kvesto-Invite header ──
  const inviteStore = "invitable" in repo ? (repo as unknown as InvitationStore) : null;
  const NO_INVITATIONS = { error: "This repository doesn't store invitations" };
  /** The invitation the request's `X-Kvesto-Invite` header names. Null without the header, a refusal for a wrong or used token. */
  const inviteOf = async (c: Context, surveyId: string) => {
    const given = c.req.header("x-kvesto-invite");
    if (!given) return null;
    const parsed = parseInviteToken(given);
    const found = parsed && inviteStore ? await inviteStore.findInvite(surveyId, parsed.id) : null;
    if (!parsed || !found || !parsed.matches(found.invite.tokenHashes)) return { status: 403 as const, body: { error: "Wrong invitation link" } };
    if (found.invite.completedAt) {
      const [status, error] = CLOSED.answered;
      return { status, body: { error, reason: "answered" as const } };
    }
    return found;
  };
  const invitedAs = (invited: { invite: Invite; contact: Contact } | null) => (invited ? { invite: { id: invited.invite.id, contactId: invited.contact.id } } : {});

  app.openapi(routes.submitResponse, async (c) => {
    const { id } = c.req.valid("param");
    const given = c.req.valid("json");
    const survey = await repo.loadSurvey(id);
    if (!survey) return c.json({ error: "Survey not found" }, 404);
    const partial = given.status === "partial";
    // A time-out the start time doesn't bear out is dropped: it would let required answers be skipped.
    const late = !partial && lateFor(survey, given.meta);
    const input = late ? given : { ...given, meta: withoutTimeout(given.meta) };
    // A retry of a submission that was stored already (an offline queue sending twice) gets the stored response back.
    const rawKey = input.meta?.idempotencyKey;
    if (rawKey !== undefined && !(typeof rawKey === "string" && IDEMPOTENCY_KEY.test(rawKey))) return c.json({ error: "Invalid idempotency key" }, 400);
    const idempotencyKey = rawKey as string | undefined;
    if (idempotencyKey) {
      const stored = await repo.findResponseByKey(id, idempotencyKey);
      if (stored) return c.json(forRespondent(stored), 200);
    }
    const invited = await inviteOf(c, id);
    if (invited && "body" in invited) return c.json(invited.body, invited.status);
    const admitted = await admit(c, survey, input.meta, { creating: true, completing: !partial, ...invitedAs(invited) });
    if (!("respondent" in admitted)) return c.json(admitted.body, admitted.status);
    const { respondent } = admitted;
    const hidden = hiddenOf(survey, input.meta);
    const spam = await spamCheck(c, survey, input.meta, { completing: !partial });
    if (spam) return c.json(spam.body, spam.status);
    const checked = check(survey, input.answers, partial, c.req.header("accept-language"), hidden, input.meta, late);
    if ("bad" in checked) return c.json(checked.bad, 400);
    if (!partial && (await isDuplicate(c, survey, checked.answers))) return c.json(DUPLICATE, 409);
    const overQuota = await overResponseQuota(id, checked.answers, originOfRequest(c));
    if (overQuota) return c.json(overQuota, 413);
    const refused = await verified(survey, checked.answers, partial);
    if (refused) return c.json(refused, 400);
    // Answers to questions hidden by conditional logic are dropped, as the core runtime does. What the verifiers checked
    // is used up (`commit`) only when the response is stored, below.
    const { status: _status, ...kept } = withoutBrowserId(input);
    const rest = withQuiz(survey, withHidden(kept, hidden), checked.answers, hidden, partial);
    const record = await withQuality(survey, finalize(survey, { ...rest, answers: checked.answers }, partial), partial);
    // Every response gets a token: it resumes a partial one, and lets the respondent download or delete theirs.
    const secret = randomBytes(32).toString("base64url");
    try {
      if (!partial) {
        const quotas = quotasOf(survey, checked.answers, record.meta);
        const max = survey.settings?.maxResponses;
        const result = await storeCommitted(survey, checked.answers, partial, () =>
          repo.saveResponse(id, record, { respondent, tokenHash: hashSecret(secret), ...(quotas ? { quotas } : {}), ...(idempotencyKey ? { idempotencyKey } : {}), ...(max !== undefined ? { maxResponses: max } : {}) }),
        );
        if ("refused" in result) return c.json(result.refused, 400);
        const saved = result.stored;
        if (invited) await inviteStore!.markCompleted(invited.invite.id, survey.settings?.anonymous ? null : saved.id, new Date().toISOString());
        notify(survey, saved);
        mail(c, survey, saved);
        return c.json({ ...forRespondent(saved), resumeToken: `${saved.id}.${secret}` }, 201);
      }
      const saved = await repo.savePartialResponse(id, record, hashSecret(secret), respondent, idempotencyKey);
      // The draft is kept with the invitation, so finishing it without the header still completes the invitation.
      if (invited) await inviteStore!.markStarted(invited.invite.id, new Date().toISOString(), saved.id);
      notify(survey, saved);
      return c.json({ ...forRespondent(saved), resumeToken: `${saved.id}.${secret}` }, 201);
    } catch (e) {
      if (e instanceof QuotaFullError) return c.json(quotaFull(survey, e.quotaId), 409);
      const full = e instanceof SurveyFullError;
      if (!full && !duplicate(e)) throw e;
      // Two sends of the same submission at once: the second finds the first.
      const stored = idempotencyKey ? await repo.findResponseByKey(id, idempotencyKey) : null;
      if (stored) return c.json(forRespondent(stored), 200);
      if (full) return c.json({ error: CLOSED.full[1], reason: "full" as const }, 409);
      const [status, error] = CLOSED.answered;
      return c.json({ error, reason: "answered" as const }, status);
    }
  });

  /** A response, if `token` is its token. */
  const ownedResponse = async (surveyId: string, responseId: string, token: string) => {
    const found = await repo.loadResponse(surveyId, responseId);
    if (!found) return { status: 404 as const, error: "Response not found" };
    const [rid, secret = ""] = token.split(".");
    const expected = Buffer.from(found.tokenHash ?? "", "hex");
    const given = Buffer.from(hashSecret(secret), "hex");
    if (rid !== responseId || !found.tokenHash || expected.length !== given.length || !timingSafeEqual(expected, given)) {
      return { status: 403 as const, error: "Wrong token" };
    }
    return { response: found.response };
  };

  app.openapi(routes.myResponse, async (c) => {
    const { id, responseId } = c.req.valid("param");
    const found = await ownedResponse(id, responseId, c.req.valid("json").token);
    if (!("response" in found)) return c.json({ error: found.error }, found.status);
    return c.json(found.response && forRespondent(found.response), 200);
  });

  app.openapi(routes.forgetResponse, async (c) => {
    const { id, responseId } = c.req.valid("param");
    const found = await ownedResponse(id, responseId, c.req.valid("json").token);
    if (!("response" in found)) return c.json({ error: found.error }, found.status);
    const deleted = await repo.deleteResponse(id, responseId);
    if (deleted) await deleteWithFiles(id, [deleted], originOfRequest(c));
    return c.body(null, 204);
  });

  app.openapi(routes.deleteResponse, async (c) => {
    const { id, responseId } = c.req.valid("param");
    const deleted = await repo.deleteResponse(id, responseId);
    if (!deleted) return c.json({ error: "Response not found" }, 404);
    await deleteWithFiles(id, [deleted], originOfRequest(c));
    return c.body(null, 204);
  });

  /** A partial response, if `token` is its resume token. */
  const partialFor = async (surveyId: string, responseId: string, token: string, allowEdit = false) => {
    const found = await repo.loadResponse(surveyId, responseId);
    if (!found) return { status: 404 as const, error: "Response not found" };
    const [rid, secret = ""] = token.split(".");
    const expected = Buffer.from(found.tokenHash ?? "", "hex");
    const given = Buffer.from(hashSecret(secret), "hex");
    if (rid !== responseId || !found.tokenHash || expected.length !== given.length || !timingSafeEqual(expected, given)) {
      return { status: 403 as const, error: "Wrong resume token" };
    }
    // A survey with `allowEdit` lets the token holder change a submitted response too.
    if (found.response.status !== "partial" && !allowEdit) return { status: 409 as const, error: "The response is already complete" };
    return { response: found.response };
  };

  app.openapi(routes.updateResponse, async (c) => {
    const { id, responseId } = c.req.valid("param");
    const { token, ...input } = c.req.valid("json");
    const survey = await repo.loadSurvey(id);
    if (!survey) return c.json({ error: "Survey not found" }, 404);
    const found = await partialFor(id, responseId, token, survey.settings?.allowEdit);
    if (!("response" in found)) return c.json({ error: found.error }, found.status);
    const partial = input.status === "partial";
    if (partial && found.response!.status !== "partial") return c.json({ error: "A submitted response can't go back to a draft" }, 409);
    const invited = await inviteOf(c, id);
    if (invited && "body" in invited) return c.json(invited.body, invited.status);
    const admitted = await admit(c, survey, input.meta, { creating: false, completing: !partial });
    if (!("respondent" in admitted)) return c.json(admitted.body, admitted.status);
    const spam = await spamCheck(c, survey, input.meta, { completing: !partial, createdAt: found.response!.createdAt });
    if (spam) return c.json(spam.body, spam.status);
    const claimed = withoutBrowserId({ meta: input.meta ?? found.response!.meta }).meta;
    // Only a draft can run out of time; an edit of a submitted response is checked in full.
    const late = !partial && found.response!.status === "partial" && lateFor(survey, claimed, found.response!);
    const meta = late ? claimed : withoutTimeout(claimed);
    const hidden = hiddenOf(survey, meta);
    const checked = check(survey, input.answers, partial, c.req.header("accept-language"), hidden, meta, late);
    if ("bad" in checked) return c.json(checked.bad, 400);
    if (!partial && (await isDuplicate(c, survey, checked.answers))) return c.json(DUPLICATE, 409);
    const overQuota = await overResponseQuota(id, checked.answers, originOfRequest(c));
    if (overQuota) return c.json(overQuota, 413);
    // An edit of a completed response: what its stored answers hold is its own already (see `verifyAnswers`).
    const stored = found.response!.status === "partial" ? undefined : found.response!.answers;
    const refused = await verified(survey, checked.answers, partial, stored);
    if (refused) return c.json(refused, 400);
    const record = await withQuality(
      survey,
      finalize(
        survey,
        withQuiz(
          survey,
          withHidden({ ...input, meta, answers: checked.answers, status: partial ? ("partial" as const) : ("complete" as const) }, hidden),
          checked.answers,
          hidden,
          partial,
        ),
        partial,
      ),
      partial,
    );
    let updated: SurveyResponse;
    try {
      const quotas = partial ? undefined : quotasOf(survey, checked.answers, record.meta);
      // A draft is updated only while it is still one, so another request completing it at the same moment wins once.
      const draft = found.response!.status === "partial";
      const max = draft && !partial ? survey.settings?.maxResponses : undefined;
      const result = await storeCommitted(survey, checked.answers, partial, () =>
        repo.updateResponse(id, responseId, record, {
          ...(quotas ? { quotas } : {}),
          ...(draft ? { onlyIfPartial: true } : {}),
          ...(max !== undefined ? { maxResponses: max } : {}),
        }),
        stored,
      );
      if ("refused" in result) return c.json(result.refused, 400);
      updated = result.stored;
    } catch (e) {
      if (e instanceof QuotaFullError) return c.json(quotaFull(survey, e.quotaId), 409);
      if (e instanceof SurveyFullError) return c.json({ error: CLOSED.full[1], reason: "full" as const }, 409);
      if (e instanceof ResponseCompleteError) return c.json({ error: e.message }, 409);
      throw e;
    }
    const at = new Date().toISOString();
    if (invited) {
      await (partial ? inviteStore!.markStarted(invited.invite.id, at, updated.id) : inviteStore!.markCompleted(invited.invite.id, survey.settings?.anonymous ? null : updated.id, at));
    } else if (!partial && found.response!.status === "partial" && inviteStore?.findInviteByResponse) {
      // A draft started with a personal link and finished without the header completes that invitation too.
      const started = await inviteStore.findInviteByResponse(id, responseId);
      if (started) await inviteStore.markCompleted(started.id, survey.settings?.anonymous ? null : updated.id, at);
    }
    notify(survey, updated);
    if (!partial && found.response!.status === "partial") mail(c, survey, updated);
    return c.json(forRespondent(updated), 200);
  });

  app.openapi(routes.releaseScore, async (c) => {
    const { id, responseId } = c.req.valid("param");
    const found = await repo.loadResponse(id, responseId);
    if (!found) return c.json({ error: "Response not found" }, 404);
    const quiz = (found.response.meta?.quiz ?? null) as Record<string, unknown> | null;
    if (!quiz) return c.json({ error: "Not a quiz response" }, 409);
    const { id: _id, surveyId: _s, createdAt: _c, updatedAt: _u, ...input } = found.response;
    return c.json(await repo.updateResponse(id, responseId, { ...input, meta: { ...input.meta, quiz: { ...quiz, released: true } } }), 200);
  });

  app.openapi(routes.resumeResponse, async (c) => {
    const { id, responseId } = c.req.valid("param");
    const survey = await repo.loadSurvey(id);
    const found = await partialFor(id, responseId, c.req.valid("json").token, survey?.settings?.allowEdit);
    if (!("response" in found)) return c.json({ error: found.error }, found.status);
    return c.json(forRespondent(found.response!), 200);
  });

  app.use(
    "/surveys/:id/files",
    bodyLimit({
      // Room for the multipart envelope around the file.
      maxSize: maxFileSize + 64 * 1024,
      onError: (c) => c.json({ error: `Files are limited to ${formatBytes(maxFileSize)}` }, 413),
    }),
  );

  // ── Remote choices (M45) ──
  const choiceCache = new Map<string, { until: number; choices: { value: string; label: string }[] }>();
  app.openapi(routes.choiceSource, async (c) => {
    const { id, name } = c.req.valid("param");
    const { params } = c.req.valid("json");
    const survey = await repo.loadSurvey(id);
    if (!survey) return c.json({ error: "Survey not found" }, 404);
    const config = Object.hasOwn(options.choiceSources ?? {}, name) ? options.choiceSources![name] : undefined;
    const user = allQuestions(survey).find((q) => (q as { choicesFrom?: { source?: string } }).choicesFrom?.source === name);
    if (!config || !user) return c.json({ error: "No such choice source" }, 404);
    const allowed = new Set((user as { choicesFrom: { dependsOn?: string[] } }).choicesFrom.dependsOn ?? []);
    let url = config.url;
    for (const key of new Set([...config.url.matchAll(/\{([\w.-]+)\}/g)].map((m) => m[1]!))) {
      const given = allowed.has(key) ? params[key] : undefined;
      const text = Array.isArray(given) ? given.join(",") : typeof given === "string" || typeof given === "number" || typeof given === "boolean" ? String(given) : "";
      if (!text || text.length > 200) return c.json({ error: `The source needs "${key}"` }, 400);
      url = url.replaceAll(`{${key}}`, encodeURIComponent(text));
    }
    const hit = choiceCache.get(url);
    if (hit && hit.until > Date.now()) return c.json(hit.choices, 200);
    try {
      const guarded = await guardOutboundUrl(url, options.webhooks?.outbound);
      const headers = { accept: "application/json", "user-agent": "Kvesto-Choices/1" };
      const signal = AbortSignal.timeout(10_000);
      const maxBytes = 2_000_000;
      let status: number;
      let text: string;
      if (options.choiceFetch) {
        const res = await options.choiceFetch(guarded, { headers, redirect: "manual", signal });
        status = res.status;
        text = status >= 200 && status < 300 ? await readCapped(res, maxBytes) : "";
      } else {
        // The connection's own lookup is checked again (DNS rebinding), and reading stops at the limit. A redirect
        // could point anywhere, so none are followed.
        ({ status, body: text } = await getGuarded(guarded, { headers, signal, maxBytes }, options.webhooks?.outbound));
      }
      if (status < 200 || status >= 300) throw new Error(`The source answered ${status}`);
      let list: unknown = JSON.parse(text);
      for (const key of config.items?.split(".").filter(Boolean) ?? []) list = (list as Record<string, unknown> | null)?.[key];
      if (!Array.isArray(list)) throw new Error("The source's answer is not a list");
      const valueField = config.valueField ?? "value";
      const labelField = config.labelField ?? "label";
      const text1 = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
      const choices = list.slice(0, 5000).flatMap((item) => {
        const value = typeof item === "object" && item ? text1((item as Record<string, unknown>)[valueField]) : text1(item);
        const label = typeof item === "object" && item ? text1((item as Record<string, unknown>)[labelField]) || value : value;
        return value ? [{ value: value.slice(0, 500), label: label.slice(0, 500) }] : [];
      });
      if (choiceCache.size >= 500) choiceCache.delete(choiceCache.keys().next().value!);
      choiceCache.set(url, { until: Date.now() + (config.cacheSeconds ?? 300) * 1000, choices });
      return c.json(choices, 200);
    } catch (e) {
      return c.json({ error: e instanceof OutboundUrlError ? `Refused: ${e.message}` : "The choice source could not be read" }, 502);
    }
  });

  app.openapi(routes.uploadFile, async (c) => {
    const { id } = c.req.valid("param");
    const { questionId, file } = c.req.valid("form");
    const survey = await repo.loadSurvey(id);
    if (!survey) return c.json({ error: "Survey not found" }, 404);
    // Only the dates: who may answer and how many responses there are is checked when the answers come.
    const available = surveyAvailability(survey);
    if (!available.open && (available.reason === "closed" || available.reason === "not-open")) {
      return c.json({ error: CLOSED[available.reason][1], reason: available.reason }, 403);
    }
    const question = findElement(survey, questionId)?.element;
    if (!question || !isFileLike(question)) {
      return c.json({ error: "Not a file question", issues: [{ path: ["questionId"], message: `No file question "${questionId}"` }] }, 400);
    }
    if (file.size > maxFileSize) return c.json({ error: `Files are limited to ${formatBytes(maxFileSize)}` }, 413);
    const bytes = new Uint8Array(await file.arrayBuffer());
    // The real type, from the first bytes: a mismatch with the declared type (or a polyglot) is refused.
    const sniffed = checkUploadType(file.type, bytes);
    if ("error" in sniffed) return c.json({ error: sniffed.error, issues: [{ path: ["file"], message: sniffed.error }] }, 400);
    const name = safeFileName(file.name);
    const checked = { name, type: sniffed.type, size: bytes.byteLength };
    const message = validateFile(fileRules(question), checked);
    if (message) return c.json({ error: message, issues: [{ path: ["file"], message }] }, 400);
    // The browser shrinks wide photos before it uploads them; a client that skips that is refused here. Images the
    // header of which can't be read (or that aren't images) are left to the other checks.
    const widest = (question as { maxImageWidth?: number }).maxImageWidth;
    const pixels = widest && checked.type.startsWith("image/") ? imageSize(bytes) : null;
    if (widest && pixels && pixels.width > widest) {
      const tooWide = `The image is ${pixels.width} pixels wide; the most allowed is ${widest}`;
      return c.json({ error: tooWide, issues: [{ path: ["file"], message: tooWide }] }, 400);
    }
    // A recording stops by itself at `maxDuration`; one the container says is longer than that (and some slack for
    // the stop) did not come from the runner. A container that states no length isn't checked.
    const longest = question.type === "recording" ? (question as { maxDuration?: number }).maxDuration : undefined;
    const seconds = longest ? mediaDuration(bytes) : null;
    if (longest && seconds !== null && seconds > longest + Math.max(2, longest * 0.05)) {
      const tooLong = `The recording is ${Math.round(seconds)} seconds long; the longest allowed is ${longest}`;
      return c.json({ error: tooLong, issues: [{ path: ["file"], message: tooLong }] }, 400);
    }
    const quota = options.uploads?.surveyQuota;
    if (quota !== undefined && (await repo.fileBytes(id)) + checked.size > quota) {
      return c.json({ error: `This survey's file storage is full (${formatBytes(quota)})` }, 413);
    }
    if (options.uploads?.scanFile) {
      const verdict = await options.uploads.scanFile({ ...checked, surveyId: id, questionId }, bytes);
      if (verdict !== true) {
        const reason = typeof verdict === "string" && verdict ? verdict : "The file was refused by the virus scanner";
        return c.json({ error: reason, issues: [{ path: ["file"], message: reason }] }, 422);
      }
    }

    const stored = await repo.saveFile({ surveyId: id, questionId, ...checked }, bytes);
    const base = c.req.url.split("?")[0]!.replace(/\/+$/, "");
    return c.json({ name: stored.name, type: stored.type, size: stored.size, url: fileUrl(`${base}/${stored.id}`, id, stored.id) }, 201);
  });

  app.openapi(routes.getFile, async (c) => {
    const { id, fileId } = c.req.valid("param");
    if (options.uploads?.signedUrls) {
      const { expires, signature } = c.req.valid("query");
      if (!fileUrlValid(signingSecret, id, fileId, expires, signature)) return c.json({ error: "This file link has expired" }, 403);
    }
    const found = await repo.loadFile(id, fileId);
    if (!found) return c.json({ error: "File not found" }, 404);
    const { file, data } = found;
    const type = file.type || "application/octet-stream";
    const disposition = INLINE_TYPES.has(type) ? "inline" : "attachment";
    return c.body(data as Uint8Array<ArrayBuffer>, 200, {
      "content-type": type,
      "content-length": String(data.byteLength),
      "content-disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cache-control": "private, max-age=3600",
    });
  });

  /** The list and export filters from a request's query. */
  const filterOf = (c: { req: { queries: (k: string) => string[] | undefined } }, q: { status: "complete" | "partial" | "all"; from?: string; to?: string; test?: "exclude" | "include" | "only"; version?: number; review?: string; assignee?: string; tag?: string; flag?: string; unflagged?: string }) => {
    const hidden = pairs(c.req.queries("hidden"));
    const answers = pairs(c.req.queries("answer"));
    // A bare date for `to` means the whole of that day.
    const until = q.to && /^\d{4}-\d{2}-\d{2}$/.test(q.to) ? `${q.to}T23:59:59.999Z` : q.to;
    return {
      status: q.status,
      ...(q.test && q.test !== "exclude" ? { test: q.test } : {}),
      ...(q.version ? { surveyVersion: q.version } : {}),
      ...(q.review ? { reviewStatus: q.review } : {}),
      ...(q.assignee ? { assignee: q.assignee } : {}),
      ...(q.tag ? { tag: q.tag } : {}),
      ...(q.flag ? { flag: q.flag } : {}),
      ...(q.unflagged === "true" ? { unflagged: true } : {}),
      ...(Object.keys(hidden).length ? { hidden } : {}),
      ...(Object.keys(answers).length ? { answers } : {}),
      ...(q.from ? { from: q.from } : {}),
      ...(until ? { to: until } : {}),
    };
  };
  /**
   * `?answer=` on a `pii` question (or its "other" text) for a caller who may not read those answers: refused, since
   * the count of what matches would tell the masked value one guess at a time.
   */
  const piiFilterRefused = async (c: Context, survey: Survey, answers: Record<string, string> | undefined) => {
    if (!answers) return false;
    const pii = piiQuestions(survey);
    const named = Object.keys(answers).some((k) => pii.has(k) || pii.has(k.replace(/\.other$/, "")));
    return named && !(await canReadPii(c, survey.id));
  };
  const PII_FILTER = { error: "Filtering on a personal (pii) question needs response:read-pii" };

  app.openapi(routes.exportResponses, async (c) => {
    const { id } = c.req.valid("param");
    const query = c.req.valid("query");
    const survey = await repo.loadSurvey(id);
    if (!survey) return c.json({ error: "Survey not found" }, 404);
    const filter = filterOf(c, query);
    if (await piiFilterRefused(c, survey, filter.answers)) return c.json(PII_FILTER, 403);
    const pii = (await canReadPii(c, id)) ? new Set<string>() : piiQuestions(survey);
    const all = [];
    // A page at a time, so a large survey is never one huge query.
    for (let after: { createdAt: string; id: string } | undefined; ; ) {
      const page = await repo.listResponsesPage(id, { limit: 500, offset: 0, ...filter, ...(after ? { after } : {}) });
      all.push(...page.map((r) => resignFiles(pii.size ? maskResponse(survey, r, pii) : r, originOfRequest(c))));
      if (page.length < 500) break;
      after = page.at(-1)!;
    }
    if (query.answers_as === "original" && "originalAnswers" in repo) {
      const originals = await (repo as unknown as ReviewStore).originalAnswers(id);
      all.forEach((r, i) => {
        const original = originals.get(r.id);
        if (original) all[i] = { ...r, answers: pii.size ? maskResponse(survey, { ...r, answers: original }, pii).answers : original };
      });
    }
    const csv = responsesToCsv(survey, all, { values: query.values === "true", locale: preferredLocale(c.req.header("accept-language"), survey) });
    return c.body(csv, 200, {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${survey.id}-responses.csv"`,
      "x-content-type-options": "nosniff",
    });
  });

  // ── Response management and approvals (M78) ──
  const reviewStore = "getReview" in repo ? (repo as unknown as ReviewStore) : null;
  const NO_REVIEWS = { error: "This repository doesn't store reviews" };
  const whoIs = (c: Context) => userOf(c)?.email ?? userOf(c)?.id ?? actorOf(c) ?? "unknown";
  const reviewView = (survey: Survey, response: SurveyResponse, review: ResponseReview | null) => {
    const base = review ?? emptyReview(response.id);
    const step = pendingStep(survey, response, base);
    return { ...base, pendingStep: step ? { name: step.name, approvers: step.approvers } : null, updatedAt: review?.updatedAt ?? null };
  };
  /** Tell everything that listens that a response's review changed. */
  const reviewed = (survey: Survey, response: SurveyResponse, review: ResponseReview) => {
    void (async () => {
      try {
        const { notes: _notes, ...shown } = review;
        await dispatcher.emit(survey, "response.reviewed", maskResponse(survey, response), { review: shown });
        await options.onResponse?.("response.reviewed", response, survey);
      } catch (e) {
        log.error("[kvesto] announcing a review failed", e);
      }
    })();
  };
  /** Mail the people who now have to decide (those of the step's approvers that are email addresses). */
  const askApprovers = (c: Context, survey: Survey, response: SurveyResponse, step: WorkflowStep | null) => {
    const send = options.sendMail;
    if (!send || !step) return;
    const origin = (options.publicUrl ?? new URL(c.req.url).origin).replace(/\/$/, "");
    const link = `${origin}/surveys/${encodeURIComponent(survey.id)}/responses/${encodeURIComponent(response.id)}`;
    void (async () => {
      for (const to of step.approvers.filter((a) => /^[^\s@,;<>"()]+@[^\s@,;<>"()]+\.[^\s@,;<>"()]+$/.test(a))) {
        try {
          await send({ to, subject: `Waiting for your decision: ${textOf(survey.title)}`.replace(/[\r\n]+/g, " ").slice(0, 200), text: `A response is waiting for your decision (${step.name}).\n\n${link}\n` });
        } catch (e) {
          log.error("[kvesto] sending an email failed", e);
        }
      }
    })();
  };
  const found = async (id: string, responseId: string) => {
    const survey = await repo.loadSurvey(id);
    const loaded = survey ? await repo.loadResponse(id, responseId) : null;
    return survey && loaded ? { survey, response: loaded.response } : null;
  };
  const withoutPii = async (c: Context, survey: Survey, response: SurveyResponse) => ((await canReadPii(c, survey.id)) ? response : maskResponse(survey, response, piiQuestions(survey)));

  app.openapi(routes.getReview, async (c) => {
    if (!reviewStore) return c.json(NO_REVIEWS, 501);
    const { id, responseId } = c.req.valid("param");
    const hit = await found(id, responseId);
    if (!hit) return c.json({ error: "No such response" }, 404);
    return c.json(reviewView(hit.survey, hit.response, await reviewStore.getReview(id, responseId)), 200);
  });
  app.openapi(routes.updateReview, async (c) => {
    if (!reviewStore) return c.json(NO_REVIEWS, 501);
    const { id, responseId } = c.req.valid("param");
    const hit = await found(id, responseId);
    if (!hit) return c.json({ error: "No such response" }, 404);
    const { status, assignee, tags, note } = c.req.valid("json");
    const bad = (message: string) => c.json({ error: "Invalid review", issues: [{ path: [] as (string | number)[], message }] }, 400);
    if (status !== undefined) {
      if (!reviewStatuses(hit.survey).includes(status)) return bad(`Unknown status "${status}"`);
      if ((status === "approved" || status === "rejected") && applicableSteps(hit.survey, hit.response).length) return bad("This survey has an approval workflow: use the decisions route");
    }
    const by = whoIs(c);
    // Read and written in one locked step, so a decision or another change made at the same moment isn't overwritten.
    let before = emptyReview(responseId);
    const next = (await reviewStore.changeReview(id, responseId, (stored) => {
      before = stored ?? emptyReview(responseId);
      const now = new Date().toISOString();
      const changed: ResponseReview = { ...before, tags: [...before.tags], notes: [...before.notes], decisions: [...before.decisions], updatedAt: now };
      if (status !== undefined) {
        // Going back to new or in review starts the approvals again.
        if (status === "new" || status === "in-review") changed.decisions = [];
        changed.status = status;
      }
      if (assignee !== undefined) changed.assignee = assignee;
      if (tags) changed.tags = [...new Set(tags)];
      if (note) changed.notes.push({ id: crypto.randomUUID(), at: now, by, text: note });
      return changed;
    }))!;
    // A response entering review with a workflow waits for the first step's approvers.
    if (status === "in-review" && before.status !== "in-review") askApprovers(c, hit.survey, hit.response, pendingStep(hit.survey, hit.response, next));
    if (status !== undefined || assignee !== undefined || tags) reviewed(hit.survey, hit.response, next);
    return c.json(reviewView(hit.survey, hit.response, next), 200);
  });
  app.openapi(routes.decideResponse, async (c) => {
    if (!reviewStore) return c.json(NO_REVIEWS, 501);
    const { id, responseId } = c.req.valid("param");
    const hit = await found(id, responseId);
    if (!hit) return c.json({ error: "No such response" }, 404);
    const { decision, comment, reply } = c.req.valid("json");
    const user = userOf(c);
    const by = whoIs(c);
    const owner = roleOf(c) === "owner";
    // The pending step is read and decided in one locked step, so two decisions at once can't both take the same step.
    const outcome: { refused?: { status: 400 | 403; error: string }; after: WorkflowStep | null } = { after: null };
    const next = await reviewStore.changeReview(id, responseId, (stored) => {
      const before = stored ?? emptyReview(responseId);
      const step = pendingStep(hit.survey, hit.response, before);
      if (!step) {
        outcome.refused = { status: 400, error: "No approval step is waiting for this response" };
        return null;
      }
      // A signed-in user must be one of the step's approvers (or an owner); keys and tokens are administrators.
      if (user && !owner && !step.approvers.some((a) => a.toLowerCase() === user.id.toLowerCase() || a.toLowerCase() === (user.email ?? "").toLowerCase())) {
        outcome.refused = { status: 403, error: "You are not an approver of this step" };
        return null;
      }
      const now = new Date().toISOString();
      const changed: ResponseReview = {
        ...before,
        decisions: [...before.decisions, { step: step.name, by, decision, ...(comment ? { comment } : {}), at: now }],
        updatedAt: now,
      };
      outcome.after = pendingStep(hit.survey, hit.response, changed);
      changed.status = decision === "reject" ? "rejected" : outcome.after ? "in-review" : "approved";
      return changed;
    });
    if (!next) {
      const { status, error } = outcome.refused ?? { status: 400 as const, error: "No approval step is waiting for this response" };
      return c.json({ error }, status);
    }
    if (decision === "approve") askApprovers(c, hit.survey, hit.response, outcome.after);
    if (reply && options.sendMail) {
      const send = options.sendMail;
      void Promise.resolve(send({ to: reply.to, subject: `About your response to ${textOf(hit.survey.title)}`.replace(/[\r\n]+/g, " ").slice(0, 200), text: reply.message })).catch((e) => log.error("[kvesto] sending an email failed", e));
    }
    reviewed(hit.survey, hit.response, next);
    return c.json(reviewView(hit.survey, hit.response, next), 200);
  });
  app.openapi(routes.editResponse, async (c) => {
    if (!reviewStore) return c.json(NO_REVIEWS, 501);
    const { id, responseId } = c.req.valid("param");
    const hit = await found(id, responseId);
    if (!hit) return c.json({ error: "No such response" }, 404);
    if (!hit.survey.settings?.responseEdits) return c.json({ error: "This survey does not allow editing responses (settings.responseEdits)" }, 400);
    const { answers: given, reason } = c.req.valid("json");
    // Only what is given is checked (answers stored earlier were checked when they were submitted), in the same
    // form a respondent would send it; what is not given stays exactly as stored.
    const seed = hit.response.meta?.seed;
    const asShown = hasRandomGroups(hit.survey) && typeof seed === "string" ? randomizeSurvey(hit.survey, seed) : hit.survey;
    const result = validateAnswers(asShown, { ...hit.response.answers, ...(given as Answers) }, {
      hidden: (hit.response.meta?.hidden ?? {}) as Record<string, string>,
      validators: options.validators,
      functions: options.functions,
      locale: preferredLocale(c.req.header("accept-language"), asShown),
      partial: hit.response.status === "partial",
    });
    const mine = result.issues.filter((i) => i.path[0] !== undefined && String(i.path[0]) in given);
    if (mine.length) return c.json({ error: "Answers do not match the survey", issues: mine.map((i) => ({ path: ["answers", ...i.path], message: i.message })) }, 400);
    const changes = Object.fromEntries(Object.keys(given).map((k) => [k, result.answers[k]]).filter(([, v]) => v !== undefined)) as Answers;
    // Put on top of the answers as stored when the change is written, so a correction made at the same moment is kept.
    const revision = await reviewStore.editAnswers(id, responseId, (current) => ({ ...current, ...changes }), whoIs(c), reason ?? null);
    if (!revision) return c.json({ error: "No such response" }, 404);
    const edited = revision.after;
    // A quiz response is scored again on the corrected answers. A score that was already released stays released.
    if (hit.survey.settings?.quiz && hit.response.status !== "partial") {
      const hidden = (hit.response.meta?.hidden ?? {}) as Record<string, string>;
      const rescored = withQuiz(hit.survey, { meta: hit.response.meta }, edited, hidden, false);
      const wasReleased = (hit.response.meta?.quiz as { released?: boolean } | undefined)?.released === true;
      if (wasReleased) (rescored.meta!.quiz as Record<string, unknown>).released = true;
      await repo.setResponseMeta(id, responseId, rescored.meta!);
    }
    const shown = await withoutPii(c, hit.survey, { ...hit.response, answers: revision.before });
    const shownAfter = await withoutPii(c, hit.survey, { ...hit.response, answers: revision.after });
    return c.json({ ...revision, before: shown.answers, after: shownAfter.answers }, 200);
  });
  app.openapi(routes.listRevisions, async (c) => {
    if (!reviewStore) return c.json(NO_REVIEWS, 501);
    const { id, responseId } = c.req.valid("param");
    const hit = await found(id, responseId);
    if (!hit) return c.json({ error: "No such response" }, 404);
    const items = [];
    for (const r of await reviewStore.listRevisions(id, responseId)) {
      items.push({ ...r, before: (await withoutPii(c, hit.survey, { ...hit.response, answers: r.before })).answers, after: (await withoutPii(c, hit.survey, { ...hit.response, answers: r.after })).answers });
    }
    return c.json({ items }, 200);
  });

  app.openapi(routes.recomputeQuality, async (c) => {
    const { id } = c.req.valid("param");
    const survey = await repo.loadSurvey(id);
    if (!survey) return c.json({ error: "Survey not found" }, 404);
    if (!survey.settings?.quality) return c.json({ error: "This survey has no settings.quality" }, 400);
    const all: SurveyResponse[] = [];
    for (let after: { createdAt: string; id: string } | undefined; ; ) {
      const page = await repo.listResponsesPage(id, { limit: 500, offset: 0, status: "complete", ...(after ? { after } : {}) });
      all.push(...page);
      if (page.length < 500) break;
      after = page.at(-1)!;
    }
    const report = qualityReport(survey, all);
    let flagged = 0;
    for (const r of all) {
      const result = report.get(r.id)!;
      if (result.flags.length) flagged++;
      await repo.setResponseMeta(id, r.id, { ...r.meta, quality: result });
    }
    return c.json({ checked: all.length, flagged }, 200);
  });

  // ── Contact lists, invitations and reminders (M56) ──
  const senderFor = (channel: Channel): SendMessage | null =>
    options.sendMessage ?? (channel === "email" && options.sendMail ? (m) => options.sendMail!({ to: m.to, subject: m.subject ?? "", text: m.text }) : null);
  const oneLineText = (s: string) => s.replace(/[\r\n]+/g, " ").slice(0, 200);
  const cleanPhone = (s: string) => s.replace(/[\s()-]/g, "");
  /** Sends one personal message with a fresh token. Returns the token's id and hash, or null when sending failed. */
  const deliver = async (
    surveyId: string,
    baseUrl: string,
    channel: Channel,
    contact: Contact,
    subject: string,
    message: string,
    inviteId?: string,
  ): Promise<{ id: string; hash: string } | null> => {
    const to = channel === "email" ? contact.email : contact.phone;
    const send = senderFor(channel);
    if (!to || !send) return null;
    const t = newInviteToken(inviteId);
    const page = `${baseUrl.replace(/\/$/, "")}/s/${encodeURIComponent(surveyId)}`;
    const link = `${page}#invite=${t.token}`;
    const unsubscribeUrl = `${page}#unsubscribe=${t.token}`;
    try {
      await send({ channel, to, ...(channel === "email" ? { subject: oneLineText(subject) } : {}), text: fillMessage(message, { link, name: contact.name, unsubscribe: unsubscribeUrl }), link, unsubscribeUrl });
      return { id: t.id, hash: t.hash };
    } catch (e) {
      log.error("[kvesto] sending an invitation failed", e);
      return null;
    }
  };
  app.openapi(routes.createContactList, async (c) => {
    if (!inviteStore) return c.json(NO_INVITATIONS, 501);
    const { id } = c.req.valid("param");
    if (!(await repo.surveyExists(id))) return c.json({ error: "Survey not found" }, 404);
    const { name, contacts } = c.req.valid("json");
    // Each person needs at least one address, and every address they give has to be valid.
    const valid = (p: (typeof contacts)[number]) =>
      (p.email || p.phone) && (!p.email || EMAIL.test(p.email.trim())) && (!p.phone || PHONE.test(cleanPhone(p.phone)));
    const bad = contacts.findIndex((p) => !valid(p));
    if (bad >= 0) return c.json({ error: "Invalid list", issues: [{ path: ["contacts", bad], message: "Each person needs a valid email address or an international phone number (+359…)" }] }, 400);
    const list = { id: `lst_${randomBytes(9).toString("base64url")}`, name, createdAt: new Date().toISOString() };
    await inviteStore.createList(id, list, contacts);
    return c.json((await inviteStore.listLists(id)).find((l) => l.id === list.id)!, 201);
  });
  app.openapi(routes.listContactLists, async (c) => {
    if (!inviteStore) return c.json(NO_INVITATIONS, 501);
    const { id } = c.req.valid("param");
    if (!(await repo.surveyExists(id))) return c.json({ error: "Survey not found" }, 404);
    return c.json({ items: await inviteStore.listLists(id) }, 200);
  });
  app.openapi(routes.deleteContactList, async (c) => {
    if (!inviteStore) return c.json(NO_INVITATIONS, 501);
    const { id, listId } = c.req.valid("param");
    return (await inviteStore.deleteList(id, listId)) ? c.body(null, 204) : c.json({ error: "No such list" }, 404);
  });
  app.openapi(routes.sendInvitations, async (c) => {
    if (!inviteStore) return c.json(NO_INVITATIONS, 501);
    const { id, listId } = c.req.valid("param");
    const body = c.req.valid("json");
    const survey = await repo.loadSurvey(id);
    const list = survey ? await inviteStore.getList(id, listId) : null;
    if (!survey || !list) return c.json({ error: "No such list" }, 404);
    if (!senderFor(body.channel)) return c.json({ error: "This server can't send messages: pass sendMessage (or sendMail, for email) to createApp" }, 501);
    const baseUrl = options.publicUrl ?? new URL(c.req.url).origin;
    const size = (await inviteStore.listLists(id)).find((l) => l.id === listId)!.contacts;
    const people = await inviteStore.invitable(id, listId, body.channel);
    const subject = body.subject ?? `Please answer: ${textOf(survey.title, survey.defaultLocale, survey.defaultLocale)}`;
    let sent = 0;
    let failed = 0;
    for (const person of people) {
      const delivered = await deliver(id, baseUrl, body.channel, person, subject, body.message);
      if (!delivered) {
        failed++;
        continue;
      }
      await inviteStore.addInvite({
        id: delivered.id,
        surveyId: id,
        listId,
        contactId: person.id,
        tokenHashes: [delivered.hash],
        channel: body.channel,
        remindAfterDays: body.remind?.afterDays ?? null,
        maxReminders: body.remind?.max ?? null,
        reminderSubject: body.remind?.subject ?? null,
        reminderMessage: body.remind?.message ?? null,
        sentAt: new Date().toISOString(),
        remindedAt: null,
        reminders: 0,
        startedAt: null,
        completedAt: null,
        responseId: null,
      });
      sent++;
    }
    return c.json({ sent, skipped: size - people.length, failed }, 200);
  });
  /** Send the reminders that are due, for one survey or all of them. */
  const remind = async ({ surveyId, now, baseUrl }: { surveyId?: string; now?: Date; baseUrl?: string } = {}) => {
    const out = { sent: 0, failed: 0 };
    if (!inviteStore) return out;
    const origin = baseUrl ?? options.publicUrl;
    if (!origin) throw new Error("Reminders need publicUrl in createApp (the links in them are absolute)");
    const at = (now ?? new Date()).toISOString();
    const surveys = new Map<string, Survey | null>();
    for (const { invite, contact } of await inviteStore.dueReminders(at, surveyId)) {
      if (!surveys.has(invite.surveyId)) surveys.set(invite.surveyId, await repo.loadSurvey(invite.surveyId));
      const survey = surveys.get(invite.surveyId);
      // A survey that is closed, deleted or full no longer wants answers.
      if (!survey) continue;
      const open = surveyAvailability(survey, { now: new Date(at), ...(survey.settings?.maxResponses !== undefined ? { completeResponses: await repo.countResponses(survey.id) } : {}) }).open;
      if (!open) continue;
      const title = textOf(survey.title, survey.defaultLocale, survey.defaultLocale);
      const delivered = await deliver(
        invite.surveyId,
        origin,
        invite.channel,
        contact,
        invite.reminderSubject ?? `Reminder: ${title}`,
        invite.reminderMessage ?? `You haven't answered "${title}" yet. It only takes a moment.`,
        invite.id,
      );
      if (!delivered) {
        out.failed++;
        continue;
      }
      await inviteStore.recordReminder(invite.id, delivered.hash, at);
      out.sent++;
    }
    return out;
  };
  app.openapi(routes.sendReminders, async (c) => {
    if (!inviteStore) return c.json(NO_INVITATIONS, 501);
    const { id } = c.req.valid("param");
    if (!(await repo.surveyExists(id))) return c.json({ error: "Survey not found" }, 404);
    if (!senderFor("email") && !senderFor("sms")) return c.json({ error: "This server can't send messages: pass sendMessage (or sendMail, for email) to createApp" }, 501);
    return c.json(await remind({ surveyId: id, baseUrl: options.publicUrl ?? new URL(c.req.url).origin }), 200);
  });
  app.openapi(routes.unsubscribe, async (c) => {
    if (!inviteStore) return c.json(NO_INVITATIONS, 501);
    const { id } = c.req.valid("param");
    const parsed = parseInviteToken(c.req.valid("json").token);
    const found = parsed ? await inviteStore.findInvite(id, parsed.id) : null;
    if (!parsed || !found || !parsed.matches(found.invite.tokenHashes)) return c.json({ error: "Wrong token" }, 403);
    await inviteStore.unsubscribe(id, found.invite.id, new Date().toISOString());
    return c.body(null, 204);
  });

  // ── Shared reports (M61): numbers only, behind a token that opens one report ──
  const reportStore = "createReport" in repo ? (repo as unknown as ReportStore) : null;
  const NO_REPORTS = { error: "This repository doesn't store reports" };
  app.openapi(routes.createReport, async (c) => {
    if (!reportStore) return c.json(NO_REPORTS, 501);
    const { id } = c.req.valid("param");
    const survey = await repo.loadSurvey(id);
    if (!survey) return c.json({ error: "Survey not found" }, 404);
    const { name, config, minimum, expiresAt } = c.req.valid("json");
    const known = new Set(allQuestions(survey).map((q) => q.id));
    const unknown = (config.crossTabs ?? []).flatMap((t) => [t.row, t.column]).find((q) => !known.has(q));
    if (unknown) return c.json({ error: "Invalid report", issues: [{ path: ["config", "crossTabs"], message: `No question "${unknown}"` }] }, 400);
    const { id: reportId, token, hash } = newReportToken();
    const record = { id: reportId, surveyId: id, name, config: config as Record<string, unknown>, minimum: minimum ?? null, expiresAt: expiresAt ?? null, createdBy: userOf(c)?.id ?? null, createdAt: new Date().toISOString(), revokedAt: null };
    await reportStore.createReport({ ...record, hash });
    return c.json({ ...record, token }, 201);
  });
  app.openapi(routes.listReports, async (c) => {
    if (!reportStore) return c.json(NO_REPORTS, 501);
    const { id } = c.req.valid("param");
    if (!(await repo.surveyExists(id))) return c.json({ error: "Survey not found" }, 404);
    return c.json({ items: (await reportStore.listReports(id)) as never[] }, 200);
  });
  app.openapi(routes.revokeReport, async (c) => {
    if (!reportStore) return c.json(NO_REPORTS, 501);
    const { id, reportId } = c.req.valid("param");
    return (await reportStore.revokeReport(id, reportId, new Date().toISOString())) ? c.body(null, 204) : c.json({ error: "No such report" }, 404);
  });
  app.openapi(routes.sharedReport, async (c) => {
    if (!reportStore) return c.json(NO_REPORTS, 501);
    const refuse = () => c.json({ error: "Invalid, revoked or expired report token" }, 401, { "www-authenticate": 'Bearer realm="kvesto-report"' });
    const given = /^Bearer\s+(\S+)$/i.exec((c.req.header("authorization") ?? "").trim())?.[1];
    const parsed = given ? parseReportToken(given) : null;
    const found = parsed ? await reportStore.findReport(parsed.id) : null;
    if (!parsed || !found || !parsed.matches(found.hash) || found.revokedAt || (found.expiresAt && Date.parse(found.expiresAt) <= Date.now())) return refuse();
    const survey = await repo.loadSurvey(found.surveyId);
    if (!survey) return refuse();
    const all: SurveyResponse[] = [];
    for (let after: { createdAt: string; id: string } | undefined; ; ) {
      const page = await repo.listResponsesPage(found.surveyId, { limit: 500, offset: 0, status: "all", ...(after ? { after } : {}) });
      all.push(...page);
      if (page.length < 500) break;
      after = page.at(-1)!;
    }
    const minimum = Math.max(survey.settings?.reportMinimum ?? DEFAULT_REPORT_MINIMUM, found.minimum ?? 1);
    return c.json(buildReport(survey, all, found.config as ReportConfig, minimum) as never, 200, { "cache-control": "no-store", "x-content-type-options": "nosniff" });
  });

  // ── Comments on elements (M67): for editors, like drafts (survey:read is public, for respondents). Changing the text
  // or deleting is for the author or a workspace owner (a request with no user, such as an admin key's, may too). ──
  guard("GET", "/surveys/:id/comments", "survey:write");
  guard("POST", "/surveys/:id/comments", "survey:write");
  guard("PATCH", "/surveys/:id/comments/:commentId", "survey:write");
  guard("DELETE", "/surveys/:id/comments/:commentId", "survey:write");
  const NO_COMMENTS = { error: "This repository doesn't store comments" };
  const mayChangeComment = (c: Context, comment: { authorId: string | null }) => {
    const user = userOf(c);
    return !user || comment.authorId === user.id || roleOf(c) === "owner";
  };
  app.openapi(routes.listComments, async (c) => {
    if (!repo.listComments) return c.json(NO_COMMENTS, 501);
    const { id } = c.req.valid("param");
    if (!(await repo.surveyExists(id))) return c.json({ error: "Survey not found" }, 404);
    return c.json({ comments: await repo.listComments(id) }, 200);
  });
  app.openapi(routes.addComment, async (c) => {
    if (!repo.addComment || !repo.getComment) return c.json(NO_COMMENTS, 501);
    const { id } = c.req.valid("param");
    if (!(await repo.surveyExists(id))) return c.json({ error: "Survey not found" }, 404);
    const body = c.req.valid("json");
    if (body.parentId && !(await repo.getComment(id, body.parentId))) {
      return c.json({ error: "Invalid comment", issues: [{ path: ["parentId"], message: `No comment "${body.parentId}"` }] }, 400);
    }
    const user = userOf(c);
    const comment = await repo.addComment(id, body, user ? { id: user.id, name: user.name ?? user.email } : undefined);
    return c.json(comment, 201);
  });
  app.openapi(routes.updateComment, async (c) => {
    if (!repo.updateComment || !repo.getComment) return c.json(NO_COMMENTS, 501);
    const { id, commentId } = c.req.valid("param");
    const found = await repo.getComment(id, commentId);
    if (!found) return c.json({ error: "No such comment" }, 404);
    const patch = c.req.valid("json");
    if (patch.text !== undefined && patch.text !== found.text && !mayChangeComment(c, found)) return c.json({ error: "Only the author can change a comment's text" }, 403);
    return c.json(await repo.updateComment(id, commentId, patch), 200);
  });
  app.openapi(routes.deleteComment, async (c) => {
    if (!repo.removeComment || !repo.getComment) return c.json(NO_COMMENTS, 501);
    const { id, commentId } = c.req.valid("param");
    const found = await repo.getComment(id, commentId);
    if (!found) return c.json({ error: "No such comment" }, 404);
    if (!mayChangeComment(c, found)) return c.json({ error: "Only the author can delete a comment" }, 403);
    await repo.removeComment(id, commentId);
    return c.body(null, 204);
  });

  // ── Live co-editing (M67): changes in one order per survey, kept in this process (see `liveHub`) ──
  guard("POST", "/surveys/:id/live", "survey:write");
  // The stream shows the draft as it is edited: for editors too.
  guard("GET", "/surveys/:id/live", "survey:write");
  app.openapi(routes.sendLiveChange, async (c) => {
    const { id } = c.req.valid("param");
    const change = c.req.valid("json") as LiveChange;
    const result = await live.submit(id, change, async () => {
      const current = await (repo.loadDraft ?? repo.loadSurvey)(id);
      if (!current) return { status: 404 as const, body: { error: "Survey not found" } };
      const next = applyOps(current, change.ops);
      const invalid = (issues: { path: (string | number)[]; message: string }[]) => ({ status: 422 as const, body: { error: "The survey would not be valid after this change", issues } });
      const limits = surveyLimitIssues(next, options.limits?.survey);
      if (limits.length) return invalid(limits);
      const parsed = SurveySchema.safeParse(next);
      if (!parsed.success) return invalid(parsed.error.issues.map((i) => ({ path: i.path.filter((p): p is string | number => typeof p !== "symbol"), message: i.message })));
      if (parsed.data.id !== id) return invalid([{ path: ["id"], message: `Expected "${id}"` }]);
      const bad = missingFunctions(parsed.data);
      if (bad) return invalid(bad.issues);
      await repo.saveSurvey(parsed.data);
      return null;
    });
    if ("refused" in result) return c.json(result.refused.body as never, result.refused.status);
    return c.json(result, 200);
  });
  app.openapi(routes.liveChanges, async (c) => {
    const { id } = c.req.valid("param");
    if (!(await repo.surveyExists(id))) return c.json({ error: "Survey not found" }, 404);
    // Every stream is a connection held open: far more than a survey has editors is a mistake or an attack.
    if (live.listening(id) >= LIVE_MAX_STREAMS) return c.json({ error: "Too many editors follow this survey; try again shortly" }, 429, { "retry-after": "30" });
    // A reconnecting EventSource names the last change it got (`<epoch>:<seq>`, the event id): it wins over `since`.
    const since = parseLivePosition(c.req.header("last-event-id")) ?? parseLivePosition(c.req.valid("query").since);
    c.header("X-Accel-Buffering", "no");
    return streamSSE(c, async (stream) => {
      let chain: Promise<unknown> = Promise.resolve();
      let finish!: () => void;
      const closed = new Promise<void>((resolve) => (finish = resolve));
      // A reader too slow for the changes is cut off instead of having them pile up here: it reconnects and gets what
      // it missed, or a reset.
      let waiting = 0;
      const write = (send: () => Promise<unknown>) => {
        if (++waiting > LIVE_MAX_WAITING) return finish();
        chain = chain
          .then(send)
          .catch(() => finish())
          .finally(() => waiting--);
      };
      let epoch = "";
      const sendChange = (change: SequencedChange) => write(() => stream.writeSSE({ event: "change", data: JSON.stringify(change), id: `${epoch}:${change.seq}` }));
      const sub = live.listen(id, since, sendChange, () => finish());
      epoch = sub.epoch;
      if (sub.reset !== undefined) write(() => stream.writeSSE({ event: "reset", data: JSON.stringify({ seq: sub.reset, epoch }), id: `${epoch}:${sub.reset}` }));
      sub.backlog.forEach(sendChange);
      stream.onAbort(finish);
      c.req.raw.signal.addEventListener("abort", () => finish());
      // With each keep-alive the access is checked again: someone removed from the workspace, disabled or signed out
      // stops seeing the draft within that time, not when they close the tab.
      const heartbeat = setInterval(() => {
        write(() => stream.write(": keep-alive\n\n"));
        void Promise.resolve(authorize(c, { action: "survey:write", surveyId: id })).then(
          (verdict) => verdict !== true && finish(),
          () => finish(),
        );
      }, 25_000);
      await closed;
      clearInterval(heartbeat);
      sub.stop();
    }) as never;
  });

  app.openapi(routes.createWebhook, async (c) => {
    const { id } = c.req.valid("param");
    const { url, events } = c.req.valid("json");
    if (!(await repo.surveyExists(id))) return c.json({ error: "Survey not found" }, 404);
    try {
      await guardOutboundUrl(url, options.webhooks?.outbound);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return c.json({ error: "The URL can't be used", issues: [{ path: ["url"], message }] }, 400);
    }
    const { secret, ...hook } = await repo.createWebhook({ surveyId: id, url, events, secret: newWebhookSecret() });
    return c.json({ id: hook.id, url: hook.url, events: hook.events, createdAt: hook.createdAt, secret }, 201);
  });

  app.openapi(routes.listWebhooks, async (c) => {
    const { id } = c.req.valid("param");
    if (!(await repo.surveyExists(id))) return c.json({ error: "Survey not found" }, 404);
    const items = (await repo.listWebhooks(id)).map(({ secret: _s, surveyId: _id, ...h }) => h);
    return c.json({ items }, 200);
  });

  app.openapi(routes.deleteWebhook, async (c) => {
    const { id, webhookId } = c.req.valid("param");
    return (await repo.deleteWebhook(id, webhookId)) ? c.body(null, 204) : c.json({ error: "Webhook not found" }, 404);
  });

  app.openapi(routes.listDeliveries, async (c) => {
    const { id, webhookId } = c.req.valid("param");
    if (!(await repo.listWebhooks(id)).some((h) => h.id === webhookId)) return c.json({ error: "Webhook not found" }, 404);
    const items = (await repo.listDeliveries(webhookId, 100)).map(({ payload: _p, webhookId: _w, ...d }) => d);
    return c.json({ items }, 200);
  });

  // ── The hosted page and the embed script ──
  const hostedHeaders = {
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
  };
  // The scripts and stylesheets are the same until the server restarts, and some are large: each is compressed once,
  // and has an ETag, so a browser that has it is told so (304) instead of being sent it again.
  const packed = new Map<string, { etag: string; gzip: Uint8Array }>();
  const sendAsset = (c: Context, name: string, body: string, type: string, cacheControl: string) => {
    let known = packed.get(name);
    if (!known) packed.set(name, (known = { etag: `"${createHash("sha256").update(body).digest("base64url").slice(0, 22)}"`, gzip: gzipSync(body) }));
    const headers = { ...hostedHeaders, "content-type": `${type}; charset=utf-8`, "cache-control": cacheControl, etag: known.etag, vary: "Accept-Encoding" };
    const has = (c.req.header("if-none-match") ?? "").split(",").map((t) => t.trim().replace(/^W\//, ""));
    if (has.includes(known.etag) || has.includes("*")) return c.body(null, 304, headers);
    // `gzip;q=0` says "not gzip".
    const gzip = (c.req.header("accept-encoding") ?? "").split(",").some((e) => /^gzip(;(?!q=0(\.0*)?$).*)?$/.test(e.replace(/\s/g, "").toLowerCase()));
    return gzip ? c.body(known.gzip as Uint8Array<ArrayBuffer>, 200, { ...headers, "content-encoding": "gzip" }) : c.body(body, 200, headers);
  };
  // Registered before /s/{id}, so "embed.js" is never read as a survey id.
  app.openapi(routes.embedScript, (c) => sendAsset(c, "s/embed.js", EMBED_JS, "text/javascript", "public, max-age=300"));
  app.openapi(routes.swScript, (c) =>
    // The worker fetches this server's own pages, so the default `default-src 'none'` would block it.
    c.body(SW_JS, 200, { ...hostedHeaders, "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache", "content-security-policy": "default-src 'none'; connect-src 'self'" }),
  );
  app.openapi(routes.hostedAsset, (c) => {
    const { file } = c.req.valid("param");
    const { js, css } = hostedAssets();
    const locale = /^locale-(.+)\.js$/.exec(file)?.[1];
    const [body, type] =
      locale ? [hostedLocale(locale), "text/javascript"] : file === "kvesto.js" ? [js, "text/javascript"] : file === "run.js" ? [RUN_JS, "text/javascript"] : file === "kvesto.css" ? [css, "text/css"] : [PAGE_CSS, "text/css"];
    return sendAsset(c, `s/${file}`, body, type, "public, max-age=300");
  });
  app.openapi(routes.shortLink, async (c) => {
    const { id } = c.req.valid("param");
    if (!(await repo.loadSurvey(id))) return c.body("<!doctype html><title>Not found</title><p>This survey doesn't exist.</p>", 404, { "content-type": "text/html; charset=utf-8" });
    // Relative, so it works behind any prefix.
    return c.body(null, 302, { location: `../s/${encodeURIComponent(id)}`, "cache-control": "no-store" });
  });
  app.openapi(routes.hostedSurvey, async (c) => {
    const { id } = c.req.valid("param");
    const survey = await repo.loadSurvey(id);
    const page = survey
      ? hostedPage(id, textOf(survey.title, survey.defaultLocale, survey.defaultLocale), {
          description: textOf(survey.description, survey.defaultLocale, survey.defaultLocale),
          url: options.publicUrl ? `${options.publicUrl.replace(/\/$/, "")}/s/${encodeURIComponent(id)}` : undefined,
        })
      : "<!doctype html><title>Not found</title><p>This survey doesn't exist.</p>";
    return c.body(page, survey ? 200 : 404, {
      ...hostedHeaders,
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": HOSTED_CSP,
      "cache-control": "no-store",
    });
  });

  // ── The self-hosted app (M86) ──
  if (options.app) {
    const title = typeof options.app === "object" && options.app.title ? options.app.title : "Kvesto";
    const NO_APP = "The app needs @kvesto/editor and @kvesto/dashboard installed next to the server.";
    const pageHeaders = { ...hostedHeaders, "content-type": "text/html; charset=utf-8", "content-security-policy": APP_CSP, "cache-control": "no-store" };
    app.openapi(routes.appPage, (c) => (appBundles() ? c.body(appPage(title), 200, pageHeaders) : c.body(NO_APP, 501, { "content-type": "text/plain; charset=utf-8" })));
    app.openapi(routes.invitationPage, (c) => (appBundles() ? c.body(appPage(title), 200, pageHeaders) : c.body(NO_APP, 501, { "content-type": "text/plain; charset=utf-8" })));
    app.openapi(routes.appAsset, (c) => {
      const bundles = appBundles();
      if (!bundles) return c.body(NO_APP, 501, { "content-type": "text/plain; charset=utf-8" });
      const { file } = c.req.valid("param");
      const [body, type] =
        file === "app.js" ? [APP_JS, "text/javascript"] : file === "kvesto.js" ? [fullBundle(), "text/javascript"] : file === "app.css" ? [APP_CSS, "text/css"] : file === "editor.js" ? [bundles.editor, "text/javascript"] : [bundles.dashboard, "text/javascript"];
      return sendAsset(c, `app/${file}`, body, type, "no-cache");
    });
  }

  // ── Test responses (M77) ──
  guard("POST", "/surveys/:id/test-responses", "survey:write");
  guard("DELETE", "/surveys/:id/responses", "response:delete");
  app.openapi(routes.createTestResponses, async (c) => {
    const { id } = c.req.valid("param");
    const { count, seed } = c.req.valid("json");
    const survey = await repo.loadSurvey(id);
    if (!survey) return c.json({ error: "Survey not found" }, 404);
    const hidden = Object.fromEntries((survey.hiddenFields ?? []).map((f) => [f, "test"]));
    const made = generateResponses(survey, { count, seed: seed ?? newSeed(), hidden, functions: options.functions });
    const ids: string[] = [];
    for (const answers of made) {
      const saved = await repo.saveResponse(id, { answers, status: "complete", meta: { test: true, ...(Object.keys(hidden).length ? { hidden } : {}) } } as never, {});
      ids.push(saved.id);
    }
    return c.json({ created: ids.length, ids }, 201);
  });

  app.openapi(routes.deleteTestResponses, async (c) => {
    const { id } = c.req.valid("param");
    if (!(await repo.loadSurvey(id))) return c.json({ error: "Survey not found" }, 404);
    return c.json({ deleted: await repo.deleteTestResponses(id) }, 200);
  });

  app.openapi(routes.listResponses, async (c) => {
    const { id } = c.req.valid("param");
    const { limit, offset } = c.req.valid("query");
    if (!(await repo.surveyExists(id))) return c.json({ error: "Survey not found" }, 404);
    const { cursor } = c.req.valid("query");
    // `?hidden=name:value` and `?answer=question:value` (repeatable), dates and status.
    const filter = filterOf(c, c.req.valid("query"));
    const survey = await repo.loadSurvey(id);
    if (survey && (await piiFilterRefused(c, survey, filter.answers))) return c.json(PII_FILTER, 403);
    const after = cursor ? decodeCursor(cursor) : undefined;
    if (cursor && !after) return c.json({ error: "Invalid cursor", issues: [{ path: ["cursor"], message: "Not a cursor from this API" }] }, 400);
    const [items, total] = await Promise.all([repo.listResponsesPage(id, { limit, offset, ...filter, ...(after ? { after } : {}) }), repo.countResponses(id, filter)]);
    const last = items.at(-1);
    const more = items.length === limit && last;
    const pii = survey && !(await canReadPii(c, id)) ? piiQuestions(survey) : new Set<string>();
    const shown = items.map((r) => resignFiles(survey && pii.size ? maskResponse(survey, r, pii) : r, originOfRequest(c)));
    return c.json({ items: shown, total, limit, offset, ...(more ? { nextCursor: encodeCursor(last) } : {}) }, 200);
  });

  if (options.docs !== false) {
    app.openAPIRegistry.registerComponent("securitySchemes", "bearerAuth", {
      type: "http",
      scheme: "bearer",
      description: "An API key, when the server uses apiKeyAuth. Operations marked with it need the key by default.",
    });
    app.doc31("/openapi.json", {
      openapi: "3.1.0",
      info: {
        title: "Kvesto API",
        version: "0.0.1",
        description: "REST API for storing Kvesto surveys and responses.",
        license: { name: "MIT", url: "https://opensource.org/licenses/MIT" },
      },
    });
    app.get("/docs", Scalar({ url: "openapi.json", pageTitle: "Kvesto API" }));
  }

  // `app.webhooks.flush()` sends what is due now (tests, graceful shutdown); `stop()` ends the retry timers.
  const audit = {
    /** Wait for entries being written. */
    flush: () => auditLog?.flush() ?? Promise.resolve(),
    /** Check the hash chain over the whole log. */
    verify: () => auditLog?.verify() ?? Promise.resolve({ ok: true as const }),
  };
  return Object.assign(app, {
    webhooks: dispatcher,
    uploads,
    privacy,
    audit,
    invitations: { remind },
    /** `close()` ends every open live-editing stream (M67), which a server does before it shuts down. */
    live: { close: () => live.close() },
  });
}

export type KvestoApp = ReturnType<typeof createApp>;
