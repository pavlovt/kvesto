import { randomUUID } from "node:crypto";
import { aliasedTable, and, count, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, notExists, or, sql } from "drizzle-orm";
import { answerFacts, piiPaths, type CommentStorage, type LibraryItem, type LibraryStorage, type SurveyComment, type SurveyStorage, type SurveySummary, type VersionStorage } from "@kvesto/core";
import { isFileLike, otherKey, textOf, walkElements, type Answers, type ResponseInput, type Survey, type SurveyResponse } from "@kvesto/schema";
import { answersPlace, createEncryption, filePlace, keepSealed, openAnswers, openText, otherFormatIn, REENCRYPT_PAGE, rekeyAnswers, resealBytes, resealText, revisionPlace, sealAnswers, sealText, textPlace, type EncryptionOptions, type SealContext } from "./encryption.js";
import { knownKeys, legacyPathsReader, mergeKeys, pathsOfDefinition } from "./pii-record.js";

/** A listing row without the columns that are empty: a survey that was never published has no `publishedVersion`. */
export const summaryOf = <T extends { publishedVersion: number | null; publishedAt: string | null }>({ publishedVersion, publishedAt, ...rest }: T) => ({
  ...rest,
  ...(publishedVersion !== null && publishedAt !== null ? { publishedVersion, publishedAt } : {}),
});

/** The survey's title in its default locale, for listings. */
const titleOf = (survey: Survey) => textOf(survey.title, survey.defaultLocale, survey.defaultLocale);
import { apiTokens, auditLog, comments, contactLists, contacts, files, libraryItems, quotaHits, reports, responseReviews, responseRevisions, responses, surveyInvites, surveyShares, surveys, surveyVersions, users, webhookDeliveries, webhooks } from "./db/schema.js";
import type { StoredToken, TokenStore } from "./tokens.js";
import type { AuditStore } from "./audit.js";
import { isNotFound, type FileStore } from "./file-store.js";
import { restoredTwoFactor, workspaceStore, type LocalAccountStore, type WorkspaceStore } from "./workspaces.js";
import { invitationStore, type InvitationStore } from "./invitations.js";
import { durableStores, type DurableStores } from "./stores.js";
import type { KvestoAction } from "./auth.js";
import type { KvestoDb } from "./db/sqlite.js";

/**
 * Persistence used by the REST API. It implements the same `SurveyStorage`
 * contract as the core adapters, plus a few server-only queries, so you can
 * swap it for your own implementation (another database, an existing system).
 */
export interface StoredFile {
  id: string;
  surveyId: string;
  questionId: string;
  name: string;
  type: string;
  size: number;
  createdAt: string;
}

/** Which responses a listing returns. */
export type ResponseStatusFilter = "complete" | "partial" | "all";
export interface ResponseFilter {
  status?: ResponseStatusFilter;
  /** Hidden field values the response must have. */
  hidden?: Record<string, string>;
  /** Answers (top-level question id → value as text) the response must have. */
  answers?: Record<string, string>;
  /** Created on or after / on or before (ISO strings, compared as text). */
  from?: string;
  to?: string;
  /**
   * Test responses (`meta.test`, made by `POST /surveys/{id}/test-responses`): left out by default, so summaries,
   * exports, limits and quotas never count them; `include` adds them, `only` lists just them.
   */
  test?: "exclude" | "include" | "only";
  /** Only the responses to this published version of the survey. */
  surveyVersion?: number;
  /** Review state (M78): `new` also matches a response nobody has touched. */
  reviewStatus?: string;
  assignee?: string;
  tag?: string;
  /** Quality flags (M79): only responses with this flag in `meta.quality.flags`, or (`unflagged`) only those with none. */
  flag?: string;
  unflagged?: boolean;
  /**
   * The caller may not read personal answers: an `answers` filter never matches a response in which that answer was
   * personal when it was stored (its `piiKeys`, or for a row with no record any version of the survey that had it), so
   * the count can't be used to guess a value that is masked.
   */
  piiHidden?: boolean;
}

/** One publish of a survey. */
export interface SurveyVersionInfo {
  version: number;
  createdAt: string;
  note?: string;
}

/** Where a page of responses starts: after this one (newest first). */
export interface ResponseCursor {
  createdAt: string;
  id: string;
}

/** A webhook as stored (the secret is only shown when it is created). */
export interface StoredWebhook {
  id: string;
  surveyId: string;
  url: string;
  events: string[];
  secret: string;
  createdAt: string;
}

