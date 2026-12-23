import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import type { Context } from "hono";
import { OpenAPIHono } from "@hono/zod-openapi";
import { Scalar } from "@scalar/hono-api-reference";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { requestId } from "hono/request-id";
import { routePath } from "hono/route";
import { secureHeaders } from "hono/secure-headers";
import {
  answerLimitIssues,
  surveyLimitIssues,
  surveyIssues,
  type AnswerLimits,
  type SurveyLimits,
  registerQuestionType,
  type CustomValidators,
  type ExpressionFunctions,
  type QuestionTypeDefinition,
  type Answers,
  type SurveyResponse,
  type Survey,
} from "@kvesto/core";
import { type SendMail } from "./mail.js";
import { type Authorize } from "./auth.js";
import {
  clientAddress,
  isSurveyId,
  type BudgetName,
  type ClientAddressOptions,
  type RateLimitOptions,
  type VerifyChallenge,
} from "./abuse.js";
import { type SurveyRepository } from "./repository.js";
import * as routes from "./routes.js";
import type { } from "./repository.js";
import { type SendMessage } from "./invitations.js";
import { actorOf, createAuditLog, type AuditEntry } from "./audit.js";
import { MAX_TIMER_MS, type WebhookEvent, type WebhookOptions } from "./webhooks.js";
import { SEALED_PREFIX } from "./encryption.js";
import { createContext } from "./context.js";
import { registerResponses } from "./routes/responses.js";
import { registerSurveys } from "./routes/surveys.js";
import { registerLocalAccounts } from "./routes/local-accounts.js";
import { registerPeople, registerSurveySharing } from "./routes/people.js";
import { registerFiles } from "./routes/files.js";
import { registerResponseList, registerResults } from "./routes/results.js";
import { registerReview } from "./routes/review.js";
import { registerInvitations } from "./routes/invitations.js";
import { registerCollaboration } from "./routes/collaboration.js";
import { registerAdmin } from "./routes/admin.js";
import { registerReports } from "./routes/reports.js";
import { registerWebhooks } from "./routes/webhooks.js";
import { registerSelfHostedApp } from "./routes/self-hosted-app.js";
import { registerHosted } from "./routes/hosted.js";
import { tooLarge } from "./app-helpers.js";

export interface UploadOptions {
  /** Bytes all of a survey's uploads may take. Default: no limit. */
  surveyQuota?: number;
  /** Bytes the files of one response may take. Default: no limit. */
  responseQuota?: number;
  /** Files no response refers to are deleted by `app.uploads.sweep()` once they are this old. Default one day. */
  orphanAfterSeconds?: number;
  /** Run `sweep()` this often (in seconds; at most about 24.8 days, the longest timer). Default: never on its own. */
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

/** Webhook deliveries waiting are counted up to this many: the query reads whole rows, and more is an alarm anyway. */
const METRICS_WAITING_MAX = 1000;

/**
 * What `app.metrics()` returns (and GET /metrics shows). Counted in this process since it started: with several
 * instances, add theirs up. Only `webhooks.waiting` is read from the database, so it covers every instance.
 */
export interface KvestoMetrics {
  /** Responses sent, by status class ("2xx", "3xx", "4xx", "5xx"). */
  requests: { total: number; byStatus: Record<string, number> };
  /** Requests refused with 429: rate limits, sign-in attempt limits, too many live-editing streams. */
  rateLimited: number;
  /** Deliveries not yet sent or given up on (up to 1,000), and those this process gave up on. */
  webhooks: { waiting: number; failed: number };
  uptimeSeconds: number;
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
   * The CAPTCHA widget the hosted page (`/s/<id>`) shows for surveys with `settings.antiSpam.challenge`: Cloudflare
   * Turnstile with this site key. The page then also allows scripts and frames from `challenges.cloudflare.com`, and
   * sends the token with the response for `verifyChallenge`. Without it the hosted page can't answer such a survey
   * (a page of your own that passes `challenge` to `mountSurvey` can).
   */
  captcha?: { provider: "turnstile"; siteKey: string };
  /**
   * The secret the keys for the "loaded at" tokens that `settings.antiSpam.minSeconds` checks and for signed file links
   * are derived from (a key for each, M93). Default: random for this process, so set one when several servers share
   * the work or restarts are common.
   */
  signingSecret?: string;
  /** Upload limits and checks beyond each question's `accept` and `maxSize`. */
  uploads?: UploadOptions;
  /**
   * The audit log of admin requests, kept when the repository can store it (the Drizzle one can). `onAudit` gets each
   * entry, e.g. to forward it to a SIEM; `false` turns the log off.
   */
  audit?: false | { onAudit?: (entry: AuditEntry) => void | Promise<void> };
  /**
   * Run `app.privacy.purge()` (deleting responses older than each survey's `retentionDays`) this often, in seconds.
   * A longer interval than a timer can wait (about 24.8 days) is taken as that.
   */
  purgeEverySeconds?: number;
  /**
   * Serve /openapi.json and the /docs UI. Default true. The UI is a script from a CDN, so `/docs` gets a Content
   * Security Policy that allows only that script (with a nonce for the page's own); `{ script }` replaces the
   * pinned address, for example with a copy on your own origin. `kvesto-server` leaves it off unless `KVESTO_DOCS=on`.
   */
  docs?: boolean | { script?: string };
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
    /**
     * A long random string: the session cookie and the two-factor setup token are signed with keys derived from it,
     * one for each (M93).
     */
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
   * up again or give it back). A verifier object can name the question types its `commit` uses up in `claims`: the
   * server then keeps a hash of each such answer an edit replaces (`meta.heldBefore`), and passes a fourth argument,
   * `heldBefore(key, value)`, true for those, so the response can switch back to what it held.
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
   * The secret the key for the respondent and browser hashes that `oneResponsePer` compares is derived from (M93). Set
   * a long random secret so nobody with the database can test guessed ids against the hashes. Default: a fixed key.
   */
  respondentSecret?: string;
  /**
   * Still accept what was made with the secrets themselves, before each use got a key of its own (M93): start tokens
   * and signed file links made before the upgrade, and the "one response per person" hashes stored before it, which
   * are looked up next to the new ones (`r2:…`) so earlier respondents can't answer again. Default true. The old
   * tokens and links are accepted for this release only; the old hashes are looked up until 1.0.
   */
  legacyKeys?: boolean;
}

