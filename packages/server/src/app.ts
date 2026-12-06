import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Context } from "hono";
import { OpenAPIHono } from "@hono/zod-openapi";
import { Scalar } from "@scalar/hono-api-reference";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { requestId } from "hono/request-id";
import { secureHeaders } from "hono/secure-headers";
import {
  answerLimitIssues,
  checkQuestionTypes,
  collectHidden,
  maskResponse,
  piiQuestions,
  walkElements,
  surveyAvailability,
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
  findElement,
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
} from "@kvesto/core";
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
import type { RespondentRecord, SurveyRepository } from "./repository.js";
import * as routes from "./routes.js";
import { guardOutboundUrl } from "./outbound.js";
import { EMBED_JS, HOSTED_CSP, hostedAssets, hostedPage, PAGE_CSS, RUN_JS } from "./hosted.js";
import { checkUploadType, fileUrlValid, safeFileName, signFileUrl } from "./uploads.js";
import { newToken, type TokenStore } from "./tokens.js";
import { actorOf, createAuditLog, type AuditEntry, type AuditStore } from "./audit.js";
import { createWebhookDispatcher, newWebhookSecret, type WebhookEvent, type WebhookOptions } from "./webhooks.js";
import { SEALED_PREFIX } from "./encryption.js";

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
  /** Largest accepted upload in bytes, whatever a question allows. Default 10 MB. */
  maxFileSize?: number;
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
  /** How webhooks are sent (fetch, retry delays, allowed URLs). */
  webhooks?: WebhookOptions;
  /**
   * Called after a response is stored: "response.completed" when it is submitted, "response.updated" when a
   * partial one is saved. For in-process integrations; errors are logged, never shown to the respondent.
   */
  onResponse?: (event: WebhookEvent, response: SurveyResponse, survey: Survey) => void | Promise<void>;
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
  ["GET", /\/health$/],
  ["GET", /\/surveys\/[^/]+$/],
  ["POST", /\/surveys\/[^/]+\/responses$/],
  ["PATCH", /\/surveys\/[^/]+\/responses\/[^/]+$/],
  ["POST", /\/surveys\/[^/]+\/responses\/[^/]+\/(?:resume|mine|forget)$/],
  ["POST", /\/surveys\/[^/]+\/files$/],
  ["GET", /\/surveys\/[^/]+\/files\/[^/]+$/],
  ["GET", /\/s\/[^/]+(?:\/[^/]+)?$/],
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