export interface StoredDelivery {
  id: string;
  webhookId: string;
  event: string;
  payload: string;
  status: "pending" | "succeeded" | "failed";
  attempts: number;
  lastStatusCode: number | null;
  lastError: string | null;
  nextAttemptAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Who a response is from: the respondent's id (unless the survey is anonymous) and the hash `oneResponsePer` uses. */
export interface RespondentRecord {
  id?: string | null;
  key?: string | null;
}

/** A quota a response counts towards, with its limit (M46). */
export interface QuotaLimit {
  id: string;
  limit: number;
}

/** Thrown by `saveResponse` and `updateResponse` when the response would go over a quota. Nothing was stored. */
export class QuotaFullError extends Error {
  constructor(readonly quotaId: string) {
    super(`Quota "${quotaId}" is full`);
  }
}

/** Thrown by `saveResponse` and `updateResponse` when the survey already has `maxResponses`. Nothing was stored. */
export class SurveyFullError extends Error {
  constructor() {
    super("The survey has all the responses it takes");
  }
}

/** Thrown by `updateResponse` with `onlyIfPartial` when the response is not a draft any more. Nothing was stored. */
export class ResponseCompleteError extends Error {
  constructor() {
    super("The response is already complete");
  }
}

export interface SurveyRepository extends Required<Omit<SurveyStorage, "uploadFile" | "saveProgress" | "loadProgress" | "checkQuotas" | keyof LibraryStorage | keyof VersionStorage | keyof CommentStorage>> {
  saveResponse(
    surveyId: string,
    input: ResponseInput,
    /**
     * `maxResponses`: check the survey has fewer completed responses and store this one in one step, or throw
     * `SurveyFullError`.
     */
    opts?: { resumeToken?: string; respondent?: RespondentRecord; tokenHash?: string; quotas?: QuotaLimit[]; idempotencyKey?: string; maxResponses?: number },
  ): Promise<SurveyResponse>;
  /** The response stored for this idempotency key, if any. */
  findResponseByKey(surveyId: string, key: string): Promise<SurveyResponse | null>;
  /** Completed responses counted towards each quota of a survey. */
  quotaCounts(surveyId: string): Promise<Record<string, number>>;
  /** Delete one response. Returns it, or null when there was none. */
  deleteResponse(surveyId: string, responseId: string): Promise<SurveyResponse | null>;
  /** Delete a survey's responses created before `before` (an ISO time). Returns them. */
  deleteResponsesBefore(surveyId: string, before: string): Promise<SurveyResponse[]>;
  /** The survey as it is being edited. `loadSurvey` gives what respondents see: the published version, once there is one. */
  loadDraft?(id: string): Promise<Survey | null>;
  /** Freeze the draft as a new version and make it the one respondents see. Null when there is no such survey. */
  publishSurvey?(id: string, note?: string): Promise<SurveyVersionInfo | null>;
  listVersions?(id: string): Promise<SurveyVersionInfo[]>;
  loadVersion?(id: string, version: number): Promise<Survey | null>;
  /** Delete every test response of a survey. Returns how many. */
  deleteTestResponses(surveyId: string): Promise<number>;
  /** Delete these files of a survey. Returns how many. (The server itself no longer calls this: it uses `deleteUnreferencedFiles`.) */
  deleteFiles(surveyId: string, fileIds: string[]): Promise<number>;
  /**
   * Delete those of these files of a survey whose id no response of the survey mentions (the same test as
   * `deleteOrphanFiles`, without the age). Returns how many. Call it after the responses are deleted, so a file another
   * response still names stays.
   */
  deleteUnreferencedFiles(surveyId: string, fileIds: string[]): Promise<number>;
  /**
   * Record that these files of a survey are this response's: the first response that names a file owns it, and a file
   * with an owner keeps it. Call it after the response is stored.
   */
  claimFiles(surveyId: string, responseId: string, fileIds: string[]): Promise<void>;
  /** Delete the files a response owns, whoever else names them: its respondent asked to be forgotten. Returns how many. */
  deleteOwnedFiles(surveyId: string, responseId: string): Promise<number>;
  surveyExists(id: string): Promise<boolean>;
  /** Whether a response with this respondent key exists (any status). */
  hasRespondent(surveyId: string, key: string): Promise<boolean>;
  createSurvey(survey: Survey): Promise<Survey>;
  countResponses(surveyId: string, filter?: ResponseFilter): Promise<number>;
  listResponsesPage(
    surveyId: string,
    opts: { limit: number; offset: number; after?: ResponseCursor } & ResponseFilter,
  ): Promise<SurveyResponse[]>;
  /** Store a partial response with the hash of its resume token's secret. */
  savePartialResponse(surveyId: string, input: ResponseInput, tokenHash: string, respondent?: RespondentRecord, idempotencyKey?: string): Promise<SurveyResponse>;
  /** A response with its token hash, for checking a resume token. */
  loadResponse(surveyId: string, responseId: string): Promise<{ response: SurveyResponse; tokenHash: string | null } | null>;
  /**
   * Replace a response's answers and meta, and set its status. With `onlyIfPartial`, only while it is still a draft
   * (else throw `ResponseCompleteError`), so two requests can't both complete it. `maxResponses` as in `saveResponse`.
   */
  updateResponse(
    surveyId: string,
    responseId: string,
    input: ResponseInput,
    opts?: { quotas?: QuotaLimit[]; onlyIfPartial?: boolean; maxResponses?: number },
  ): Promise<SurveyResponse>;
  /** Replace the meta of a response, and nothing else (answers and status stay). */
  setResponseMeta(surveyId: string, responseId: string, meta: Record<string, unknown>): Promise<void>;
  /**
   * Change a response's `meta` as one step no other write of it can come between: `change` gets the stored `meta` and
   * returns the one to store. Does nothing when there is no such response. Without it, a quality recompute or a rescore
   * reads the response again and writes the whole `meta`.
   */
  changeResponseMeta?(surveyId: string, responseId: string, change: (meta: Record<string, unknown>) => Record<string, unknown>): Promise<void>;
  createWebhook(webhook: Omit<StoredWebhook, "id" | "createdAt">): Promise<StoredWebhook>;
  listWebhooks(surveyId: string): Promise<StoredWebhook[]>;
  deleteWebhook(surveyId: string, webhookId: string): Promise<boolean>;
  createDelivery(delivery: Pick<StoredDelivery, "webhookId" | "event" | "payload">): Promise<StoredDelivery>;
  updateDelivery(id: string, patch: Partial<Omit<StoredDelivery, "id" | "webhookId">>): Promise<void>;
  /** A webhook's deliveries, newest first. */
  listDeliveries(webhookId: string, limit: number): Promise<StoredDelivery[]>;
  /**
   * Deliveries still waiting, due at or before `now` (an ISO time), oldest first. With `leaseUntil`, they are claimed
   * in the same step: their next attempt moves to that time, so another server asking meanwhile doesn't get them, and
   * should the caller stop before it records the attempt, they are due again then.
   */
  dueDeliveries(now: string, limit: number, leaseUntil?: string): Promise<(StoredDelivery & { url: string; secret: string })[]>;
  /** Store an uploaded file's bytes (limits are already checked by the API). */
  saveFile(file: Omit<StoredFile, "id" | "createdAt">, data: Uint8Array): Promise<StoredFile>;
  loadFile(surveyId: string, fileId: string): Promise<{ file: StoredFile; data: Uint8Array } | null>;
  /** Bytes of all the files uploaded to a survey. */
  fileBytes(surveyId: string): Promise<number>;
  /** The sizes of these files of a survey, by id (missing ids are left out). */
  fileSizes(surveyId: string, fileIds: string[]): Promise<Record<string, number>>;
  /** Delete files uploaded before `before` (an ISO time) that no response refers to. Returns how many. */
  deleteOrphanFiles(before: string): Promise<number>;
  // Comments (M67): a repository without them answers the comment routes with 501.
  /** A comment, or null when the survey has no such comment. */
  getComment?(surveyId: string, commentId: string): Promise<SurveyComment | null>;
  /** Add a comment; `author` is who wrote it, when known. */
  listComments?(surveyId: string): Promise<SurveyComment[]>;
  addComment?(surveyId: string, input: { elementId?: string | null; parentId?: string | null; text: string }, author?: CommentAuthor): Promise<SurveyComment>;
  /** Change a comment's text or resolve it (`resolved: false` reopens it). Throws when there is no such comment. */
  updateComment?(surveyId: string, commentId: string, patch: { text?: string; resolved?: boolean }): Promise<SurveyComment>;
  /** Delete a comment and the replies to it. */
  removeComment?(surveyId: string, commentId: string): Promise<void>;
}

/** Who wrote a comment. */
export interface CommentAuthor {
  id: string | null;
  name: string | null;
}

/** The ids of a comment and of every reply under it, from a survey's comments. */
export function commentThread(all: { id: string; parentId: string | null }[], commentId: string): string[] {
  const ids = [commentId];
  for (let i = 0; i < ids.length; i++) for (const c of all) if (c.parentId === ids[i] && !ids.includes(c.id)) ids.push(c.id);
  return ids;
}

function toResponse(row: typeof responses.$inferSelect): SurveyResponse {
  return {
    id: row.id,
    surveyId: row.surveyId,
    answers: row.answers,
    ...(row.meta ? { meta: row.meta } : {}),
    status: row.status,
    createdAt: row.createdAt,
    ...(row.updatedAt ? { updatedAt: row.updatedAt } : {}),
    ...(row.respondentId ? { respondentId: row.respondentId } : {}),
    ...(row.surveyVersion != null ? { surveyVersion: row.surveyVersion } : {}),
    ...(row.piiKeys?.length ? { piiKeys: row.piiKeys } : {}),
  };
}

/** `legacy`: the personal paths of the survey's stored versions, for `piiHidden` (see `ResponseFilter`). */
const byFilter = (surveyId: string, { status = "complete", hidden = {}, answers = {}, from, to, test = "exclude", surveyVersion, reviewStatus, assignee, tag, flag, unflagged, piiHidden }: ResponseFilter = {}, legacy: ReadonlySet<string> = new Set()) =>
  and(
    eq(responses.surveyId, surveyId),
    ...(status === "all" ? [] : [eq(responses.status, status)]),
    // Names are checked by the API (letters, digits, - and _), and values are bound parameters.
    ...Object.entries(hidden).map(([name, value]) => sql`json_extract(${responses.meta}, ${`$.hidden.${name}`}) = ${value}`),
    // Numbers and booleans compare as their text, so `score:5` matches 5 and `ok:true` matches true.
    ...Object.entries(answers).map(([q, value]) => {
      const path = `$.${q}`;
      // A list answer (multiple choice) matches when it contains the value.
      const match = sql`((CASE WHEN json_type(${responses.answers}, ${path}) IN ('true', 'false') THEN json_type(${responses.answers}, ${path}) ELSE CAST(json_extract(${responses.answers}, ${path}) AS TEXT) END) = ${value} OR (json_type(${responses.answers}, ${path}) = 'array' AND EXISTS (SELECT 1 FROM json_each(${responses.answers}, ${path}) j WHERE j.value = ${value})))`;
      if (!piiHidden) return match;
      // Not where the answer was personal: `json_each` of a null record has no rows, so a row with none passes the first
      // test, and the second keeps it out when a stored version of the survey had the answer as personal.
      return sql`(${match} AND NOT EXISTS (SELECT 1 FROM json_each(${responses.piiKeys}) k WHERE k.value = ${q})${legacy.has(q) ? sql` AND ${responses.piiKeys} IS NOT NULL` : sql``})`;
    }),
    ...(test === "include" ? [] : [sql`json_extract(${responses.meta}, '$.test') ${test === "only" ? sql`=` : sql`IS NOT`} 1`]),
    ...(surveyVersion !== undefined ? [eq(responses.surveyVersion, surveyVersion)] : []),
    ...(reviewStatus
      ? [
          reviewStatus === "new"
            ? sql`NOT EXISTS (SELECT 1 FROM response_reviews rr WHERE rr.response_id = ${responses.id} AND rr.status <> 'new')`
            : sql`EXISTS (SELECT 1 FROM response_reviews rr WHERE rr.response_id = ${responses.id} AND rr.status = ${reviewStatus})`,
        ]
      : []),
    ...(assignee ? [sql`EXISTS (SELECT 1 FROM response_reviews rr WHERE rr.response_id = ${responses.id} AND rr.assignee = ${assignee})`] : []),
    ...(tag ? [sql`EXISTS (SELECT 1 FROM response_reviews rr, json_each(rr.tags) t WHERE rr.response_id = ${responses.id} AND t.value = ${tag})`] : []),
    ...(flag ? [sql`EXISTS (SELECT 1 FROM json_each(${responses.meta}, '$.quality.flags') f WHERE f.value = ${flag})`] : []),
    ...(unflagged ? [sql`COALESCE(json_array_length(${responses.meta}, '$.quality.flags'), 0) = 0`] : []),
    ...(from ? [gte(responses.createdAt, from)] : []),
    ...(to ? [lte(responses.createdAt, to)] : []),
  );

export interface DrizzleRepositoryOptions {
  /** Encrypt answers to `pii` questions, uploaded files, webhook secrets and contacts at rest. */
  encryption?: EncryptionOptions;
  /**
   * Keep the bytes of uploaded files here (for example `s3FileStore({ … })`) instead of in the database, which then
   * holds only their details. Files uploaded before it was set stay where they are and are still served.
   */
  fileStore?: FileStore;
}

/** Which surveys a listing shows (M85): those of some workspaces, and optionally those that belong to none. */
export interface SurveyScope {
  workspaceIds: string[];
  includeUnassigned: boolean;
}

/** The question library (M64): saved questions and panels, per workspace. */
export interface LibraryStore {
  /** The items of a workspace, or those that belong to none when `workspaceId` is null; oldest first. */
  listLibraryItems(workspaceId: string | null): Promise<LibraryItem[]>;
  addLibraryItem(input: { name: string; element: Record<string, unknown> }, workspaceId: string | null, createdBy: string | null): Promise<LibraryItem>;
  /** False when the workspace has no such item. */
  removeLibraryItem(id: string, workspaceId: string | null): Promise<boolean>;
}

/** A saved report (M61). The token is shown once, when it is made. */
export interface StoredReport {
  id: string;
  surveyId: string;
  name: string;
  config: Record<string, unknown>;
  /** The smallest group it shows, on top of the survey's own setting. */
  minimum: number | null;
  expiresAt: string | null;
  createdBy: string | null;
  createdAt: string;
  revokedAt: string | null;
}

export interface ReportStore {
  createReport(report: StoredReport & { hash: string }): Promise<void>;
  /** A report with its token hash, by id. */
  findReport(id: string): Promise<(StoredReport & { hash: string }) | null>;
  listReports(surveyId: string): Promise<StoredReport[]>;
  /** False when the survey has no such report, or it is revoked already. */
  revokeReport(surveyId: string, id: string, at: string): Promise<boolean>;
}

/** How a response is being handled (M78). A response nobody has touched has none: it is `new`. */
export interface ResponseReview {
  responseId: string;
  status: string;
  assignee: string | null;
  tags: string[];
  notes: { id: string; at: string; by: string; text: string }[];
  /** `nth`: which of the workflow's steps named `step` decided, when it is not the first. */
  decisions: { step: string; nth?: number; by: string; decision: "approve" | "reject"; comment?: string; at: string }[];
  updatedAt: string;
}

/** One correction of a response's answers. */
export interface ResponseRevision {
  id: string;
  responseId: string;
  at: string;
  by: string;
  reason: string | null;
  before: Answers;
  after: Answers;
}

export interface ReviewStore {
  getReview(surveyId: string, responseId: string): Promise<ResponseReview | null>;
  /** Insert or replace. */
  saveReview(surveyId: string, review: ResponseReview): Promise<void>;
  /** Every review of a survey that exists (a response nobody touched has none). */
  listReviews(surveyId: string): Promise<ResponseReview[]>;
  /**
   * Read, change and store a response's review as one step no other change of it can come between (two approvals at
   * once both count). `change` gets the stored review (null when there is none) and returns the one to store, or null
   * to store nothing. Returns what was stored.
   */
  changeReview(surveyId: string, responseId: string, change: (current: ResponseReview | null) => ResponseReview | null): Promise<ResponseReview | null>;
  /**
   * Replace a response's answers and keep the old ones as a revision. Null when there is no such response. Given a
   * function, it gets the stored answers in the transaction that writes, so two corrections at once both count.
   */
  editAnswers(surveyId: string, responseId: string, answers: Answers | ((current: Answers) => Answers), by: string, reason: string | null): Promise<ResponseRevision | null>;
  listRevisions(surveyId: string, responseId: string): Promise<ResponseRevision[]>;
  /** The email addresses of the contacts whose invitation this response answered (none for an anonymous survey). */
  responseContactEmails?(surveyId: string, responseId: string): Promise<string[]>;
  /**
   * The answers as first submitted, for the responses that were edited since. Given `responseIds`, only those of them
   * (a page of an export), so the whole survey's originals need not be held at once.
   */
  originalAnswers(surveyId: string, responseIds?: string[]): Promise<Map<string, Answers>>;
}

export type DrizzleRepository = SurveyRepository & Required<Pick<SurveyRepository, "listComments" | "getComment" | "addComment" | "updateComment" | "removeComment">> & TokenStore & AuditStore & WorkspaceStore & LocalAccountStore & LibraryStore & ReportStore & ReviewStore & InvitationStore & DurableStores & {
  listSurveysScoped(scope: SurveyScope): Promise<SurveySummary[]>;
  /**
   * Encrypt everything again with the current key, in the configured sealed format (and encrypt what was stored before
   * encryption was on, or before a question was marked `pii`). Run it after adding a new current key, before dropping
   * the old one; after an upgrade that brought a new format; and with `format: 1` before going back to a version that
   * only reads the first one. What is there already is left alone, so a second run finds nothing. The counts are
   * rows (a response with its revisions counts once). `skippedResponses`: responses that were written while the run
   * had them read, left as they are (the next run looks again). `otherFormat`: sealed answers still in the other
   * format (text that only looks sealed, which is never opened). Both are left out when 0.
   */
  reencrypt(): Promise<{ responses: number; files: number; webhooks: number; contacts: number; users: number; skippedFiles?: number; skippedResponses?: number; otherFormat?: number }>;
};

export function drizzleRepository(db: KvestoDb, options: DrizzleRepositoryOptions = {}): DrizzleRepository {
  const now = () => new Date().toISOString();
  const enc = options.encryption ? createEncryption(options.encryption) : null;
  /** Where a webhook's secret is sealed. */
  const secretOf = (webhookId: string) => textPlace("webhooks", webhookId, "secret");
  const store = options.fileStore ?? null;
  const objectKey = (surveyId: string, id: string) => `${surveyId}/${id}`;
  /** Files whose bytes are in the store: with one set, a row with no bytes. */
  const inStore = sql`length(${files.data}) = 0`;
  /** A file no response of its survey refers to: a response refers to a file through its URL, which ends in the file id. */
  const unreferenced = sql`not exists (select 1 from ${responses} where ${responses.surveyId} = ${files.surveyId} and instr(${responses.answers}, ${files.id}) > 0)`;
  /** Delete the stored bytes of files whose rows are gone. A failure is logged: the row is already deleted. */
  const dropObjects = async (rows: { surveyId: string; id: string }[]) => {
    if (!store || !rows.length) return;
    try {
      await store.delete(rows.map((r) => objectKey(r.surveyId, r.id)));
    } catch (e) {
      console.error("[kvesto] deleting stored files failed; they stay in the bucket", e);
    }
  };
  /**
   * The survey's `pii` questions whose answers are encrypted (file answers stay as they are: the files are), and what
   * the survey says about its answers (which keys are repeating panels, so sealing never reads that off a value).
   */
  const sealedQuestions = async (surveyId: string, writing = false) => {
    const ids = new Set<string>();
    // A write loads the survey for its personal paths, with encryption on or not; a read only to open what is sealed.
    const survey = enc || writing ? await repo.loadSurvey(surveyId) : null;
    if (survey && enc) {
      walkElements(survey, (el) => {
        if ("pii" in el && el.pii && !isFileLike(el)) {
          ids.add(el.id);
          if ("other" in el && el.other) ids.add(otherKey(el.id));
        }
      });
    }
    return { ids, facts: answerFacts(survey), paths: survey ? piiPaths(survey) : [] };
  };
  /**
   * The answers as they are stored in a response (sealed where the survey says so, each value for its place in that
   * response), and the survey's personal paths for the record.
   */
  const sealing = async (surveyId: string, responseId: string, answers: Answers): Promise<{ answers: Answers; paths: string[] }> => {
    const { ids, facts, paths } = await sealedQuestions(surveyId, true);
    return { answers: enc ? (sealAnswers(enc, answers, ids, facts, answersPlace(surveyId, responseId)) as Answers) : answers, paths };
  };
  /** Every path that was personal in a stored version of the survey (the draft before the first publish): stands in for the record of a row that has none. */
  const legacyPaths = legacyPathsReader({
    async head(surveyId) {
      const row = await db
        .select({ v: surveys.publishedVersion, at: surveyVersions.createdAt })
        .from(surveys)
        .leftJoin(surveyVersions, and(eq(surveyVersions.surveyId, surveys.id), eq(surveyVersions.version, surveys.publishedVersion)))
        .where(eq(surveys.id, surveyId))
        .get();
      return row ? { stamp: row.v == null ? null : `v${row.v}@${row.at ?? ""}` } : null;
    },
    async draft(surveyId) {
      return (await db.select({ d: surveys.definition }).from(surveys).where(eq(surveys.id, surveyId)).get())?.d;
    },
    async versions(surveyId) {
      return (await db.select({ d: surveyVersions.definition }).from(surveyVersions).where(eq(surveyVersions.surveyId, surveyId)).all()).map((r) => r.d);
    },
  });
  /** The legacy paths for `piiHidden` with an answer filter; none otherwise (nothing to load). */
  const legacyFor = async (surveyId: string, filter: ResponseFilter | undefined) =>
    filter?.piiHidden && Object.keys(filter.answers ?? {}).length ? legacyPaths(surveyId) : new Set<string>();
  /** Opens the encrypted values in a survey's stored answers; `place` is where they are stored (a response, or a side of a revision). */
  const opener = async (surveyId: string) => {
    if (!enc) return (answers: Answers, _place: SealContext<"answer">) => answers;
    const { ids } = await sealedQuestions(surveyId);
    return (answers: Answers, place: SealContext<"answer">) => openAnswers(enc, answers, ids, place) as Answers;
  };
  /**
   * Turns a survey's stored rows into responses, each with its record of personal answers: its own `pii_keys`, or for a
   * row with none every stored version's (loaded only when one of `rows` needs it), and what is sealed in it.
   */
  const reader = async (surveyId: string, rows: (typeof responses.$inferSelect)[]) => {
    const open = await opener(surveyId);
    const legacy = rows.some((r) => r.piiKeys == null) ? await legacyPaths(surveyId) : new Set<string>();
    return (row: typeof responses.$inferSelect): SurveyResponse => toResponse({ ...row, answers: open(row.answers, answersPlace(row.surveyId, row.id)), piiKeys: knownKeys(enc, row, legacy) });
  };

  /** Reviews and revisions of responses that no longer exist (deleted, expired or test responses) go with them. */
  const dropOrphans = async (surveyId: string) => {
    await db.delete(quotaHits).where(and(eq(quotaHits.surveyId, surveyId), sql`${quotaHits.responseId} NOT IN (SELECT id FROM responses WHERE survey_id = ${surveyId})`)).run();
    for (const [table, column] of [[responseReviews, responseReviews.responseId], [responseRevisions, responseRevisions.responseId]] as const) {
      const survey = table === responseReviews ? responseReviews.surveyId : responseRevisions.surveyId;
      await db.delete(table).where(and(eq(survey, surveyId), sql`${column} NOT IN (SELECT id FROM responses WHERE survey_id = ${surveyId})`)).run();
    }
  };

  /** Check each quota has room, then run `store` and count the response towards them. Throws `QuotaFullError` first. */
  const takeQuotas = (tx: Pick<typeof db, "select" | "insert">, surveyId: string, responseId: string, quotas: QuotaLimit[], store: () => void) => {
    for (const q of quotas) {
      const n = tx.select({ n: count() }).from(quotaHits).where(and(eq(quotaHits.surveyId, surveyId), eq(quotaHits.quotaId, q.id))).get()?.n ?? 0;
      if (n >= q.limit) throw new QuotaFullError(q.id);
    }
    store();
    for (const q of quotas) tx.insert(quotaHits).values({ surveyId, quotaId: q.id, responseId }).run();
  };

  /** Throw `SurveyFullError` when the survey has `max` completed responses. Call it in the storing transaction. */
  const checkRoom = (tx: Pick<typeof db, "select">, surveyId: string, max: number | undefined) => {
    if (max === undefined) return;
    if ((tx.select({ n: count() }).from(responses).where(byFilter(surveyId)).get()?.n ?? 0) >= max) throw new SurveyFullError();
  };

  const publishedVersionOf = async (surveyId: string) =>
    (await db.select({ v: surveys.publishedVersion }).from(surveys).where(eq(surveys.id, surveyId)).get())?.v ?? null;

  const tokenOf = (row: typeof apiTokens.$inferSelect): StoredToken & { hash: string } => ({
    ...row,
    actions: row.actions as KvestoAction[],
    surveyIds: row.surveyIds ?? null,
  });
  const listSurveys = async (scope?: SurveyScope): Promise<SurveySummary[]> => {
    const where = scope
      ? or(
          scope.workspaceIds.length ? inArray(surveys.workspaceId, scope.workspaceIds) : undefined,
          scope.includeUnassigned ? isNull(surveys.workspaceId) : undefined,
        ) ?? sql`0`
      : undefined;
    const rows = db
      .select({ id: surveys.id, title: surveys.title, updatedAt: surveys.updatedAt, responseCount: count(responses.id), publishedVersion: surveys.publishedVersion, publishedAt: surveyVersions.createdAt })
      .from(surveys)
      .leftJoin(responses, and(eq(responses.surveyId, surveys.id), eq(responses.status, "complete")))
      .leftJoin(surveyVersions, and(eq(surveyVersions.surveyId, surveys.id), eq(surveyVersions.version, surveys.publishedVersion)))
      .where(where)
      .groupBy(surveys.id, surveyVersions.createdAt)
      .orderBy(desc(surveys.updatedAt))
      .all();
    return rows.map(summaryOf);
  };

  const repo: DrizzleRepository = {
    ...workspaceStore(db, enc),
    ...invitationStore(db, enc),
    ...durableStores(db),
    async listLibraryItems(workspaceId) {
      const rows = await db
        .select()
        .from(libraryItems)
        .where(workspaceId ? eq(libraryItems.workspaceId, workspaceId) : isNull(libraryItems.workspaceId))
        .orderBy(libraryItems.createdAt)
        .all();
      return rows.map((r) => ({ id: r.id, name: r.name, element: r.element as unknown as LibraryItem["element"], createdAt: r.createdAt, ...(r.createdBy ? { createdBy: r.createdBy } : {}) }));
    },
    async addLibraryItem({ name, element }, workspaceId, createdBy) {
      const row = { id: randomUUID(), workspaceId, name, element, createdBy, createdAt: now() };
      await db.insert(libraryItems).values(row).run();
      return { id: row.id, name, element: element as unknown as LibraryItem["element"], createdAt: row.createdAt, ...(createdBy ? { createdBy } : {}) };
    },
    async removeLibraryItem(id, workspaceId) {
      const where = and(eq(libraryItems.id, id), workspaceId ? eq(libraryItems.workspaceId, workspaceId) : isNull(libraryItems.workspaceId));
      return (await db.delete(libraryItems).where(where).run()).changes > 0;
    },
    async getReview(surveyId, responseId) {
      const row = await db.select().from(responseReviews).where(and(eq(responseReviews.surveyId, surveyId), eq(responseReviews.responseId, responseId))).get();
      return row ? { responseId: row.responseId, status: row.status, assignee: row.assignee, tags: row.tags, notes: row.notes, decisions: row.decisions, updatedAt: row.updatedAt } : null;
    },
    async changeReview(surveyId, responseId, change) {
      // One synchronous immediate transaction: it holds the write lock from the read to the write.
      return db.transaction(
        (tx) => {
          const row = tx.select().from(responseReviews).where(and(eq(responseReviews.surveyId, surveyId), eq(responseReviews.responseId, responseId))).get();
          const next = change(row ? { responseId: row.responseId, status: row.status, assignee: row.assignee, tags: row.tags, notes: row.notes, decisions: row.decisions, updatedAt: row.updatedAt } : null);
          if (!next) return null;
          const saved = { ...next, surveyId };
          tx.insert(responseReviews).values(saved).onConflictDoUpdate({ target: responseReviews.responseId, set: saved }).run();
          return next;
        },
        { behavior: "immediate" },
      );
    },
    async saveReview(surveyId, review) {
      const row = { ...review, surveyId };
      await db.insert(responseReviews).values(row).onConflictDoUpdate({ target: responseReviews.responseId, set: row }).run();
    },
    async listReviews(surveyId) {
      const rows = await db.select().from(responseReviews).where(eq(responseReviews.surveyId, surveyId)).all();
      return rows.map(({ surveyId: _s, ...review }) => review);
    },
    async editAnswers(surveyId, responseId, answers, by, reason) {
      // What sealing and opening need is read first, so the read, the change and the writes are one synchronous
      // immediate transaction.
      const open = await opener(surveyId);
      const writing = await sealedQuestions(surveyId, true);
      const where = and(eq(responses.surveyId, surveyId), eq(responses.id, responseId));
      // A row with no record needs the survey's stored versions, which can't be read inside the synchronous transaction.
      const recorded = (await db.select({ piiKeys: responses.piiKeys }).from(responses).where(where).get())?.piiKeys;
      const legacy = recorded === null ? await legacyPaths(surveyId) : new Set<string>();
      return db.transaction(
        (tx) => {
          const row = tx.select({ answers: responses.answers, piiKeys: responses.piiKeys }).from(responses).where(where).get();
          if (!row) return null;
          const stored = answersPlace(surveyId, responseId);
          const before = open(row.answers, stored);
          // Sealed by the live survey, and what was sealed in the stored answers stays sealed, whatever the survey says now.
          // Each copy is sealed for its own place: the response's answers, and the two sides of the revision.
          const sealed = (a: Answers, place: SealContext<"answer">) => (enc ? (keepSealed(enc, sealAnswers(enc, a, writing.ids, writing.facts, place), row.answers, place) as Answers) : a);
          const revision: ResponseRevision = { id: randomUUID(), responseId, at: now(), by, reason, before, after: typeof answers === "function" ? answers(before) : answers };
          tx.update(responses).set({ answers: sealed(revision.after, stored), piiKeys: mergeKeys(knownKeys(enc, row, legacy), writing.paths), updatedAt: revision.at }).where(where).run();
          tx.insert(responseRevisions).values({ ...revision, surveyId, before: sealed(before, revisionPlace(surveyId, responseId, revision.id, "before")), after: sealed(revision.after, revisionPlace(surveyId, responseId, revision.id, "after")) }).run();
          return revision;
        },
        { behavior: "immediate" },
      );
    },
    async responseContactEmails(surveyId, responseId) {
      const invites = await db.select({ id: surveyInvites.id }).from(surveyInvites).where(and(eq(surveyInvites.surveyId, surveyId), eq(surveyInvites.responseId, responseId))).all();
      // Through `findInvite`, which opens a sealed address.
      const found = await Promise.all(invites.map((i) => (this as unknown as InvitationStore).findInvite(surveyId, i.id)));
      return found.flatMap((f) => (f?.contact.email ? [f.contact.email] : []));
    },
    async listRevisions(surveyId, responseId) {
      const rows = await db.select().from(responseRevisions).where(and(eq(responseRevisions.surveyId, surveyId), eq(responseRevisions.responseId, responseId))).orderBy(responseRevisions.at).all();
      const open = await opener(surveyId);
      return rows.map(({ surveyId: _s, ...r }) => ({ ...r, before: open(r.before, revisionPlace(surveyId, r.responseId, r.id, "before")), after: open(r.after, revisionPlace(surveyId, r.responseId, r.id, "after")) }));
    },
    async originalAnswers(surveyId, responseIds) {
      if (responseIds && !responseIds.length) return new Map<string, Answers>();
      // Only the first revision of each response, and only its `before`: the later revisions' answers are not read.
      const earlier = aliasedTable(responseRevisions, "earlier_revision");
      const rows = await db
        .select({ id: responseRevisions.id, responseId: responseRevisions.responseId, before: responseRevisions.before })
        .from(responseRevisions)
        .where(and(eq(responseRevisions.surveyId, surveyId), responseIds ? inArray(responseRevisions.responseId, responseIds) : undefined, notExists(db.select({ id: earlier.id }).from(earlier).where(and(eq(earlier.responseId, responseRevisions.responseId), lt(earlier.at, responseRevisions.at))))))
        .orderBy(responseRevisions.at).all();
      const out = new Map<string, Answers>();
      const open = await opener(surveyId);
      for (const r of rows) if (!out.has(r.responseId)) out.set(r.responseId, open(r.before, revisionPlace(surveyId, r.responseId, r.id, "before")));
      return out;
    },
    async createReport(report) {
      await db.insert(reports).values(report).run();
    },
    async findReport(id) {
      return (await db.select().from(reports).where(eq(reports.id, id)).get()) ?? null;
    },
    async listReports(surveyId) {
      const rows = await db.select().from(reports).where(eq(reports.surveyId, surveyId)).orderBy(reports.createdAt).all();
      return rows.map(({ hash: _hash, ...report }) => report);
    },
    async revokeReport(surveyId, id, at) {
      return (await db.update(reports).set({ revokedAt: at }).where(and(eq(reports.id, id), eq(reports.surveyId, surveyId), isNull(reports.revokedAt))).run()).changes > 0;
    },
    async listComments(surveyId) {
      return db.select().from(comments).where(eq(comments.surveyId, surveyId)).orderBy(comments.createdAt, comments.id).all();
    },
    async getComment(surveyId, commentId) {
      return (await db.select().from(comments).where(and(eq(comments.surveyId, surveyId), eq(comments.id, commentId))).get()) ?? null;
    },
    async addComment(surveyId, input, author) {
      const row = {
        id: randomUUID(),
        surveyId,
        elementId: input.elementId ?? null,
        parentId: input.parentId ?? null,
        text: input.text,
        authorId: author?.id ?? null,
        authorName: author?.name ?? null,
        createdAt: now(),
        resolvedAt: null,
      };
      await db.insert(comments).values(row).run();
      return row;
    },
    async updateComment(surveyId, commentId, patch) {
      const found = await repo.getComment(surveyId, commentId);
      if (!found) throw new Error(`No comment "${commentId}"`);
      const set = {
        ...(patch.text !== undefined ? { text: patch.text } : {}),
        ...(patch.resolved !== undefined ? { resolvedAt: patch.resolved ? (found.resolvedAt ?? now()) : null } : {}),
      };
      if (Object.keys(set).length) await db.update(comments).set(set).where(and(eq(comments.surveyId, surveyId), eq(comments.id, commentId))).run();
      return { ...found, ...set };
    },
    async removeComment(surveyId, commentId) {
      const all = await db.select({ id: comments.id, parentId: comments.parentId }).from(comments).where(eq(comments.surveyId, surveyId)).all();
      await db.delete(comments).where(and(eq(comments.surveyId, surveyId), inArray(comments.id, commentThread(all, commentId)))).run();
    },
    listSurveysScoped: listSurveys,
    async auditTail() {
      const row = await db.select({ seq: auditLog.seq, hash: auditLog.hash }).from(auditLog).orderBy(desc(auditLog.seq)).limit(1).get();
      return { hash: row?.hash ?? null, seq: (row?.seq ?? 0) + 1 };
    },
    async appendAudit(entry) {
      await db.insert(auditLog).values(entry).run();
    },
    async appendNextAudit(next) {
      // One synchronous immediate transaction: it holds the write lock from the read of the tail to the insert, so
      // another connection to the file (another server) waits for it instead of chaining from the same tail.
      return db.transaction((tx) => {
        const row = tx.select({ seq: auditLog.seq, hash: auditLog.hash }).from(auditLog).orderBy(desc(auditLog.seq)).limit(1).get();
        const entry = next({ hash: row?.hash ?? null, seq: (row?.seq ?? 0) + 1 });
        tx.insert(auditLog).values(entry).run();
        return entry;
      }, { behavior: "immediate" });
    },
    async listAudit({ actor, action, surveyId, from, to, after, limit = 100 }) {
      return db
        .select()
        .from(auditLog)
        .where(
          and(
            actor ? eq(auditLog.actor, actor) : undefined,
            action ? eq(auditLog.action, action) : undefined,
            surveyId ? eq(auditLog.surveyId, surveyId) : undefined,
            from ? gte(auditLog.at, from) : undefined,
            to ? lte(auditLog.at, to) : undefined,
            after ? sql`${auditLog.seq} > ${after}` : undefined,
          ),
        )
        .orderBy(auditLog.seq)
        .limit(limit)
        .all();
    },
    async createToken(token) {
      await db.insert(apiTokens).values(token).run();
    },
    async findToken(id) {
      const row = await db.select().from(apiTokens).where(eq(apiTokens.id, id)).get();
      return row ? tokenOf(row) : null;
    },
    async listTokens(workspaceId) {
      const rows = await db
        .select()
        .from(apiTokens)
        .where(workspaceId ? eq(apiTokens.workspaceId, workspaceId) : undefined)
        .orderBy(desc(apiTokens.createdAt))
        .all();
      return rows.map((r) => {
        const { hash: _h, ...rest } = tokenOf(r);
        return rest;
      });
    },
    async revokeToken(id, at, workspaceId) {
      return (await db.update(apiTokens).set({ revokedAt: at }).where(and(eq(apiTokens.id, id), workspaceId ? eq(apiTokens.workspaceId, workspaceId) : undefined)).run()).changes > 0;
    },
    async touchToken(id, at) {
      await db.update(apiTokens).set({ lastUsedAt: at }).where(eq(apiTokens.id, id)).run();
    },
    async reencrypt() {
      if (!options.encryption) throw new Error("reencrypt needs the encryption option");
      // This run reads the first format even when the server no longer does (`readV1` off): it is what moves such values on.
      const mover = createEncryption({ ...options.encryption, readV1: true });
      let changedResponses = 0;
      let skippedResponses = 0;
      let otherFormat = 0;
      // A page at a time by primary key, so a large table is never in memory whole.
      for (let after = ""; ; ) {
        const page = await db.select({ id: responses.id, surveyId: responses.surveyId, answers: responses.answers, updatedAt: responses.updatedAt }).from(responses).where(gt(responses.id, after)).orderBy(responses.id).limit(REENCRYPT_PAGE).all();
        if (!page.length) break;
        after = page[page.length - 1]!.id;
        for (const row of page) {
          const { ids, facts } = await sealedQuestions(row.surveyId);
          const answers = rekeyAnswers(mover, row.answers, ids, facts, answersPlace(row.surveyId, row.id)) as Answers | null;
          otherFormat += otherFormatIn(mover, answers ?? row.answers);
          if (!answers) continue;
          // Only if the row is as it was read: one written meanwhile (a respondent's or an editor's change) keeps its
          // newer answers, which a server of this version sealed in the configured format already.
          const unchanged = row.updatedAt === null ? isNull(responses.updatedAt) : eq(responses.updatedAt, row.updatedAt);
          if ((await db.update(responses).set({ answers }).where(and(eq(responses.id, row.id), unchanged)).run()).changes > 0) changedResponses++;
          else skippedResponses++;
        }
      }
      // The revisions of edited answers hold sealed copies too (`before` and `after`). A revision is never written again.
      for (let after = ""; ; ) {
        const page = await db.select({ id: responseRevisions.id, surveyId: responseRevisions.surveyId, responseId: responseRevisions.responseId, before: responseRevisions.before, after: responseRevisions.after }).from(responseRevisions).where(gt(responseRevisions.id, after)).orderBy(responseRevisions.id).limit(REENCRYPT_PAGE).all();
        if (!page.length) break;
        after = page[page.length - 1]!.id;
        for (const row of page) {
          const { ids, facts } = await sealedQuestions(row.surveyId);
          const before = rekeyAnswers(mover, row.before, ids, facts, revisionPlace(row.surveyId, row.responseId, row.id, "before")) as Answers | null;
          const afterAnswers = rekeyAnswers(mover, row.after, ids, facts, revisionPlace(row.surveyId, row.responseId, row.id, "after")) as Answers | null;
          otherFormat += otherFormatIn(mover, before ?? row.before) + otherFormatIn(mover, afterAnswers ?? row.after);
          if (!before && !afterAnswers) continue;
          await db.update(responseRevisions).set({ before: before ?? row.before, after: afterAnswers ?? row.after }).where(eq(responseRevisions.id, row.id)).run();
        }
      }
      let changedFiles = 0;
      let skippedFiles = 0;
      for (const { id, surveyId, size } of await db.select({ id: files.id, surveyId: files.surveyId, size: files.size }).from(files).all()) {
        const row = await db.select({ data: files.data }).from(files).where(eq(files.id, id)).get();
        if (!row) { skippedFiles++; continue; } // deleted meanwhile
        const external = store !== null && row.data.length === 0;
        // The bytes are in a file store this run was not given: sealing "no bytes" would put an empty file in their place.
        if (!external && row.data.length === 0 && size > 0) { skippedFiles++; continue; }
        // A file deleted meanwhile (its object is gone) is skipped and counted, not a reason to abort the run.
        const data = external ? await store.get(objectKey(surveyId, id)).catch((e: unknown) => { if (isNotFound(e)) return null; throw e; }) : new Uint8Array(row.data);
        if (!data) { skippedFiles++; continue; }
        const sealed = resealBytes(mover, data, filePlace(surveyId, id));
        if (!sealed) continue;
        if (external) {
          await store.put(objectKey(surveyId, id), sealed, "application/octet-stream");
          // Deleted while it was being sealed: the object just written would stay in the bucket, with no row to find it by.
          if ((await db.select({ id: files.id }).from(files).where(eq(files.id, id)).get()) === undefined) {
            await dropObjects([{ surveyId, id }]);
            skippedFiles++;
            continue;
          }
        } else await db.update(files).set({ data: sealed }).where(eq(files.id, id)).run();
        changedFiles++;
      }
      // Webhook secrets, and contacts' addresses and names.
      let changedWebhooks = 0;
      for (const row of await db.select({ id: webhooks.id, secret: webhooks.secret }).from(webhooks).all()) {
        const secret = resealText(mover, row.secret, secretOf(row.id));
        if (secret === undefined) continue;
        await db.update(webhooks).set({ secret }).where(eq(webhooks.id, row.id)).run();
        changedWebhooks++;
      }
      let changedContacts = 0;
      for (let after = ""; ; ) {
        const page = await db.select({ id: contacts.id, email: contacts.email, phone: contacts.phone, name: contacts.name }).from(contacts).where(gt(contacts.id, after)).orderBy(contacts.id).limit(REENCRYPT_PAGE).all();
        if (!page.length) break;
        after = page[page.length - 1]!.id;
        for (const row of page) {
          const sealed = { email: resealText(mover, row.email, textPlace("contacts", row.id, "email")), phone: resealText(mover, row.phone, textPlace("contacts", row.id, "phone")), name: resealText(mover, row.name, textPlace("contacts", row.id, "name")) };
          if (sealed.email === undefined && sealed.phone === undefined && sealed.name === undefined) continue;
          await db.update(contacts).set(sealed).where(eq(contacts.id, row.id)).run();
          changedContacts++;
        }
      }
      // Local accounts' second factors (the TOTP secrets).
      let changedUsers = 0;
      for (const row of await db.select({ id: users.id, totp: users.totp }).from(users).where(isNotNull(users.totp)).all()) {
        const totp = restoredTwoFactor(mover, row.totp, row.id);
        if (totp === undefined) continue;
        // Only if it is still the text read: a sign-in may have used a code meanwhile, and wrote it sealed.
        if ((await db.update(users).set({ totp }).where(and(eq(users.id, row.id), eq(users.totp, row.totp!))).run()).changes > 0) changedUsers++;
      }
      return {
        responses: changedResponses,
        files: changedFiles,
        webhooks: changedWebhooks,
        contacts: changedContacts,
        users: changedUsers,
        ...(skippedFiles ? { skippedFiles } : {}),
        ...(skippedResponses ? { skippedResponses } : {}),
        ...(otherFormat ? { otherFormat } : {}),
      };
    },
    async surveyExists(id) {
      return (await db.select({ id: surveys.id }).from(surveys).where(eq(surveys.id, id)).get()) !== undefined;
    },
    async loadSurvey(id) {
      const row = await db.select().from(surveys).where(eq(surveys.id, id)).get();
      if (!row) return null;
      if (row.publishedVersion == null) return row.definition;
      return (await repo.loadVersion!(id, row.publishedVersion)) ?? row.definition;
    },
    async loadDraft(id) {
      const row = await db.select().from(surveys).where(eq(surveys.id, id)).get();
      return row?.definition ?? null;
    },
    async publishSurvey(id, note) {
      return db.transaction((tx) => {
        const row = tx.select().from(surveys).where(eq(surveys.id, id)).get();
        if (!row) return null;
        const last = tx.select({ v: sql<number>`max(${surveyVersions.version})` }).from(surveyVersions).where(eq(surveyVersions.surveyId, id)).get();
        const version = (last?.v ?? 0) + 1;
        const createdAt = now();
        tx.insert(surveyVersions).values({ surveyId: id, version, definition: row.definition, note: note ?? null, createdAt }).run();
        tx.update(surveys).set({ publishedVersion: version }).where(eq(surveys.id, id)).run();
        return { version, createdAt, ...(note ? { note } : {}) };
      });
    },
    async listVersions(id) {
      const rows = await db.select().from(surveyVersions).where(eq(surveyVersions.surveyId, id)).orderBy(desc(surveyVersions.version)).all();
      return rows.map((r) => ({ version: r.version, createdAt: r.createdAt, ...(r.note ? { note: r.note } : {}) }));
    },
    async loadVersion(id, version) {
      const row = await db.select().from(surveyVersions).where(and(eq(surveyVersions.surveyId, id), eq(surveyVersions.version, version))).get();
      return row?.definition ?? null;
    },
    async createSurvey(survey) {
      const ts = now();
      await db
        .insert(surveys)
        .values({ id: survey.id, title: titleOf(survey), schemaVersion: survey.schemaVersion, definition: survey, createdAt: ts, updatedAt: ts })
        .run();
      return survey;
    },
    async saveSurvey(survey) {
      const ts = now();
      // A survey that was never published keeps no history of its definition: when this save drops a personal path, the
      // responses that have no record of their own get it now, from the definition being replaced.
      const stored = await db.select({ published: surveys.publishedVersion, definition: surveys.definition }).from(surveys).where(eq(surveys.id, survey.id)).get();
      if (stored && stored.published == null) {
        const before = pathsOfDefinition(stored.definition);
        const after = new Set(piiPaths(survey));
        if (before.some((path) => !after.has(path))) await db.update(responses).set({ piiKeys: before }).where(and(eq(responses.surveyId, survey.id), isNull(responses.piiKeys))).run();
      }
      await db
        .insert(surveys)
        .values({ id: survey.id, title: titleOf(survey), schemaVersion: survey.schemaVersion, definition: survey, createdAt: ts, updatedAt: ts })
        .onConflictDoUpdate({
          target: surveys.id,
          set: { title: titleOf(survey), schemaVersion: survey.schemaVersion, definition: survey, updatedAt: ts },
        })
        .run();
      return survey;
    },
    async deleteSurvey(id) {
      const stored = store ? await db.select({ id: files.id, surveyId: files.surveyId }).from(files).where(and(eq(files.surveyId, id), inStore)).all() : [];
      await db.delete(reports).where(eq(reports.surveyId, id)).run();
      await db.delete(comments).where(eq(comments.surveyId, id)).run();
      await db.delete(responseReviews).where(eq(responseReviews.surveyId, id)).run();
      await db.delete(responseRevisions).where(eq(responseRevisions.surveyId, id)).run();
      await db.delete(quotaHits).where(eq(quotaHits.surveyId, id)).run();
      // No foreign keys: the people invited, with their addresses, would stay behind.
      await db.delete(surveyInvites).where(eq(surveyInvites.surveyId, id)).run();
      await db.delete(contacts).where(eq(contacts.surveyId, id)).run();
      await db.delete(contactLists).where(eq(contactLists.surveyId, id)).run();
      await db.delete(surveyShares).where(eq(surveyShares.surveyId, id)).run();
      await db.delete(surveys).where(eq(surveys.id, id)).run();
      await dropObjects(stored);
    },
    listSurveys: () => listSurveys(),
    async quotaCounts(surveyId) {
      const rows = await db.select({ id: quotaHits.quotaId, n: count() }).from(quotaHits).where(eq(quotaHits.surveyId, surveyId)).groupBy(quotaHits.quotaId).all();
      return Object.fromEntries(rows.map((r) => [r.id, r.n]));
    },
    async saveResponse(surveyId: string, input: ResponseInput, opts?: { respondent?: RespondentRecord; tokenHash?: string; quotas?: QuotaLimit[]; idempotencyKey?: string; maxResponses?: number }) {
      const ts = now();
      // The row's id first: its sealed answers are tied to it.
      const id = randomUUID();
      const stored = await sealing(surveyId, id, input.answers);
      const row = {
        id,
        surveyId,
        answers: stored.answers,
        piiKeys: stored.paths,
        meta: input.meta ?? null,
        status: "complete" as const,
        createdAt: ts,
        updatedAt: ts,
        resumeTokenHash: opts?.tokenHash ?? null,
        respondentId: opts?.respondent?.id ?? null,
        respondentKey: opts?.respondent?.key ?? null,
        surveyVersion: await publishedVersionOf(surveyId),
        idempotencyKey: opts?.idempotencyKey ?? null,
      };
      // The count and the insert are one synchronous transaction, so two responses can't both take the last place.
      if (opts?.quotas?.length || opts?.maxResponses !== undefined) {
        db.transaction((tx) => {
          checkRoom(tx, surveyId, opts.maxResponses);
          takeQuotas(tx, surveyId, row.id, opts.quotas ?? [], () => void tx.insert(responses).values(row).run());
        }, { behavior: "immediate" });
      } else await db.insert(responses).values(row).run();
      return toResponse({ ...row, answers: input.answers });
    },
    async findResponseByKey(surveyId, key) {
      const row = await db.select().from(responses).where(and(eq(responses.surveyId, surveyId), eq(responses.idempotencyKey, key))).get();
      return row ? (await reader(surveyId, [row]))(row) : null;
    },
    async savePartialResponse(surveyId, input, tokenHash, respondent, idempotencyKey) {
      const ts = now();
      // The row's id first: its sealed answers are tied to it.
      const id = randomUUID();
      const stored = await sealing(surveyId, id, input.answers);
      const row = {
        id,
        surveyId,
        answers: stored.answers,
        piiKeys: stored.paths,
        meta: input.meta ?? null,
        status: "partial" as const,
        createdAt: ts,
        updatedAt: ts,
        resumeTokenHash: tokenHash,
        respondentId: respondent?.id ?? null,
        respondentKey: respondent?.key ?? null,
        surveyVersion: await publishedVersionOf(surveyId),
        idempotencyKey: idempotencyKey ?? null,
      };
      await db.insert(responses).values(row).run();
      return toResponse({ ...row, answers: input.answers });
    },
    async loadResponse(surveyId, responseId) {
      const row = await db
        .select()
        .from(responses)
        .where(and(eq(responses.surveyId, surveyId), eq(responses.id, responseId)))
        .get();
      return row ? { response: (await reader(surveyId, [row]))(row), tokenHash: row.resumeTokenHash } : null;
    },
    async setResponseMeta(surveyId, responseId, meta) {
      await db.update(responses).set({ meta }).where(and(eq(responses.surveyId, surveyId), eq(responses.id, responseId))).run();
    },
    async changeResponseMeta(surveyId, responseId, change) {
      const where = and(eq(responses.surveyId, surveyId), eq(responses.id, responseId));
      // One synchronous immediate transaction: no other write of `meta` comes between the read and the write.
      db.transaction(
        (tx) => {
          const row = tx.select({ meta: responses.meta }).from(responses).where(where).get();
          if (row) tx.update(responses).set({ meta: change(row.meta ?? {}) }).where(where).run();
        },
        { behavior: "immediate" },
      );
    },
    async updateResponse(surveyId, responseId, input, opts) {
      const status = input.status ?? "complete";
      const where = and(eq(responses.surveyId, surveyId), eq(responses.id, responseId));
      const stored = await sealing(surveyId, responseId, input.answers);
      // The record only grows: what the row already held as personal stays, and so does what was sealed in it.
      const old = await db.select({ piiKeys: responses.piiKeys, answers: responses.answers }).from(responses).where(where).get();
      const known = old ? knownKeys(enc, old, old.piiKeys == null ? await legacyPaths(surveyId) : []) : [];
      const set = {
        answers: enc && old ? (keepSealed(enc, stored.answers, old.answers, answersPlace(surveyId, responseId)) as Answers) : stored.answers,
        piiKeys: mergeKeys(known, stored.paths),
        meta: input.meta ?? null,
        status,
        updatedAt: now(),
      };
      // With `quotas` (even none), the response's place in the quotas is worked out again from its new answers.
      if (opts?.quotas || opts?.onlyIfPartial || opts?.maxResponses !== undefined) {
        db.transaction((tx) => {
          if (opts.onlyIfPartial && tx.select({ status: responses.status }).from(responses).where(where).get()?.status !== "partial") {
            throw new ResponseCompleteError();
          }
          checkRoom(tx, surveyId, opts.maxResponses);
          const write = () => void tx.update(responses).set(set).where(where).run();
          if (!opts.quotas) return write();
          tx.delete(quotaHits).where(and(eq(quotaHits.surveyId, surveyId), eq(quotaHits.responseId, responseId))).run();
          takeQuotas(tx, surveyId, responseId, opts.quotas, write);
        }, { behavior: "immediate" });
      } else await db.update(responses).set(set).where(where).run();
      return (await this.loadResponse(surveyId, responseId))!.response;
    },
    async deleteResponse(surveyId, responseId) {
      const found = await this.loadResponse(surveyId, responseId);
      if (!found) return null;
      await db.delete(responses).where(and(eq(responses.surveyId, surveyId), eq(responses.id, responseId))).run();
      await dropOrphans(surveyId);
      return found.response;
    },
    async deleteResponsesBefore(surveyId, before) {
      const where = and(eq(responses.surveyId, surveyId), lt(responses.createdAt, before));
      const rows = await db.select().from(responses).where(where).all();
      if (rows.length) {
        await db.delete(responses).where(where).run();
        await dropOrphans(surveyId);
      }
      return rows.map(await reader(surveyId, rows));
    },
    async deleteTestResponses(surveyId) {
      const changes = (await db.delete(responses).where(byFilter(surveyId, { status: "all", test: "only" })).run()).changes;
      await dropOrphans(surveyId);
      return changes;
    },
    async deleteFiles(surveyId, fileIds) {
      if (!fileIds.length) return 0;
      const where = and(eq(files.surveyId, surveyId), inArray(files.id, fileIds));
      const stored = store ? await db.select({ id: files.id, surveyId: files.surveyId }).from(files).where(and(where, inStore)).all() : [];
      const deleted = (await db.delete(files).where(where).run()).changes;
      await dropObjects(stored);
      return deleted;
    },
    async deleteUnreferencedFiles(surveyId, fileIds) {
      let deleted = 0;
      // In chunks: a purge can name thousands of files, and an `IN` list has a limit.
      for (let i = 0; i < fileIds.length; i += 500) {
        const where = and(eq(files.surveyId, surveyId), inArray(files.id, fileIds.slice(i, i + 500)), unreferenced);
        const stored = store ? await db.select({ id: files.id, surveyId: files.surveyId }).from(files).where(and(where, inStore)).all() : [];
        deleted += (await db.delete(files).where(where).run()).changes;
        await dropObjects(stored);
      }
      return deleted;
    },
    async claimFiles(surveyId, responseId, fileIds) {
      for (let i = 0; i < fileIds.length; i += 500) {
        await db.update(files).set({ responseId }).where(and(eq(files.surveyId, surveyId), inArray(files.id, fileIds.slice(i, i + 500)), isNull(files.responseId))).run();
      }
    },
    async deleteOwnedFiles(surveyId, responseId) {
      const where = and(eq(files.surveyId, surveyId), eq(files.responseId, responseId));
      const stored = store ? await db.select({ id: files.id, surveyId: files.surveyId }).from(files).where(and(where, inStore)).all() : [];
      const deleted = (await db.delete(files).where(where).run()).changes;
      await dropObjects(stored);
      return deleted;
    },
    async hasRespondent(surveyId, key) {
      const row = await db
        .select({ id: responses.id })
        .from(responses)
        .where(and(eq(responses.surveyId, surveyId), eq(responses.respondentKey, key)))
        .get();
      return row !== undefined;
    },
    async countResponses(surveyId, filter) {
      const row = await db.select({ n: count() }).from(responses).where(byFilter(surveyId, filter, await legacyFor(surveyId, filter))).get();
      return row?.n ?? 0;
    },
    async listResponsesPage(surveyId, { limit, offset, after, ...filter }) {
      // Keyset paging: newest first, ties broken by id, so pages never skip or repeat a response.
      const page = after
        ? or(lt(responses.createdAt, after.createdAt), and(eq(responses.createdAt, after.createdAt), lt(responses.id, after.id)))
        : undefined;
      const rows = await db
        .select()
        .from(responses)
        .where(and(byFilter(surveyId, filter, await legacyFor(surveyId, filter)), page))
        .orderBy(desc(responses.createdAt), desc(responses.id))
        .limit(limit)
        .offset(after ? 0 : offset)
        .all();
      return rows.map(await reader(surveyId, rows));
    },
    async listResponses(surveyId) {
      const rows = await db.select().from(responses).where(eq(responses.surveyId, surveyId)).all();
      return rows.map(await reader(surveyId, rows));
    },
    async createWebhook(input) {
      const row = { ...input, id: randomUUID(), createdAt: now() };
      await db.insert(webhooks).values({ ...row, secret: sealText(enc, row.secret, secretOf(row.id)) }).run();
      return row;
    },
    async listWebhooks(surveyId) {
      const rows = await db.select().from(webhooks).where(eq(webhooks.surveyId, surveyId)).orderBy(webhooks.createdAt).all();
      return rows.map((w) => ({ ...w, secret: openText(enc, w.secret, secretOf(w.id)) }));
    },
    async deleteWebhook(surveyId, webhookId) {
      const r = await db.delete(webhooks).where(and(eq(webhooks.surveyId, surveyId), eq(webhooks.id, webhookId))).run();
      return r.changes > 0;
    },
    async createDelivery(input) {
      const ts = now();
      const row = {
        ...input,
        id: randomUUID(),
        status: "pending" as const,
        attempts: 0,
        lastStatusCode: null,
        lastError: null,
        nextAttemptAt: ts,
        createdAt: ts,
        updatedAt: ts,
      };
      await db.insert(webhookDeliveries).values(row).run();
      return row;
    },
    async updateDelivery(id, patch) {
      await db.update(webhookDeliveries).set({ ...patch, updatedAt: now() }).where(eq(webhookDeliveries.id, id)).run();
    },
    async listDeliveries(webhookId, limit) {
      return db
        .select()
        .from(webhookDeliveries)
        .where(eq(webhookDeliveries.webhookId, webhookId))
        .orderBy(desc(webhookDeliveries.createdAt))
        .limit(limit)
        .all();
    },
    async dueDeliveries(at, limit, leaseUntil) {
      const due = (tx: Pick<KvestoDb, "select">) =>
        tx
          .select({ d: webhookDeliveries, url: webhooks.url, secret: webhooks.secret })
          .from(webhookDeliveries)
          .innerJoin(webhooks, eq(webhooks.id, webhookDeliveries.webhookId))
          .where(and(eq(webhookDeliveries.status, "pending"), lte(webhookDeliveries.nextAttemptAt, at)))
          .orderBy(webhookDeliveries.nextAttemptAt)
          .limit(limit)
          .all();
      if (leaseUntil === undefined) return due(db).map((r) => ({ ...r.d, url: r.url, secret: openText(enc, r.secret, secretOf(r.d.webhookId)) }));
      // Read and claimed in one immediate transaction, which holds the write lock: two servers can't take the same one.
      return db.transaction(
        (tx) => {
          const rows = due(tx);
          if (rows.length) tx.update(webhookDeliveries).set({ nextAttemptAt: leaseUntil }).where(inArray(webhookDeliveries.id, rows.map((r) => r.d.id))).run();
          return rows.map((r) => ({ ...r.d, nextAttemptAt: leaseUntil, url: r.url, secret: openText(enc, r.secret, secretOf(r.d.webhookId)) }));
        },
        { behavior: "immediate" },
      );
    },
    async saveFile(input, data) {
      const file: StoredFile = { ...input, id: randomUUID(), createdAt: now() };
      const sealed = enc ? enc.sealBytes(data, filePlace(file.surveyId, file.id)) : data;
      // The bytes first: a file row without its bytes would be served as empty.
      if (store) await store.put(objectKey(file.surveyId, file.id), sealed, "application/octet-stream");
      await db.insert(files).values({ ...file, data: store ? new Uint8Array(0) : sealed }).run();
      return file;
    },
    async fileBytes(surveyId) {
      const row = await db.select({ n: sql<number>`coalesce(sum(${files.size}), 0)` }).from(files).where(eq(files.surveyId, surveyId)).get();
      return Number(row?.n ?? 0);
    },
    async fileSizes(surveyId, fileIds) {
      if (!fileIds.length) return {};
      const rows = await db
        .select({ id: files.id, size: files.size })
        .from(files)
        .where(and(eq(files.surveyId, surveyId), inArray(files.id, fileIds)))
        .all();
      return Object.fromEntries(rows.map((r) => [r.id, r.size]));
    },
    async deleteOrphanFiles(before) {
      // A response refers to a file through its URL, which ends in the file id.
      const where = and(lt(files.createdAt, before), unreferenced);
      const stored = store ? await db.select({ id: files.id, surveyId: files.surveyId }).from(files).where(and(where, inStore)).all() : [];
      const result = await db.delete(files).where(where).run();
      await dropObjects(stored);
      return result.changes;
    },
    async loadFile(surveyId, fileId) {
      const row = await db
        .select()
        .from(files)
        .where(and(eq(files.surveyId, surveyId), eq(files.id, fileId)))
        .get();
      if (!row) return null;
      const { data, responseId: _owner, ...file } = row;
      // With a store set, a row with no bytes has them there (an empty file stays empty if the store doesn't have it).
      const stored = store && data.length === 0 ? await store.get(objectKey(surveyId, fileId)) : null;
      if (store && data.length === 0 && !stored && file.size > 0) return null;
      const bytes = stored ?? new Uint8Array(data);
      return { file, data: enc && bytes.length ? enc.openBytes(bytes, filePlace(surveyId, fileId)) : bytes };
    },
  };
  return repo;
}