/** `stored` and `heldBefore`: only for an edit of a completed response (see `CreateAppOptions.verifyAnswers`). */
export type VerifyAnswers = (survey: Survey, answers: Answers, stored?: Answers, heldBefore?: (key: string, value: unknown) => boolean) => AnswerProblem[] | Promise<AnswerProblem[]>;

/** A check of a completed response's answers (see `CreateAppOptions.verifyAnswers`). */
export type AnswerVerifier =
  | VerifyAnswers
  | {
      verify: VerifyAnswers;
      commit?: VerifyAnswers;
      release?: (survey: Survey, answers: Answers, stored?: Answers, heldBefore?: (key: string, value: unknown) => boolean) => void | Promise<void>;
      claims?: string[];
    };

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
/** The API reference UI, at an exact version: what `/docs` loads is the same every time. */
const DOCS_SCRIPT = "https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.89.0";

export function isRespondentRoute(method: string, path: string): boolean {
  const m = method === "HEAD" ? "GET" : method;
  return PUBLIC_ROUTES.some(([pm, re]) => pm === m && re.test(path));
}
/** `GET /surveys/:id?draft=true`: on a respondent route, but for editors, so audited and limited like admin requests. */
const isDraftRead = (c: Context): boolean =>
  (c.req.method === "GET" || c.req.method === "HEAD") && /\/surveys\/[^/]+$/.test(c.req.path) && c.req.query("draft") !== undefined;
const originIn = (list: string | string[] | false, origin: string): string | null => {
  if (list === false) return null;
  const all = Array.isArray(list) ? list : [list];
  return all.includes("*") ? "*" : all.includes(origin) ? origin : null;
};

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

/**
 * Build the Kvesto REST API as a Hono app. Mount it anywhere:
 * `parent.route("/api/kvesto", createApp({ repository }))`, or serve it
 * standalone (see serve.ts). Runs on Node, Bun, Deno and edge runtimes
 * given a compatible repository.
 */
