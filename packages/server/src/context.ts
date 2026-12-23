import { createHash, randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import type { Context } from "hono";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { answerFacts, checkQuestionTypes, fileUrlsIn, formatBytes, mapFileAnswers, maskResponse, piiQuestions, textOf, unknownFunctions, type AnswerFacts, type Answers, type Survey, type SurveyResponse } from "@kvesto/core";
import { DEFAULT_BUDGETS, clientAddress, memoryRateLimitStore } from "./abuse.js";
import type { AuditStore } from "./audit.js";
import { openAccess, type KvestoAction } from "./auth.js";
import type { InvitationStore } from "./invitations.js";
import { liveHub } from "./live.js";
import type { ResponseReview, ReviewStore, SurveyScope } from "./repository.js";
import { emptyReview, pendingStep, reopenedReview, type WorkflowStep } from "./reviews.js";
import { signFileUrl } from "./uploads.js";
import { createWebhookDispatcher } from "./webhooks.js";
import type { WorkspaceStore } from "./workspaces.js";
import type { CreateAppOptions } from "./app.js";

/**
 * What more than one area of `createApp` needs: the repository and the stores on it, the access check, and the
 * helpers for files and hosted assets. Built once per app, before any route is added.
 */
export function createContext(app: OpenAPIHono, options: CreateAppOptions) {
  const log = options.logger ?? console;
  const repo = options.repository;
  const live = liveHub();
  const dispatcher = createWebhookDispatcher(repo, options.webhooks, log);
  const maxFileSize = options.maxFileSize ?? 10 * 1024 * 1024;
  const auditStore = options.audit !== false && "appendAudit" in repo ? (repo as unknown as AuditStore) : null;
  // Behind a proxy that isn't trusted every visitor has the proxy's address, so they share one rate-limit budget:
  // said once, the first time such a request is counted (audit T7).
  let forwardedSeen = false;
  const ipOf = (c: Context) => {
    if (!forwardedSeen && !options.clientAddress?.trustProxy && !options.clientAddress?.clientIp && c.req.header("x-forwarded-for")) {
      forwardedSeen = true;
      log.warn(
        "[kvesto] a request has X-Forwarded-For but no proxy is trusted, so everyone behind the proxy shares one rate-limit budget. " +
          "Set clientAddress.trustProxy to the number of proxies in front (KVESTO_TRUST_PROXY for kvesto-server).",
      );
    }
    return clientAddress(c, options.clientAddress);
  };
  const limiter = options.rateLimit
    ? {
        store: (typeof options.rateLimit === "object" && options.rateLimit.store) || memoryRateLimitStore(),
        budgets: { ...DEFAULT_BUDGETS, ...(typeof options.rateLimit === "object" ? options.rateLimit.budgets : {}) },
      }
    : null;
  // Duplicate detection counts in the same store (or its own one when rate limits are off).
  const spamStore = limiter?.store ?? memoryRateLimitStore();
  const signingSecret = options.signingSecret ?? randomBytes(32).toString("hex");
  // Start tokens, file links and respondent hashes made before the keys per purpose (M93) are still accepted.
  const legacyKeys = options.legacyKeys ?? true;
  // ── Uploads ──
  const FILE_PATH = /\/surveys\/([^/?]+)\/files\/([^/?]+)$/;
  const FILE_BASE = "http://file.invalid";
  /**
   * The survey and file ids of a URL that is `/surveys/S/files/F`: a path, or an absolute http(s) URL whose origin
   * `hostOk` accepts (a `data:` URL's "path" can end the same way, so it is refused).
   */
  const fileMatch = (url: string, hostOk: (origin: string) => boolean): RegExpExecArray | null => {
    let u: URL;
    try {
      u = new URL(url, FILE_BASE);
    } catch {
      return null;
    }
    const relative = u.origin === FILE_BASE && /^\/(?![/\\])/.test(url);
    if (!relative && (!/^https?:$/.test(u.protocol) || !hostOk(u.origin))) return null;
    return FILE_PATH.exec(u.pathname);
  };
  /**
   * A file of this server for signing and for the quota, which always have a request: a path, or an absolute URL on the
   * request's origin or `publicUrl`'s. A respondent's URL to any other host is not ours, and must not be signed (the
   * signature would hand that host a working link).
   */
  const ownFile = (url: string, origin: string): RegExpExecArray | null => {
    const own = [origin, options.publicUrl ? new URL(options.publicUrl).origin : undefined];
    return fileMatch(url, (o) => own.includes(o));
  };
  /**
   * The file a URL names, for deleting: the same on every host. The host never protected a file (a path names it as
   * well), and a file stored under an earlier host (behind a proxy, an internal one) is still that file. What protects it
   * is that only a file answer names one, the survey in the path is the response's, and a file another response mentions
   * is kept (`deleteUnreferencedFiles`).
   */
  const namedFile = (url: string): RegExpExecArray | null => fileMatch(url, () => true);
  const originOfRequest = (c: Context) => new URL(c.req.url).origin;
  /** A file's URL, signed for `uploads.signedUrls.ttlSeconds` when that is on. */
  const fileUrl = (url: string, surveyId: string, fileId: string) => {
    const ttl = options.uploads?.signedUrls?.ttlSeconds;
    return ttl ? `${url.split("?")[0]}?${signFileUrl(signingSecret, surveyId, fileId, Math.floor(Date.now() / 1000) + ttl)}` : url;
  };
  /**
   * The same answers with every file URL of this server signed again, for admins reading them later. What a file is
   * comes from the survey's `facts`, not from a `url` key.
   */
  const resignFiles = <T extends SurveyResponse>(response: T, origin: string, facts: AnswerFacts): T => {
    if (!options.uploads?.signedUrls) return response;
    const answers = mapFileAnswers(response.answers, facts, (file) => {
      const m = ownFile(file.url, origin);
      return m && m[1] === response.surveyId ? { ...file, url: fileUrl(file.url, m[1]!, decodeURIComponent(m[2]!)) } : file;
    });
    return { ...response, answers: answers as Answers };
  };
  /** Bytes the files in these answers take (this server's files by their stored size, data: URLs by length). */
  const answerFileBytes = async (survey: Survey, answers: Answers, origin: string) => {
    const ids: string[] = [];
    let inline = 0;
    mapFileAnswers(answers, answerFacts(survey), (file) => {
      const m = ownFile(file.url, origin);
      if (m && m[1] === survey.id) ids.push(decodeURIComponent(m[2]!));
      else if (file.url.startsWith("data:")) inline += Math.floor(file.url.length * 0.75);
      return file;
    });
    const sizes = await repo.fileSizes(survey.id, [...new Set(ids)]);
    return inline + Object.values(sizes).reduce((a, b) => a + b, 0);
  };
  const overResponseQuota = async (survey: Survey, answers: Answers, origin: string) => {
    const quota = options.uploads?.responseQuota;
    return quota !== undefined && (await answerFileBytes(survey, answers, origin)) > quota
      ? { error: `The files of one response are limited to ${formatBytes(quota)}` }
      : null;
  };
  /** May this request see `pii` answers unmasked? */
  const canReadPii = async (c: Context, surveyId: string) => (await authorize(c, { action: "response:read-pii", surveyId })) === true;
  /** File ids of this survey that the answers name as files (by what the survey says is a file answer). */
  const fileIdsIn = (surveyId: string, answers: Answers, facts: AnswerFacts) => {
    const ids: string[] = [];
    for (const url of fileUrlsIn(answers, facts)) {
      const m = namedFile(url);
      if (m && m[1] === surveyId) ids.push(decodeURIComponent(m[2]!));
    }
    return [...new Set(ids)];
  };
  /** Record the files a stored response is the first to name as its own (see `deleteOwnedFiles`). */
  const claimFiles = async (survey: Survey, response: SurveyResponse) => {
    const ids = fileIdsIn(survey.id, response.answers, answerFacts(survey));
    if (!ids.length) return;
    // The response is stored already: failing the request now would make the client send it again.
    await repo.claimFiles(survey.id, response.id, ids).catch((e) => log.error("[kvesto] recording whose files these are failed", e));
  };
  /**
   * Delete a response's files along with it: those of them that no remaining response mentions. `survey` is the one
   * the responses belong to; left out, it is loaded here.
   */
  const deleteWithFiles = async (surveyId: string, deleted: SurveyResponse[], survey?: Survey | null) => {
    if (!deleted.length) return;
    const facts = answerFacts(survey === undefined ? await repo.loadSurvey(surveyId) : survey);
    const ids = [...new Set(deleted.flatMap((r) => fileIdsIn(surveyId, r.answers, facts)))];
    if (ids.length) await repo.deleteUnreferencedFiles(surveyId, ids);
  };
  const authorize = options.authorize ?? openAccess;
  const guard = (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, action: KvestoAction) =>
    app.on(method, path, async (c, next) => {
      (c as unknown as { set(k: string, v: unknown): void }).set("kvestoAction", action);
      const verdict = await authorize(c, { action, ...(c.req.param("id") ? { surveyId: c.req.param("id") } : {}) });
      if (verdict instanceof Response) return verdict;
      if (verdict !== true) return c.json({ error: "Forbidden" }, 403);
      await next();
    });
  const people = "createWorkspace" in repo ? (repo as unknown as WorkspaceStore) : null;
  const scoped = "listSurveysScoped" in repo ? (repo as unknown as { listSurveysScoped(scope: SurveyScope): ReturnType<typeof repo.listSurveys> }) : null;
  /** A 400 body when the survey calls expression functions this server doesn't have, so they can't silently fail later. */
  const missingFunctions = (survey: Survey) => {
    const messages = [
      ...unknownFunctions(survey, options.functions).map((name) => `Unknown expression function "${name}"`),
      ...checkQuestionTypes(survey),
    ];
    const issues = messages.map((message) => ({ path: [] as (string | number)[], message }));
    // The same for a challenge nobody can check: every submission would fail (audit T1).
    if (survey.settings?.antiSpam?.challenge && !options.verifyChallenge) {
      issues.push({ path: ["settings", "antiSpam", "challenge"], message: "This server can't check a challenge: pass verifyChallenge to createApp" });
    }
    return issues.length ? { error: "Invalid survey JSON", issues } : null;
  };

  const inviteStore = "invitable" in repo ? (repo as unknown as InvitationStore) : null;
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

  /**
   * One computation for everyone who asks for the same thing together, kept for `ttlMs` after it finishes (audit T4):
   * a shared report opened by a hundred people reads the responses once. A failure is not kept. Per process.
   */
  const kept = new Map<string, { until: number; value: Promise<unknown> }>();
  const memo = <T>(key: string, ttlMs: number, compute: () => Promise<T>): Promise<T> => {
    const now = Date.now();
    const hit = kept.get(key);
    if (hit && hit.until > now) return hit.value as Promise<T>;
    for (const [k, v] of kept) if (v.until <= now) kept.delete(k);
    if (kept.size >= 200) kept.delete(kept.keys().next().value!);
    const entry = { until: Number.POSITIVE_INFINITY, value: compute() };
    kept.set(key, entry);
    entry.value.then(
      () => void (entry.until = Date.now() + ttlMs),
      () => void (kept.get(key) === entry && kept.delete(key)),
    );
    return entry.value as Promise<T>;
  };

  /**
   * The newest completed responses of a survey with quality checks, kept for `QUALITY_WINDOW_MS` (audit G3): every
   * submission compares itself with them, and loading 500 responses each time is the cost. A new accepted response is
   * added to the window, so a duplicate sent within it is still caught. At most `QUALITY_WINDOW_SURVEYS` surveys,
   * the oldest dropped. Per process; `stamp` says which survey definition
   * the window was read for (a changed survey gets a new one); `drop` forgets a survey's window.
   */
  const QUALITY_WINDOW_MS = 5000;
  const QUALITY_WINDOW_SURVEYS = 100;
  const QUALITY_WINDOW_SIZE = 500;
  const qualityWindows = new Map<string, { until: number; stamp: string; value: Promise<SurveyResponse[]> }>();
  const qualityWindow = {
    get(surveyId: string, stamp: string, load: () => Promise<SurveyResponse[]>): Promise<SurveyResponse[]> {
      const now = Date.now();
      const hit = qualityWindows.get(surveyId);
      if (hit && hit.until > now && hit.stamp === stamp) return hit.value;
      qualityWindows.delete(surveyId);
      for (const [k, v] of qualityWindows) if (v.until <= now) qualityWindows.delete(k);
      if (qualityWindows.size >= QUALITY_WINDOW_SURVEYS) qualityWindows.delete(qualityWindows.keys().next().value!);
      const entry = { until: Number.POSITIVE_INFINITY, stamp, value: load() };
      qualityWindows.set(surveyId, entry);
      entry.value.then(
        () => void (entry.until = Date.now() + QUALITY_WINDOW_MS),
        () => void (qualityWindows.get(surveyId) === entry && qualityWindows.delete(surveyId)),
      );
      return entry.value;
    },
    /** A response that was stored joins the window (newest first), if there is one. */
    add(surveyId: string, response: SurveyResponse) {
      const hit = qualityWindows.get(surveyId);
      if (!hit || hit.until === Number.POSITIVE_INFINITY) return;
      hit.value = hit.value.then((list) => [response, ...list].slice(0, QUALITY_WINDOW_SIZE));
    },
    drop(surveyId: string) {
      qualityWindows.delete(surveyId);
    },
  };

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
  const reviewStore = "getReview" in repo ? (repo as unknown as ReviewStore) : null;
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
  /**
   * Mail the people who now have to decide (those of the step's approvers that are email addresses). `origin` is where
   * the link in the mail points: never a respondent's Host header, so without one the mail has no link.
   */
  const askApprovers = (origin: string | undefined, survey: Survey, response: SurveyResponse, step: WorkflowStep | null) => {
    const send = options.sendMail;
    if (!send || !step) return;
    const link = origin ? `\n\n${origin.replace(/\/$/, "")}/surveys/${encodeURIComponent(survey.id)}/responses/${encodeURIComponent(response.id)}` : "";
    void (async () => {
      for (const to of step.approvers.filter((a) => /^[^\s@,;<>"()]+@[^\s@,;<>"()]+\.[^\s@,;<>"()]+$/.test(a))) {
        try {
          await send({ to, subject: `Waiting for your decision: ${textOf(survey.title)}`.replace(/[\r\n]+/g, " ").slice(0, 200), text: `A response is waiting for your decision (${step.name}).${link}\n` });
        } catch (e) {
          log.error("[kvesto] sending an email failed", e);
        }
      }
    })();
  };
  /**
   * After the answers changed from `before` to `after`: an approval that no longer covers the steps that apply is
   * reopened, and the approvers of the step that now waits are asked. Returns the review as stored, null if unchanged.
   */
  const reopenApprovals = async (origin: string | undefined, survey: Survey, before: SurveyResponse, after: SurveyResponse): Promise<ResponseReview | null> => {
    if (!reviewStore || !survey.settings?.workflow?.length) return null;
    let stored = emptyReview(after.id);
    const reopened = await reviewStore.changeReview(survey.id, after.id, (current) => {
      stored = current ?? stored;
      return current && reopenedReview(survey, before, after, current);
    });
    const review = reopened ?? stored;
    const step = pendingStep(survey, after, review);
    if (step && (reopened || step !== pendingStep(survey, before, review))) askApprovers(origin, survey, after, step);
    if (reopened) reviewed(survey, after, reopened);
    return reopened;
  };

  return {
    options,
    log,
    repo,
    live,
    dispatcher,
    maxFileSize,
    auditStore,
    ipOf,
    limiter,
    spamStore,
    signingSecret,
    legacyKeys,
    originOfRequest,
    fileUrl,
    resignFiles,
    overResponseQuota,
    canReadPii,
    deleteWithFiles,
    claimFiles,
    authorize,
    guard,
    people,
    scoped,
    missingFunctions,
    inviteStore,
    piiFilterRefused,
    hostedHeaders,
    sendAsset,
    memo,
    qualityWindow,
    reviewStore,
    reviewed,
    askApprovers,
    reopenApprovals,
  };
}

export type AppContext = ReturnType<typeof createContext>;