const CLIENT_META = ["browserId", "honeypot", "start", "challenge"];
/** The response's meta without what the client sends only for checks (browser id, honeypot, start token, CAPTCHA). */
function withoutBrowserId<T extends { meta?: Record<string, unknown> }>(input: T): T {
  if (!input.meta || !CLIENT_META.some((k) => k in input.meta!)) return input;
  const meta = Object.fromEntries(Object.entries(input.meta).filter(([k]) => !CLIENT_META.includes(k)));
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
  if (method === "POST" && /\/surveys\/[^/]+\/files$/.test(path)) return "file:upload";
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

/** A submission after a time limit ran out: accepted unchecked only when the survey has a time limit. */
function timedOut(survey: Survey, meta: Record<string, unknown> | undefined): boolean {
  const claimed = Boolean((meta?.quiz as { timedOut?: unknown } | undefined)?.timedOut ?? meta?.timedOut);
  return claimed && Boolean(survey.settings?.quiz?.timeLimit || survey.pages.some((p) => p.timeLimit));
}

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
  const repo = options.repository;
  const dispatcher = createWebhookDispatcher(repo, options.webhooks);
  /** Tell webhooks and `onResponse` about a stored response, without delaying the reply. */
  const notify = (survey: Survey, response: SurveyResponse) => {
    const event: WebhookEvent = response.status === "partial" ? "response.updated" : "response.completed";
    void (async () => {
      try {
        await options.onResponse?.(event, response, survey);
      } catch (e) {
        console.error("[kvesto] onResponse failed", e);
      }
      try {
        // Webhooks never carry `pii` answers: receivers can fetch them with a key that may read them.
        await dispatcher.emit(survey, event, maskResponse(survey, response));
      } catch (e) {
        console.error("[kvesto] queuing webhooks failed", e);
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
    { creating, completing }: { creating: boolean; completing: boolean },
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
    return { respondent: { id: s.anonymous ? null : id, key } };
  };
  /** A second response with the same respondent key, stored at the same moment, fails the unique index. */
  const duplicate = (e: unknown) => /UNIQUE constraint failed/i.test(String((e as { message?: unknown })?.message ?? e));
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
    console.error(`[kvesto] request ${id} failed:`, err);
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
    console.warn(
      "[kvesto] adminCors allows any origin: any website can call the admin API from a browser that has a key. " +
        "List your editor's and dashboard's origins instead.",
    );
  }
  if (publicCors !== false || adminCors !== false) {
    app.use(
      "*",
      cors({
        exposeHeaders: ["X-Kvesto-Start", "X-Request-Id", "Retry-After"],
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
  const auditLog = auditStore ? createAuditLog(auditStore, options.audit ? options.audit.onAudit : undefined) : null;
  if (auditLog) {
    app.use("*", async (c, next) => {
      await next();
      const action = (c as unknown as { get(k: string): unknown }).get("kvestoAction") as string | undefined;
      if (!action || isRespondentRoute(c.req.method, c.req.path)) return;
      try {
        await auditLog.write({
          at: new Date().toISOString(),
          actor: actorOf(c) ?? "unknown",
          action,
          method: c.req.method,
          path: c.req.path,
          surveyId: c.req.path.match(/\/surveys\/([^/]+)/)?.[1]?.replace(/\.csv$/, "") ?? null,
          status: c.res.status,
          ip: clientAddress(c, options.clientAddress),
          requestId: c.get("requestId"),
        });
      } catch (e) {
        console.error("[kvesto] writing the audit log failed", e);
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
  const FILE_URL = /\/surveys\/([^/?]+)\/files\/([^/?]+)(?:\?[^#]*)?$/;
  /** A file's URL, signed for `uploads.signedUrls.ttlSeconds` when that is on. */
  const fileUrl = (url: string, surveyId: string, fileId: string) => {
    const ttl = options.uploads?.signedUrls?.ttlSeconds;
    return ttl ? `${url.split("?")[0]}?${signFileUrl(signingSecret, surveyId, fileId, Math.floor(Date.now() / 1000) + ttl)}` : url;
  };
  /** The same answers with every file URL of this server signed again, for admins reading them later. */
  const resignFiles = <T extends SurveyResponse>(response: T): T => {
    if (!options.uploads?.signedUrls) return response;
    const visit = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(visit);
      if (!v || typeof v !== "object") return v;
      const o = v as Record<string, unknown>;
      const m = typeof o.url === "string" ? FILE_URL.exec(o.url) : null;
      if (m && m[1] === response.surveyId) return { ...o, url: fileUrl(o.url as string, m[1]!, decodeURIComponent(m[2]!)) };
      return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, visit(x)]));
    };
    return { ...response, answers: visit(response.answers) as Answers };
  };
  /** Bytes the files in these answers take (this server's files by their stored size, data: URLs by length). */
  const answerFileBytes = async (surveyId: string, answers: Answers) => {
    const ids: string[] = [];
    let inline = 0;
    const visit = (v: unknown) => {
      if (Array.isArray(v)) return v.forEach(visit);
      if (!v || typeof v !== "object") return;
      const o = v as Record<string, unknown>;
      if (typeof o.url === "string") {
        const m = FILE_URL.exec(o.url);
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
  const overResponseQuota = async (surveyId: string, answers: Answers) => {
    const quota = options.uploads?.responseQuota;
    return quota !== undefined && (await answerFileBytes(surveyId, answers)) > quota
      ? { error: `The files of one response are limited to ${formatBytes(quota)}` }
      : null;
  };
  /** May this request see `pii` answers unmasked? */
  const canReadPii = async (c: Context, surveyId: string) => (await authorize(c, { action: "response:read-pii", surveyId })) === true;
  /** File ids of this server that the answers refer to. */
  const fileIdsIn = (surveyId: string, answers: Answers) => {
    const ids: string[] = [];
    const visit = (v: unknown) => {
      if (Array.isArray(v)) return v.forEach(visit);
      if (!v || typeof v !== "object") return;
      const o = v as Record<string, unknown>;
      const m = typeof o.url === "string" ? FILE_URL.exec(o.url) : null;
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
  const deleteWithFiles = async (surveyId: string, deleted: SurveyResponse[]) => {
    const ids = [...new Set(deleted.flatMap((r) => fileIdsIn(surveyId, r.answers)))];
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
    const timer = setInterval(() => void privacy.purge().catch((e) => console.error("[kvesto] purging old responses failed", e)), options.purgeEverySeconds * 1000);
    (timer as { unref?: () => void }).unref?.();
  }
  const uploads = {
    /** Delete files that no response refers to and that are older than `orphanAfterSeconds`. Returns how many. */
    sweep: () => repo.deleteOrphanFiles(new Date(Date.now() - (options.uploads?.orphanAfterSeconds ?? 86_400) * 1000).toISOString()),
  };
  if (options.uploads?.sweepEverySeconds) {
    const timer = setInterval(() => void uploads.sweep().catch((e) => console.error("[kvesto] removing unused uploads failed", e)), options.uploads.sweepEverySeconds * 1000);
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
  app.on(
    "POST",
    [
      "/surveys/:id/responses/:responseId/resume",
      "/surveys/:id/responses/:responseId/release",
      "/surveys/:id/responses/:responseId/mine",
      "/surveys/:id/responses/:responseId/forget",
      "/surveys/:id/webhooks",
      "/tokens",
    ],
    tooLarge(jsonBytes),
  );

  if (!options.authorize) {
    console.warn(
      "[kvesto] createApp() has no `authorize` option: anyone can edit surveys and read responses. " +
        "Use apiKeyAuth({ keys }) or your own check before exposing this server.",
    );
  }
  const authorize = options.authorize ?? openAccess;
  const guard = (method: "GET" | "POST" | "PUT" | "DELETE", path: string, action: KvestoAction) =>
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
  guard("GET", "/audit", "audit:read");
  guard("GET", "/audit.csv", "audit:read");
  guard("POST", "/tokens", "token:manage");
  guard("GET", "/tokens", "token:manage");
  guard("DELETE", "/tokens/:tokenId", "token:manage");
  guard("POST", "/surveys/:id/webhooks", "webhook:manage");
  guard("GET", "/surveys/:id/webhooks", "webhook:manage");
  guard("DELETE", "/surveys/:id/webhooks/:webhookId", "webhook:manage");
  guard("GET", "/surveys/:id/webhooks/:webhookId/deliveries", "webhook:manage");
  guard("POST", "/surveys/:id/files", "file:upload");
  guard("GET", "/surveys/:id/files/:fileId", "file:read");

  app.openapi(routes.health, (c) => c.json({ status: "ok" as const }, 200));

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
    const { token, record } = newToken({ name, role, actions, surveyIds, expiresAt });
    await tokenStore.createToken(record);
    const { hash: _h, ...shown } = record;
    return c.json({ ...shown, token }, 201);
  });
  app.openapi(routes.listTokens, async (c) => {
    if (!tokenStore) return c.json(NO_TOKENS, 501);
    return c.json({ items: await tokenStore.listTokens() }, 200);
  });
  app.openapi(routes.revokeToken, async (c) => {
    if (!tokenStore) return c.json(NO_TOKENS, 501);
    return (await tokenStore.revokeToken(c.req.valid("param").tokenId, new Date().toISOString()))
      ? c.body(null, 204)
      : c.json({ error: "No such token" }, 404);
  });

  app.openapi(routes.listSurveys, async (c) => c.json({ items: await repo.listSurveys() }, 200));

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
  ) => {
    const result = validateAnswers(survey, answers, {
      hidden,
      validators: options.validators,
      functions: options.functions,
      locale: preferredLocale(acceptLanguage, survey),
      partial,
    });
    if (!result.issues.length) return { answers: result.answers };
    return {
      bad: {
        error: "Answers do not match the survey",
        issues: result.issues.map((i) => ({ path: ["answers", ...i.path], message: i.message })),
      },
    };
  };

  app.openapi(routes.createSurvey, async (c) => {
    const survey = c.req.valid("json");
    const bad = missingFunctions(survey);
    if (bad) return c.json(bad, 400);
    if (await repo.surveyExists(survey.id)) {
      return c.json({ error: `Survey "${survey.id}" already exists` }, 409);
    }
    return c.json(await repo.createSurvey(survey), 201);
  });

  app.openapi(routes.getSurvey, async (c) => {
    const survey = await repo.loadSurvey(c.req.valid("param").id);
    // A signed "loaded at" time, sent back with the response, for the minimum time to complete.
    if (survey?.settings?.antiSpam?.minSeconds) c.header("X-Kvesto-Start", startToken(signingSecret, survey.id));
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
    return c.json(await repo.saveSurvey(survey), 200);
  });

  app.openapi(routes.deleteSurvey, async (c) => {
    const { id } = c.req.valid("param");
    if (!(await repo.surveyExists(id))) return c.json({ error: "Survey not found" }, 404);
    await repo.deleteSurvey(id);
    return c.body(null, 204);
  });

  app.openapi(routes.submitResponse, async (c) => {
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    const survey = await repo.loadSurvey(id);
    if (!survey) return c.json({ error: "Survey not found" }, 404);
    const partial = input.status === "partial";
    const admitted = await admit(c, survey, input.meta, { creating: true, completing: !partial });
    if (!("respondent" in admitted)) return c.json(admitted.body, admitted.status);
    const { respondent } = admitted;
    const hidden = hiddenOf(survey, input.meta);
    const spam = await spamCheck(c, survey, input.meta, { completing: !partial });
    if (spam) return c.json(spam.body, spam.status);
    const checked = check(survey, input.answers, partial || timedOut(survey, input.meta), c.req.header("accept-language"), hidden);
    if ("bad" in checked) return c.json(checked.bad, 400);
    if (!partial && (await isDuplicate(c, survey, checked.answers))) return c.json(DUPLICATE, 409);
    const overQuota = await overResponseQuota(id, checked.answers);
    if (overQuota) return c.json(overQuota, 413);
    // Answers to questions hidden by conditional logic are dropped, as the core runtime does.
    const { status: _status, ...given } = withoutBrowserId(input);
    const rest = withQuiz(survey, withHidden(given, hidden), checked.answers, hidden, partial);
    const record = finalize(survey, { ...rest, answers: checked.answers }, partial);
    // Every response gets a token: it resumes a partial one, and lets the respondent download or delete theirs.
    const secret = randomBytes(32).toString("base64url");
    try {
      if (!partial) {
        const saved = await repo.saveResponse(id, record, { respondent, tokenHash: hashSecret(secret) });
        notify(survey, saved);
        return c.json({ ...forRespondent(saved), resumeToken: `${saved.id}.${secret}` }, 201);
      }
      const saved = await repo.savePartialResponse(id, record, hashSecret(secret), respondent);
      notify(survey, saved);
      return c.json({ ...forRespondent(saved), resumeToken: `${saved.id}.${secret}` }, 201);
    } catch (e) {
      if (!duplicate(e)) throw e;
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
    if (deleted) await deleteWithFiles(id, [deleted]);
    return c.body(null, 204);
  });

  app.openapi(routes.deleteResponse, async (c) => {
    const { id, responseId } = c.req.valid("param");
    const deleted = await repo.deleteResponse(id, responseId);
    if (!deleted) return c.json({ error: "Response not found" }, 404);
    await deleteWithFiles(id, [deleted]);
    return c.body(null, 204);
  });

  /** A partial response, if `token` is its resume token. */
  const partialFor = async (surveyId: string, responseId: string, token: string) => {
    const found = await repo.loadResponse(surveyId, responseId);
    if (!found) return { status: 404 as const, error: "Response not found" };
    const [rid, secret = ""] = token.split(".");
    const expected = Buffer.from(found.tokenHash ?? "", "hex");
    const given = Buffer.from(hashSecret(secret), "hex");
    if (rid !== responseId || !found.tokenHash || expected.length !== given.length || !timingSafeEqual(expected, given)) {
      return { status: 403 as const, error: "Wrong resume token" };
    }
    if (found.response.status !== "partial") return { status: 409 as const, error: "The response is already complete" };
    return { response: found.response };
  };

  app.openapi(routes.updateResponse, async (c) => {
    const { id, responseId } = c.req.valid("param");
    const { token, ...input } = c.req.valid("json");
    const survey = await repo.loadSurvey(id);
    if (!survey) return c.json({ error: "Survey not found" }, 404);
    const found = await partialFor(id, responseId, token);
    if (!("response" in found)) return c.json({ error: found.error }, found.status);
    const partial = input.status === "partial";
    const admitted = await admit(c, survey, input.meta, { creating: false, completing: !partial });
    if (!("respondent" in admitted)) return c.json(admitted.body, admitted.status);
    const spam = await spamCheck(c, survey, input.meta, { completing: !partial, createdAt: found.response!.createdAt });
    if (spam) return c.json(spam.body, spam.status);
    const meta = withoutBrowserId({ meta: input.meta ?? found.response!.meta }).meta;
    const hidden = hiddenOf(survey, meta);
    const checked = check(survey, input.answers, partial || timedOut(survey, meta), c.req.header("accept-language"), hidden);
    if ("bad" in checked) return c.json(checked.bad, 400);
    if (!partial && (await isDuplicate(c, survey, checked.answers))) return c.json(DUPLICATE, 409);
    const overQuota = await overResponseQuota(id, checked.answers);
    if (overQuota) return c.json(overQuota, 413);
    const updated = await repo.updateResponse(
      id,
      responseId,
      finalize(
        survey,
        withQuiz(
          survey,
          withHidden({ ...input, meta, answers: checked.answers, status: partial ? "partial" : "complete" }, hidden),
          checked.answers,
          hidden,
          partial,
        ),
        partial,
      ),
    );
    notify(survey, updated);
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
    const found = await partialFor(id, responseId, c.req.valid("json").token);
    if (!("response" in found)) return c.json({ error: found.error }, found.status);
    return c.json(found.response, 200);
  });

  app.use(
    "/surveys/:id/files",
    bodyLimit({
      // Room for the multipart envelope around the file.
      maxSize: maxFileSize + 64 * 1024,
      onError: (c) => c.json({ error: `Files are limited to ${formatBytes(maxFileSize)}` }, 413),
    }),
  );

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
    if (!question || (question.type !== "file" && question.type !== "signature")) {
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
  const filterOf = (c: { req: { queries: (k: string) => string[] | undefined } }, q: { status: "complete" | "partial" | "all"; from?: string; to?: string }) => {
    const hidden = pairs(c.req.queries("hidden"));
    const answers = pairs(c.req.queries("answer"));
    // A bare date for `to` means the whole of that day.
    const until = q.to && /^\d{4}-\d{2}-\d{2}$/.test(q.to) ? `${q.to}T23:59:59.999Z` : q.to;
    return {
      status: q.status,
      ...(Object.keys(hidden).length ? { hidden } : {}),
      ...(Object.keys(answers).length ? { answers } : {}),
      ...(q.from ? { from: q.from } : {}),
      ...(until ? { to: until } : {}),
    };
  };

  app.openapi(routes.exportResponses, async (c) => {
    const { id } = c.req.valid("param");
    const query = c.req.valid("query");
    const survey = await repo.loadSurvey(id);
    if (!survey) return c.json({ error: "Survey not found" }, 404);
    const filter = filterOf(c, query);
    const pii = (await canReadPii(c, id)) ? new Set<string>() : piiQuestions(survey);
    const all = [];
    // A page at a time, so a large survey is never one huge query.
    for (let after: { createdAt: string; id: string } | undefined; ; ) {
      const page = await repo.listResponsesPage(id, { limit: 500, offset: 0, ...filter, ...(after ? { after } : {}) });
      all.push(...page.map((r) => resignFiles(pii.size ? maskResponse(survey, r, pii) : r)));
      if (page.length < 500) break;
      after = page.at(-1)!;
    }
    const csv = responsesToCsv(survey, all, { values: query.values === "true", locale: preferredLocale(c.req.header("accept-language"), survey) });
    return c.body(csv, 200, {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${survey.id}-responses.csv"`,
      "x-content-type-options": "nosniff",
    });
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
  // Registered before /s/{id}, so "embed.js" is never read as a survey id.
  app.openapi(routes.embedScript, (c) =>
    c.body(EMBED_JS, 200, { ...hostedHeaders, "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=300" }),
  );
  app.openapi(routes.hostedAsset, (c) => {
    const { file } = c.req.valid("param");
    const { js, css } = hostedAssets();
    const [body, type] =
      file === "kvesto.js" ? [js, "text/javascript"] : file === "run.js" ? [RUN_JS, "text/javascript"] : file === "kvesto.css" ? [css, "text/css"] : [PAGE_CSS, "text/css"];
    return c.body(body, 200, { ...hostedHeaders, "content-type": `${type}; charset=utf-8`, "cache-control": "public, max-age=300" });
  });
  app.openapi(routes.hostedSurvey, async (c) => {
    const { id } = c.req.valid("param");
    const survey = await repo.loadSurvey(id);
    const page = survey ? hostedPage(id, textOf(survey.title, survey.defaultLocale, survey.defaultLocale)) : "<!doctype html><title>Not found</title><p>This survey doesn't exist.</p>";
    return c.body(page, survey ? 200 : 404, {
      ...hostedHeaders,
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": HOSTED_CSP,
      "cache-control": "no-store",
    });
  });

  app.openapi(routes.listResponses, async (c) => {
    const { id } = c.req.valid("param");
    const { limit, offset, status } = c.req.valid("query");
    if (!(await repo.surveyExists(id))) return c.json({ error: "Survey not found" }, 404);
    const { cursor } = c.req.valid("query");
    // `?hidden=name:value` and `?answer=question:value` (repeatable), dates and status.
    const filter = filterOf(c, c.req.valid("query"));
    const after = cursor ? decodeCursor(cursor) : undefined;
    if (cursor && !after) return c.json({ error: "Invalid cursor", issues: [{ path: ["cursor"], message: "Not a cursor from this API" }] }, 400);
    const [items, total] = await Promise.all([repo.listResponsesPage(id, { limit, offset, ...filter, ...(after ? { after } : {}) }), repo.countResponses(id, filter)]);
    const last = items.at(-1);
    const more = items.length === limit && last;
    const survey = await repo.loadSurvey(id);
    const pii = survey && !(await canReadPii(c, id)) ? piiQuestions(survey) : new Set<string>();
    const shown = items.map((r) => resignFiles(survey && pii.size ? maskResponse(survey, r, pii) : r));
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
  return Object.assign(app, { webhooks: dispatcher, uploads, privacy, audit });
}

export type KvestoApp = ReturnType<typeof createApp>;