export function createApp(options: CreateAppOptions) {
  const app = new OpenAPIHono({
    defaultHook: (result, c) => {
      if (!result.success) {
        return c.json({ error: "Validation failed", issues: surveyIssues(result.error) }, 400);
      }
    },
  });

  const ctx = createContext(app, options);
  const { log, repo, live, dispatcher, auditStore, ipOf, limiter, deleteWithFiles, authorize, guard } = ctx;
  for (const type of options.questionTypes ?? []) registerQuestionType(type);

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
  // Counters for `app.metrics()` and GET /metrics, kept in this process. Every 429 is a rate-limit refusal.
  const startedAt = Date.now();
  const byStatus: Record<string, number> = { "2xx": 0, "3xx": 0, "4xx": 0, "5xx": 0 };
  let rateLimited = 0;
  // How long requests took, by route pattern (not by address: the number of routes is fixed).
  const BUCKETS = [0.01, 0.05, 0.1, 0.5, 1, 5];
  const durations = new Map<string, { buckets: number[]; sum: number; count: number }>();
  app.use("*", async (c, next) => {
    const began = performance.now();
    await next();
    const status = `${Math.floor(c.res.status / 100)}xx`;
    byStatus[status] = (byStatus[status] ?? 0) + 1;
    if (c.res.status === 429) rateLimited++;
    const pattern = routePath(c, -1);
    const route = pattern === "/*" || pattern === "*" ? "unmatched" : pattern;
    const seconds = (performance.now() - began) / 1000;
    const entry = durations.get(route) ?? (durations.size < 200 ? durations.set(route, { buckets: BUCKETS.map(() => 0), sum: 0, count: 0 }).get(route) : undefined);
    if (entry) {
      BUCKETS.forEach((le, i) => void (seconds <= le && entry.buckets[i]!++));
      entry.sum += seconds;
      entry.count++;
    }
  });
  const metrics = async (): Promise<KvestoMetrics> => ({
    requests: { total: Object.values(byStatus).reduce((a, b) => a + b, 0), byStatus: { ...byStatus } },
    rateLimited,
    // Every delivery not yet sent or given up on, also those claimed for an attempt right now (read, not claimed).
    webhooks: { waiting: (await repo.dueDeliveries("9999-12-31T23:59:59.999Z", METRICS_WAITING_MAX)).length, failed: dispatcher.failed },
    uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
  });

  // Secure headers on everything. The hosted page may be framed by any site (its CSP says so); nothing else may.
  app.use("*", secureHeaders({ xFrameOptions: false, crossOriginResourcePolicy: false, strictTransportSecurity: false, referrerPolicy: "strict-origin-when-cross-origin" }));
  app.use("*", async (c, next) => {
    await next();
    const h = c.res.headers;
    const path = c.req.path;
    h.set("Cross-Origin-Resource-Policy", isRespondentRoute(c.req.method, path) ? "cross-origin" : "same-origin");
    if (!/\/s\/[^/]+(?:\/[^/]+)?$/.test(path)) h.set("X-Frame-Options", "DENY");
    // The API reference page sets its own policy (it loads its UI from a CDN).
    if (!h.has("content-security-policy")) h.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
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
      if (!action || (isRespondentRoute(c.req.method, c.req.path) && !isDraftRead(c))) return;
      // A monitor asks every few seconds: the refused scrapes are worth a row, the ones that worked are not.
      if (c.req.path === "/metrics" && c.res.ok) return;
      const actor = actorOf(c) ?? "unknown";
      // Only a valid id: any other text is not a survey (and would not fit MySQL's column).
      const pathId = c.req.path.match(/\/surveys\/([^/]+)/)?.[1]?.replace(/\.csv$/, "");
      const surveyId = isSurveyId(pathId) ? pathId : null;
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
  if (limiter) {
    app.use("*", async (c, next) => {
      // Reading the draft is for editors: it counts as an admin request.
      const name = isDraftRead(c) ? "admin" : budgetFor(c.req.method, c.req.path);
      if (!name) return next();
      const budget = limiter.budgets[name];
      // A survey's own budget only for a valid id; any other text (made up, or padded, which MySQL would match with
      // a real id) shares one, so new texts don't make new budgets.
      const pathId = c.req.path.match(/\/surveys\/([^/]+)/)?.[1];
      const surveyId = name === "admin" ? "" : isSurveyId(pathId) ? pathId : pathId === undefined ? "" : "*";
      const { count, resetAt } = await limiter.store.hit(`${name}:${ipOf(c)}:${surveyId}`, budget.windowSeconds * 1000);
      if (count > budget.limit) {
        const retry = Math.max(1, Math.ceil((resetAt - Date.now()) / 1000));
        return c.json({ error: "Too many requests, try again later" }, 429, { "retry-after": String(retry) });
      }
      await next();
    });
  }
  const privacy = {
    /** Delete responses (and their files) older than each survey's `retentionDays`. Returns how many. */
    async purge(): Promise<number> {
      let n = 0;
      for (const { id } of await repo.listSurveys()) {
        const survey = await repo.loadSurvey(id);
        const days = survey?.settings?.retentionDays;
        if (!days) continue;
        const deleted = await repo.deleteResponsesBefore(id, new Date(Date.now() - days * 86_400_000).toISOString());
        await deleteWithFiles(id, deleted, survey);
        n += deleted.length;
      }
      return n;
    },
  };
  if (options.purgeEverySeconds) {
    const timer = setInterval(() => void privacy.purge().catch((e) => log.error("[kvesto] purging old responses failed", e)), Math.min(options.purgeEverySeconds * 1000, MAX_TIMER_MS));
    (timer as { unref?: () => void }).unref?.();
  }
  const uploads = {
    /** Delete files that no response refers to and that are older than `orphanAfterSeconds`. Returns how many. */
    sweep: () => repo.deleteOrphanFiles(new Date(Date.now() - (options.uploads?.orphanAfterSeconds ?? 86_400) * 1000).toISOString()),
  };
  if (options.uploads?.sweepEverySeconds) {
    const timer = setInterval(() => void uploads.sweep().catch((e) => log.error("[kvesto] removing unused uploads failed", e)), Math.min(options.uploads.sweepEverySeconds * 1000, MAX_TIMER_MS));
    (timer as { unref?: () => void }).unref?.();
  }

  // Request body sizes, and document limits checked on the raw JSON before it is parsed (so hostile nesting
  // can't exhaust the stack in validation).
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
    // answer would make reading the whole survey fail. Answers never need it. The prefix is the one every sealed
    // format shares (`kv:enc:`), so a format of a later version is refused by this one already.
    const sealed = sealedLookingPath(answers);
    if (sealed) {
      const message = `Answers can't start with "${SEALED_PREFIX}"`;
      return c.json({ error: message, issues: [{ path: ["answers", ...sealed], message }] }, 400);
    }
    await next();
  };
  // One size limit for every write route: a route is not left without one when it is added. The few that take more
  // say so here; uploads have their own limit (routes/files.ts).
  const oneBody = tooLarge(jsonBytes);
  const surveyBody = tooLarge(surveyBytes);
  const listBody = tooLarge(Math.max(jsonBytes, 4 * 1024 * 1024));
  app.use("*", async (c, next) => {
    const method = c.req.method;
    if (method !== "POST" && method !== "PUT" && method !== "PATCH" && method !== "DELETE") return next();
    const path = c.req.path;
    if (/^\/surveys\/[^/]+\/files$/.test(path)) return next();
    // A live change can add a whole page.
    if ((method === "POST" && path === "/surveys") || (method === "PUT" && /^\/surveys\/[^/]+$/.test(path)) || (method === "POST" && /^\/surveys\/[^/]+\/live$/.test(path))) return surveyBody(c, next);
    // A list of up to 10,000 people is larger than an ordinary body.
    if (method === "POST" && /^\/surveys\/[^/]+\/contact-lists$/.test(path)) return listBody(c, next);
    return oneBody(c, next);
  });

  if (!options.authorize) {
    log.warn(
      "[kvesto] createApp() has no `authorize` option: anyone can edit surveys and read responses. " +
        "Use apiKeyAuth({ keys }) or your own check before exposing this server.",
    );
  }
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
  guard("GET", "/surveys/:id/summary", "response:read");
  guard("GET", "/s/:id", "survey:read");
  guard("GET", "/l/:id", "survey:read");
  guard("GET", "/audit", "audit:read");
  guard("GET", "/audit.csv", "audit:read");
  guard("POST", "/tokens", "token:manage");
  guard("GET", "/tokens", "token:manage");
  guard("DELETE", "/tokens/:tokenId", "token:manage");
  guard("GET", "/capabilities", "survey:list");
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
  // The document limits parse the body, so they come after the guards: a request that is refused is not read.
  app.on("POST", "/surveys", checkSurveyLimits);
  app.on("PUT", "/surveys/:id", checkSurveyLimits);
  app.on("POST", "/surveys/:id/responses", checkAnswerLimits);
  app.on("PATCH", "/surveys/:id/responses/:responseId", checkAnswerLimits);
  app.on("PUT", "/surveys/:id/responses/:responseId/answers", checkAnswerLimits);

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
  // For site administrators, like the audit log (and, like every admin request, each scrape is written to it).
  guard("GET", "/metrics", "audit:read");
  app.openapi(routes.metrics, async (c) => {
    const m = await metrics();
    const lines = [
      "# HELP kvesto_requests_total Responses sent by this process, by status class.",
      "# TYPE kvesto_requests_total counter",
      ...Object.entries(m.requests.byStatus).map(([status, n]) => `kvesto_requests_total{status="${status}"} ${n}`),
      "# HELP kvesto_rate_limited_total Requests refused with 429.",
      "# TYPE kvesto_rate_limited_total counter",
      `kvesto_rate_limited_total ${m.rateLimited}`,
      "# HELP kvesto_webhook_deliveries_waiting Webhook deliveries not yet sent or given up on (up to 1000).",
      "# TYPE kvesto_webhook_deliveries_waiting gauge",
      `kvesto_webhook_deliveries_waiting ${m.webhooks.waiting}`,
      "# HELP kvesto_webhook_deliveries_failed_total Webhook deliveries this process gave up on.",
      "# TYPE kvesto_webhook_deliveries_failed_total counter",
      `kvesto_webhook_deliveries_failed_total ${m.webhooks.failed}`,
      "# HELP kvesto_request_duration_seconds How long requests took, by route pattern.",
      "# TYPE kvesto_request_duration_seconds histogram",
      ...[...durations].flatMap(([route, d]) => [
        ...BUCKETS.map((le, i) => `kvesto_request_duration_seconds_bucket{route="${route}",le="${le}"} ${d.buckets[i]}`),
        `kvesto_request_duration_seconds_bucket{route="${route}",le="+Inf"} ${d.count}`,
        `kvesto_request_duration_seconds_sum{route="${route}"} ${d.sum.toFixed(6)}`,
        `kvesto_request_duration_seconds_count{route="${route}"} ${d.count}`,
      ]),
      "# HELP kvesto_uptime_seconds Seconds since this process started.",
      "# TYPE kvesto_uptime_seconds gauge",
      `kvesto_uptime_seconds ${m.uptimeSeconds}`,
    ];
    return c.text(`${lines.join("\n")}\n`, 200, { "content-type": "text/plain; version=0.0.4; charset=utf-8" });
  });

  // ── The audit log and API tokens ──
  registerAdmin(app, ctx);

  // ── Users and workspaces (M85), when the repository stores them (the Drizzle one does) ──
  registerPeople(app, ctx);

  // ── Local accounts (M85) ──
  registerLocalAccounts(app, ctx);

  registerSurveySharing(app, ctx);

  // ── The question library (M64) and the surveys ──
  registerSurveys(app, ctx);

  // ── Responses, and the invitations (M56) a personal link carries in the X-Kvesto-Invite header ──
  registerResponses(app, ctx);

  registerFiles(app, ctx);

  registerResults(app, ctx);

  // ── Response management and approvals (M78) ──
  registerReview(app, ctx);

  const { remind } = registerInvitations(app, ctx);

  // ── Shared reports (M61): numbers only, behind a token that opens one report ──
  registerReports(app, ctx);

  registerCollaboration(app, ctx);

  registerWebhooks(app, ctx);

  // ── The hosted page and the embed script ──
  registerHosted(app, ctx);

  // ── The self-hosted app (M86) ──
  registerSelfHostedApp(app, ctx);

  // ── Test responses (M77) and the list of responses ──
  registerResponseList(app, ctx);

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
        version: (createRequire(import.meta.url)("../package.json") as { version: string }).version,
        description: "REST API for storing Kvesto surveys and responses.",
        license: { name: "MIT", url: "https://opensource.org/licenses/MIT" },
      },
    });
    const script = (typeof options.docs === "object" && options.docs.script) || DOCS_SCRIPT;
    app.get("/docs", async (c, next) => {
      const nonce = randomBytes(16).toString("base64url");
      const from = new URL(script, c.req.url).origin;
      c.header(
        "Content-Security-Policy",
        `default-src 'none'; script-src 'nonce-${nonce}' ${from}; style-src 'unsafe-inline' ${from}; font-src ${from} data:; img-src 'self' data: https:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      );
      return Scalar({ url: "openapi.json", pageTitle: "Kvesto API", cdn: script, nonce })(c, next);
    });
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
    /** Counters for monitoring (see `KvestoMetrics`); GET /metrics shows them in the Prometheus text format. */
    metrics,
    /** `close()` ends every open live-editing stream (M67), which a server does before it shuts down. */
    live: { close: () => live.close() },
  });
}

export type KvestoApp = ReturnType<typeof createApp>;
