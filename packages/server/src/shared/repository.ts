import { randomUUID } from "node:crypto";
import { aliasedTable, and, count, desc, eq, exists, gt, gte, inArray, isNotNull, isNull, lt, lte, notExists, or, sql } from "drizzle-orm";
import { answerFacts, piiPaths, type LibraryItem, type SurveySummary } from "@kvesto/core";
import { isFileLike, otherKey, textOf, walkElements, type Answers, type ResponseInput, type Survey, type SurveyResponse } from "@kvesto/schema";
import { answersPlace, createEncryption, filePlace, keepSealed, openAnswers, openText, otherFormatIn, REENCRYPT_PAGE, rekeyAnswers, resealBytes, resealText, revisionPlace, sealAnswers, sealText, textPlace, type SealContext } from "../encryption.js";
import { knownKeys, legacyPathsReader, mergeKeys, pathsOfDefinition } from "../pii-record.js";
import type { KvestoAction } from "../auth.js";
import {
  QuotaFullError,
  ResponseCompleteError,
  SurveyFullError,
  summaryOf,
  type DrizzleRepository,
  type DrizzleRepositoryOptions,
  type QuotaLimit,
  type RespondentRecord,
  type ResponseFilter,
  type ResponseRevision,
  type StoredFile,
  type SurveyScope,
  commentThread,
} from "../repository.js";
import type { StoredToken } from "../tokens.js";
import { isNotFound } from "../file-store.js";
import type { PgDb } from "../pg/db.js";
import type { Dialect, PgTables } from "./dialect.js";
import { sharedInvitationStore } from "./invitations.js";
import type { InvitationStore } from "../invitations.js";
import { sharedDurableStores } from "./stores.js";
import { sharedWorkspaceStore } from "./workspaces.js";
import { restoredTwoFactor } from "../workspaces.js";

/** The survey's title in its default locale, for listings. */
const titleOf = (survey: Survey) => textOf(survey.title, survey.defaultLocale, survey.defaultLocale);

function toResponse(row: PgTables["responses"]["$inferSelect"]): SurveyResponse {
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

/**
 * The repository the Postgres and MySQL databases share (M68): the same as `drizzleRepository`. `db` and `t` are the
 * database and the tables of `../pg/schema.js` (MySQL's are cast to them), and `d` is what differs in their SQL.
 */
export function sharedRepository(db: PgDb, t: PgTables, d: Dialect, options: DrizzleRepositoryOptions): DrizzleRepository {
  const { apiTokens, auditLog, comments, contactLists, contacts, files, libraryItems, quotaHits, reports, responseReviews, responseRevisions, responses, surveyInvites, surveyShares, surveys, surveyVersions, users, webhookDeliveries, webhooks } = t;

  /** `legacy`: the personal paths of the survey's stored versions, for `piiHidden` (see `ResponseFilter`). */
  const byFilter = (surveyId: string, { status = "complete", hidden = {}, answers = {}, from, to, test = "exclude", surveyVersion, reviewStatus, assignee, tag, flag, unflagged, piiHidden }: ResponseFilter = {}, legacy: ReadonlySet<string> = new Set()) =>
    and(
      eq(responses.surveyId, surveyId),
      ...(status === "all" ? [] : [eq(responses.status, status)]),
      // Names are checked by the API (letters, digits, - and _), and values are bound parameters.
      ...Object.entries(hidden).map(([name, value]) => d.hiddenIs(responses.meta, name, value)),
      // Numbers and booleans compare as their text, so `score:5` matches 5.
      ...Object.entries(answers).map(([q, value]) =>
        // `piiHidden`: not where the answer was personal; a row with no record (null) passes unless a stored version of the
        // survey had the answer as personal.
        piiHidden ? and(d.answerIs(responses.answers, q, value), d.lacksKey(responses.piiKeys, q), legacy.has(q) ? isNotNull(responses.piiKeys) : undefined) : d.answerIs(responses.answers, q, value),
      ),
      ...(test === "include" ? [] : [d.isTest(responses.meta, test === "only")]),
      ...(surveyVersion !== undefined ? [eq(responses.surveyVersion, surveyVersion)] : []),
      ...(reviewStatus
        ? [
            reviewStatus === "new"
              ? sql`NOT EXISTS (SELECT 1 FROM response_reviews rr WHERE rr.response_id = ${responses.id} AND rr.status <> 'new')`
              : sql`EXISTS (SELECT 1 FROM response_reviews rr WHERE rr.response_id = ${responses.id} AND rr.status = ${reviewStatus})`,
          ]
        : []),
      ...(assignee ? [sql`EXISTS (SELECT 1 FROM response_reviews rr WHERE rr.response_id = ${responses.id} AND rr.assignee = ${assignee})`] : []),
      ...(tag ? [d.hasTag(responses.id, tag)] : []),
      ...(flag ? [d.hasFlag(responses.meta, flag)] : []),
      ...(unflagged ? [d.unflagged(responses.meta)] : []),
      ...(from ? [gte(responses.createdAt, from)] : []),
      ...(to ? [lte(responses.createdAt, to)] : []),
    );

  const now = () => new Date().toISOString();
  const enc = options.encryption ? createEncryption(options.encryption) : null;
  /** Where a webhook's secret is sealed. */
  const secretOf = (webhookId: string) => textPlace("webhooks", webhookId, "secret");
  const store = options.fileStore ?? null;
  const objectKey = (surveyId: string, id: string) => `${surveyId}/${id}`;
  /** Files whose bytes are in the store: with one set, a row with no bytes. */
  const inStore = d.emptyBytes(files.data);
  /** A file no response of its survey refers to: a response refers to a file through its URL, which ends in the file id. */
  const unreferenced = sql`not exists (select 1 from ${responses} where ${responses.surveyId} = ${files.surveyId} and ${d.mentions(responses.answers, files.id)})`;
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
   * The answers as they are stored in a response (sealed where the survey says so, each value for its place in
   * `place`, the response's), and the survey's personal paths for the record.
   */
  const sealing = async (surveyId: string, place: SealContext<"answer">, answers: Answers): Promise<{ answers: Answers; paths: string[] }> => {
    const { ids, facts, paths } = await sealedQuestions(surveyId, true);
    return { answers: enc ? (sealAnswers(enc, answers, ids, facts, place) as Answers) : answers, paths };
  };
  /** Every path that was personal in a stored version of the survey (the draft before the first publish): stands in for the record of a row that has none. */
  const legacyPaths = legacyPathsReader({
    async head(surveyId) {
      const row = (
        await db
          .select({ v: surveys.publishedVersion, at: surveyVersions.createdAt })
          .from(surveys)
          .leftJoin(surveyVersions, and(eq(surveyVersions.surveyId, surveys.id), eq(surveyVersions.version, surveys.publishedVersion)))
          .where(eq(surveys.id, surveyId))
      )[0];
      return row ? { stamp: row.v == null ? null : `v${row.v}@${row.at ?? ""}` } : null;
    },
    async draft(surveyId) {
      return (await db.select({ d: surveys.definition }).from(surveys).where(eq(surveys.id, surveyId)))[0]?.d;
    },
    async versions(surveyId) {
      return (await db.select({ d: surveyVersions.definition }).from(surveyVersions).where(eq(surveyVersions.surveyId, surveyId))).map((r) => r.d);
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
    await db.delete(quotaHits).where(and(eq(quotaHits.surveyId, surveyId), sql`${quotaHits.responseId} NOT IN (SELECT id FROM responses WHERE survey_id = ${surveyId})`));
    for (const [table, column] of [[responseReviews, responseReviews.responseId], [responseRevisions, responseRevisions.responseId]] as const) {
      const survey = table === responseReviews ? responseReviews.surveyId : responseRevisions.surveyId;
      await db.delete(table).where(and(eq(survey, surveyId), sql`${column} NOT IN (SELECT id FROM responses WHERE survey_id = ${surveyId})`));
    }
  };

  /** Check each quota has room, then run `store` and count the response towards them. Throws `QuotaFullError` first. */
  const takeQuotas = async (tx: Pick<PgDb, "select" | "insert">, surveyId: string, responseId: string, quotas: QuotaLimit[], store: () => Promise<unknown>) => {
    for (const q of quotas) {
      const n = (await tx.select({ n: count() }).from(quotaHits).where(and(eq(quotaHits.surveyId, surveyId), eq(quotaHits.quotaId, q.id))))[0]?.n ?? 0;
      if (n >= q.limit) throw new QuotaFullError(q.id);
    }
    await store();
    for (const q of quotas) await tx.insert(quotaHits).values({ surveyId, quotaId: q.id, responseId });
  };

  /**
   * Take a lock on the survey's row for the rest of the transaction, so two responses that count towards a quota or the
   * survey's limit are checked and stored one after the other (the same guarantee SQLite's immediate transaction gives).
   */
  const lockSurvey = (tx: Pick<PgDb, "select">, surveyId: string) => tx.select({ id: surveys.id }).from(surveys).where(eq(surveys.id, surveyId)).for("update");

  /** Throw `SurveyFullError` when the survey has `max` completed responses. Call it in the storing transaction. */
  const checkRoom = async (tx: Pick<PgDb, "select">, surveyId: string, max: number | undefined) => {
    if (max === undefined) return;
    if (((await tx.select({ n: count() }).from(responses).where(byFilter(surveyId)))[0]?.n ?? 0) >= max) throw new SurveyFullError();
  };

  const publishedVersionOf = async (surveyId: string) =>
    ((await db.select({ v: surveys.publishedVersion }).from(surveys).where(eq(surveys.id, surveyId)))[0])?.v ?? null;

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
        ) ?? d.never()
      : undefined;
    const rows = await db
      .select({ id: surveys.id, title: surveys.title, updatedAt: surveys.updatedAt, responseCount: count(responses.id), publishedVersion: surveys.publishedVersion, publishedAt: surveyVersions.createdAt })
      .from(surveys)
      .leftJoin(responses, and(eq(responses.surveyId, surveys.id), eq(responses.status, "complete")))
      .leftJoin(surveyVersions, and(eq(surveyVersions.surveyId, surveys.id), eq(surveyVersions.version, surveys.publishedVersion)))
      .where(where)
      .groupBy(surveys.id, surveyVersions.createdAt)
      .orderBy(desc(surveys.updatedAt))
      ;
    return rows.map(summaryOf);
  };

  const repo: DrizzleRepository = {
    ...sharedWorkspaceStore(db, t, d, enc),
    ...sharedInvitationStore(db, t, d, enc),
    ...sharedDurableStores(db, t, d),
    async listLibraryItems(workspaceId) {
      const rows = await db
        .select()
        .from(libraryItems)
        .where(workspaceId ? eq(libraryItems.workspaceId, workspaceId) : isNull(libraryItems.workspaceId))
        .orderBy(libraryItems.createdAt)
        ;
      return rows.map((r) => ({ id: r.id, name: r.name, element: r.element as unknown as LibraryItem["element"], createdAt: r.createdAt, ...(r.createdBy ? { createdBy: r.createdBy } : {}) }));
    },
    async addLibraryItem({ name, element }, workspaceId, createdBy) {
      const row = { id: randomUUID(), workspaceId, name, element, createdBy, createdAt: now() };
      await db.insert(libraryItems).values(row);
      return { id: row.id, name, element: element as unknown as LibraryItem["element"], createdAt: row.createdAt, ...(createdBy ? { createdBy } : {}) };
    },
    async removeLibraryItem(id, workspaceId) {
      const where = and(eq(libraryItems.id, id), workspaceId ? eq(libraryItems.workspaceId, workspaceId) : isNull(libraryItems.workspaceId));
      return (await d.changed(db.delete(libraryItems).where(where), libraryItems.id)) > 0;
    },
    async getReview(surveyId, responseId) {
      const row = (await db.select().from(responseReviews).where(and(eq(responseReviews.surveyId, surveyId), eq(responseReviews.responseId, responseId))))[0];
      return row ? { responseId: row.responseId, status: row.status, assignee: row.assignee, tags: row.tags, notes: row.notes, decisions: row.decisions, updatedAt: row.updatedAt } : null;
    },
    async saveReview(surveyId, review) {
      const row = { ...review, surveyId };
      await d.upsert(db.insert(responseReviews).values(row), responseReviews.responseId, row);
    },
    async listReviews(surveyId) {
      const rows = await db.select().from(responseReviews).where(eq(responseReviews.surveyId, surveyId));
      return rows.map(({ surveyId: _s, ...review }) => review);
    },
    async changeReview(surveyId, responseId, change) {
      return d.transaction(db, async (tx) => {
        // The response's row stays locked until the transaction ends: the next change of its review waits here.
        await tx.select({ id: responses.id }).from(responses).where(and(eq(responses.surveyId, surveyId), eq(responses.id, responseId))).for("update");
        const row = (await tx.select().from(responseReviews).where(and(eq(responseReviews.surveyId, surveyId), eq(responseReviews.responseId, responseId))))[0];
        const next = change(row ? { responseId: row.responseId, status: row.status, assignee: row.assignee, tags: row.tags, notes: row.notes, decisions: row.decisions, updatedAt: row.updatedAt } : null);
        if (!next) return null;
        const saved = { ...next, surveyId };
        await d.upsert(tx.insert(responseReviews).values(saved), responseReviews.responseId, saved);
        return next;
      });
    },
    async editAnswers(surveyId, responseId, answers, by, reason) {
      // Read before the transaction, so it needs no second connection.
      const open = await opener(surveyId);
      const writing = await sealedQuestions(surveyId, true);
      const where = and(eq(responses.surveyId, surveyId), eq(responses.id, responseId));
      // A row with no record needs the survey's stored versions: read before the transaction too (no second connection).
      const recorded = (await db.select({ piiKeys: responses.piiKeys }).from(responses).where(where))[0]?.piiKeys;
      const legacy = recorded === null ? await legacyPaths(surveyId) : new Set<string>();
      return d.transaction(db, async (tx) => {
        // The row stays locked until the transaction ends: another correction waits, then reads this one's answers.
        const row = (await tx.select({ id: responses.id, surveyId: responses.surveyId, answers: responses.answers, piiKeys: responses.piiKeys }).from(responses).where(where).for("update"))[0];
        if (!row) return null;
        // By the row's own ids: MySQL finds `r1` for `r1 ` too (it ignores spaces at the end), and a value sealed for
        // that would not open again.
        const stored = answersPlace(row.surveyId, row.id);
        const before = open(row.answers, stored);
        // Sealed by the live survey, and what was sealed in the stored answers stays sealed, whatever the survey says now.
        // Each copy is sealed for its own place: the response's answers, and the two sides of the revision.
        const sealed = (a: Answers, place: SealContext<"answer">) => (enc ? (keepSealed(enc, sealAnswers(enc, a, writing.ids, writing.facts, place), row.answers, place) as Answers) : a);
        const revision: ResponseRevision = { id: randomUUID(), responseId, at: now(), by, reason, before, after: typeof answers === "function" ? answers(before) : answers };
        await tx.update(responses).set({ answers: sealed(revision.after, stored), piiKeys: mergeKeys(knownKeys(enc, row, legacy), writing.paths), updatedAt: revision.at }).where(where);
        await tx.insert(responseRevisions).values({ ...revision, surveyId, before: sealed(before, revisionPlace(surveyId, responseId, revision.id, "before")), after: sealed(revision.after, revisionPlace(surveyId, responseId, revision.id, "after")) });
        return revision;
      });
    },
    async responseContactEmails(surveyId, responseId) {
      const invites = await db.select({ id: surveyInvites.id }).from(surveyInvites).where(and(eq(surveyInvites.surveyId, surveyId), eq(surveyInvites.responseId, responseId)));
      // Through `findInvite`, which opens a sealed address.
      const found = await Promise.all(invites.map((i) => (this as unknown as InvitationStore).findInvite(surveyId, i.id)));
      return found.flatMap((f) => (f?.contact.email ? [f.contact.email] : []));
    },
    async listRevisions(surveyId, responseId) {
      const rows = await db.select().from(responseRevisions).where(and(eq(responseRevisions.surveyId, surveyId), eq(responseRevisions.responseId, responseId))).orderBy(responseRevisions.at);
      const open = await opener(surveyId);
      return rows.map(({ surveyId: at, ...r }) => ({ ...r, before: open(r.before, revisionPlace(at, r.responseId, r.id, "before")), after: open(r.after, revisionPlace(at, r.responseId, r.id, "after")) }));
    },
    async originalAnswers(surveyId, responseIds) {
      if (responseIds && !responseIds.length) return new Map<string, Answers>();
      // Only the first revision of each response, and only its `before`: the later revisions' answers are not read.
      const earlier = aliasedTable(responseRevisions, "earlier_revision");
      const rows = await db
        .select({ id: responseRevisions.id, surveyId: responseRevisions.surveyId, responseId: responseRevisions.responseId, before: responseRevisions.before })
        .from(responseRevisions)
        .where(and(eq(responseRevisions.surveyId, surveyId), responseIds ? inArray(responseRevisions.responseId, responseIds) : undefined, notExists(db.select({ id: earlier.id }).from(earlier).where(and(eq(earlier.responseId, responseRevisions.responseId), lt(earlier.at, responseRevisions.at))))))
        .orderBy(responseRevisions.at);
      const out = new Map<string, Answers>();
      const open = await opener(surveyId);
      for (const r of rows) if (!out.has(r.responseId)) out.set(r.responseId, open(r.before, revisionPlace(r.surveyId, r.responseId, r.id, "before")));
      return out;
    },
    async createReport(report) {
      await db.insert(reports).values(report);
    },
    async findReport(id) {
      return ((await db.select().from(reports).where(eq(reports.id, id)))[0]) ?? null;
    },
    async listReports(surveyId) {
      const rows = await db.select().from(reports).where(eq(reports.surveyId, surveyId)).orderBy(reports.createdAt);
      return rows.map(({ hash: _hash, ...report }) => report);
    },
    async revokeReport(surveyId, id, at) {
      return (await d.changed(db.update(reports).set({ revokedAt: at }).where(and(eq(reports.id, id), eq(reports.surveyId, surveyId), isNull(reports.revokedAt))), reports.id)) > 0;
    },
    async listComments(surveyId) {
      return db.select().from(comments).where(eq(comments.surveyId, surveyId)).orderBy(comments.createdAt, comments.id);
    },
    async getComment(surveyId, commentId) {
      return ((await db.select().from(comments).where(and(eq(comments.surveyId, surveyId), eq(comments.id, commentId))))[0]) ?? null;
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
      await db.insert(comments).values(row);
      return row;
    },
    async updateComment(surveyId, commentId, patch) {
      const found = await repo.getComment(surveyId, commentId);
      if (!found) throw new Error(`No comment "${commentId}"`);
      const set = {
        ...(patch.text !== undefined ? { text: patch.text } : {}),
        ...(patch.resolved !== undefined ? { resolvedAt: patch.resolved ? (found.resolvedAt ?? now()) : null } : {}),
      };
      if (Object.keys(set).length) await db.update(comments).set(set).where(and(eq(comments.surveyId, surveyId), eq(comments.id, commentId)));
      return { ...found, ...set };
    },
    async removeComment(surveyId, commentId) {
      const all = await db.select({ id: comments.id, parentId: comments.parentId }).from(comments).where(eq(comments.surveyId, surveyId));
      await db.delete(comments).where(and(eq(comments.surveyId, surveyId), inArray(comments.id, commentThread(all, commentId))));
    },
    listSurveysScoped: listSurveys,
    async auditTail() {
      const row = (await db.select({ seq: auditLog.seq, hash: auditLog.hash }).from(auditLog).orderBy(desc(auditLog.seq)).limit(1))[0];
      return { hash: row?.hash ?? null, seq: (row?.seq ?? 0) + 1 };
    },
    async appendAudit(entry) {
      await db.insert(auditLog).values(entry);
    },
    async appendNextAudit(next) {
      return d.transaction(db, async (tx) => {
        await d.auditLock(tx);
        const row = (await tx.select({ seq: auditLog.seq, hash: auditLog.hash }).from(auditLog).orderBy(desc(auditLog.seq)).limit(1))[0];
        const entry = next({ hash: row?.hash ?? null, seq: (row?.seq ?? 0) + 1 });
        await tx.insert(auditLog).values(entry);
        return entry;
      });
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
        ;
    },
    async createToken(token) {
      await db.insert(apiTokens).values(token);
    },
    async findToken(id) {
      const row = (await db.select().from(apiTokens).where(eq(apiTokens.id, id)))[0];
      return row ? tokenOf(row) : null;
    },
    async listTokens(workspaceId) {
      const rows = await db
        .select()
        .from(apiTokens)
        .where(workspaceId ? eq(apiTokens.workspaceId, workspaceId) : undefined)
        .orderBy(desc(apiTokens.createdAt))
        ;
      return rows.map((r) => {
        const { hash: _h, ...rest } = tokenOf(r);
        return rest;
      });
    },
    async revokeToken(id, at, workspaceId) {
      return (await d.changed(db.update(apiTokens).set({ revokedAt: at }).where(and(eq(apiTokens.id, id), workspaceId ? eq(apiTokens.workspaceId, workspaceId) : undefined)), apiTokens.id)) > 0;
    },
    async touchToken(id, at) {
      await db.update(apiTokens).set({ lastUsedAt: at }).where(eq(apiTokens.id, id));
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
        const page = await db.select({ id: responses.id, surveyId: responses.surveyId, answers: responses.answers, updatedAt: responses.updatedAt }).from(responses).where(gt(responses.id, after)).orderBy(responses.id).limit(REENCRYPT_PAGE);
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
          if ((await d.changed(db.update(responses).set({ answers }).where(and(eq(responses.id, row.id), unchanged)), responses.id)) > 0) changedResponses++;
          else skippedResponses++;
        }
      }
      // The revisions of edited answers hold sealed copies too (`before` and `after`). A revision is never written again.
      for (let after = ""; ; ) {
        const page = await db.select({ id: responseRevisions.id, surveyId: responseRevisions.surveyId, responseId: responseRevisions.responseId, before: responseRevisions.before, after: responseRevisions.after }).from(responseRevisions).where(gt(responseRevisions.id, after)).orderBy(responseRevisions.id).limit(REENCRYPT_PAGE);
        if (!page.length) break;
        after = page[page.length - 1]!.id;
        for (const row of page) {
          const { ids, facts } = await sealedQuestions(row.surveyId);
          const before = rekeyAnswers(mover, row.before, ids, facts, revisionPlace(row.surveyId, row.responseId, row.id, "before")) as Answers | null;
          const afterAnswers = rekeyAnswers(mover, row.after, ids, facts, revisionPlace(row.surveyId, row.responseId, row.id, "after")) as Answers | null;
          otherFormat += otherFormatIn(mover, before ?? row.before) + otherFormatIn(mover, afterAnswers ?? row.after);
          if (!before && !afterAnswers) continue;
          await db.update(responseRevisions).set({ before: before ?? row.before, after: afterAnswers ?? row.after }).where(eq(responseRevisions.id, row.id));
        }
      }
      let changedFiles = 0;
      let skippedFiles = 0;
      for (const { id, surveyId, size } of await db.select({ id: files.id, surveyId: files.surveyId, size: files.size }).from(files)) {
        const row = (await db.select({ data: files.data }).from(files).where(eq(files.id, id)))[0];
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
          if ((await db.select({ id: files.id }).from(files).where(eq(files.id, id))).length === 0) {
            await dropObjects([{ surveyId, id }]);
            skippedFiles++;
            continue;
          }
        } else await db.update(files).set({ data: sealed }).where(eq(files.id, id));
        changedFiles++;
      }
      // Webhook secrets, and contacts' addresses and names.
      let changedWebhooks = 0;
      for (const row of await db.select({ id: webhooks.id, secret: webhooks.secret }).from(webhooks)) {
        const secret = resealText(mover, row.secret, secretOf(row.id));
        if (secret === undefined) continue;
        await db.update(webhooks).set({ secret }).where(eq(webhooks.id, row.id));
        changedWebhooks++;
      }
      let changedContacts = 0;
      for (let after = ""; ; ) {
        const page = await db.select({ id: contacts.id, email: contacts.email, phone: contacts.phone, name: contacts.name }).from(contacts).where(gt(contacts.id, after)).orderBy(contacts.id).limit(REENCRYPT_PAGE);
        if (!page.length) break;
        after = page[page.length - 1]!.id;
        for (const row of page) {
          const sealed = { email: resealText(mover, row.email, textPlace("contacts", row.id, "email")), phone: resealText(mover, row.phone, textPlace("contacts", row.id, "phone")), name: resealText(mover, row.name, textPlace("contacts", row.id, "name")) };
          if (sealed.email === undefined && sealed.phone === undefined && sealed.name === undefined) continue;
          await db.update(contacts).set(sealed).where(eq(contacts.id, row.id));
          changedContacts++;
        }
      }
      // Local accounts' second factors (the TOTP secrets).
      let changedUsers = 0;
      for (const row of await db.select({ id: users.id, totp: users.totp }).from(users).where(isNotNull(users.totp))) {
        const totp = restoredTwoFactor(mover, row.totp, row.id);
        if (totp === undefined) continue;
        // Only if it is still the text read: a sign-in may have used a code meanwhile, and wrote it sealed.
        if ((await d.changed(db.update(users).set({ totp }).where(and(eq(users.id, row.id), eq(users.totp, row.totp!))), users.id)) > 0) changedUsers++;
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
      return ((await db.select({ id: surveys.id }).from(surveys).where(eq(surveys.id, id)))[0]) !== undefined;
    },
    async loadSurvey(id) {
      const row = (await db.select().from(surveys).where(eq(surveys.id, id)))[0];
      if (!row) return null;
      if (row.publishedVersion == null) return row.definition;
      return (await repo.loadVersion!(id, row.publishedVersion)) ?? row.definition;
    },
    async loadDraft(id) {
      const row = (await db.select().from(surveys).where(eq(surveys.id, id)))[0];
      return row?.definition ?? null;
    },
    async publishSurvey(id, note) {
      return d.transaction(db, async (tx) => {
        const row = (await tx.select().from(surveys).where(eq(surveys.id, id)).for("update"))[0];
        if (!row) return null;
        const last = (await tx.select({ v: sql<number>`max(${surveyVersions.version})` }).from(surveyVersions).where(eq(surveyVersions.surveyId, id)))[0];
        const version = (last?.v ?? 0) + 1;
        const createdAt = now();
        await tx.insert(surveyVersions).values({ surveyId: id, version, definition: row.definition, note: note ?? null, createdAt });
        await tx.update(surveys).set({ publishedVersion: version }).where(eq(surveys.id, id));
        return { version, createdAt, ...(note ? { note } : {}) };
      });
    },
    async listVersions(id) {
      const rows = await db.select().from(surveyVersions).where(eq(surveyVersions.surveyId, id)).orderBy(desc(surveyVersions.version));
      return rows.map((r) => ({ version: r.version, createdAt: r.createdAt, ...(r.note ? { note: r.note } : {}) }));
    },
    async loadVersion(id, version) {
      const row = (await db.select().from(surveyVersions).where(and(eq(surveyVersions.surveyId, id), eq(surveyVersions.version, version))))[0];
      return row?.definition ?? null;
    },
    async createSurvey(survey) {
      const ts = now();
      await db
        .insert(surveys)
        .values({ id: survey.id, title: titleOf(survey), schemaVersion: survey.schemaVersion, definition: survey, createdAt: ts, updatedAt: ts })
        ;
      return survey;
    },
    async saveSurvey(survey) {
      const ts = now();
      // A survey that was never published keeps no history of its definition: when this save drops a personal path, the
      // responses that have no record of their own get it now, from the definition being replaced.
      const stored = (await db.select({ published: surveys.publishedVersion, definition: surveys.definition }).from(surveys).where(eq(surveys.id, survey.id)))[0];
      if (stored && stored.published == null) {
        const before = pathsOfDefinition(stored.definition);
        const after = new Set(piiPaths(survey));
        if (before.some((path) => !after.has(path))) await db.update(responses).set({ piiKeys: before }).where(and(eq(responses.surveyId, survey.id), isNull(responses.piiKeys)));
      }
      await d.upsert(
        db.insert(surveys).values({ id: survey.id, title: titleOf(survey), schemaVersion: survey.schemaVersion, definition: survey, createdAt: ts, updatedAt: ts }),
        surveys.id,
        { title: titleOf(survey), schemaVersion: survey.schemaVersion, definition: survey, updatedAt: ts },
      );
      return survey;
    },
    async deleteSurvey(id) {
      const stored = store ? await db.select({ id: files.id, surveyId: files.surveyId }).from(files).where(and(eq(files.surveyId, id), inStore)) : [];
      await db.delete(reports).where(eq(reports.surveyId, id));
      await db.delete(comments).where(eq(comments.surveyId, id));
      await db.delete(responseReviews).where(eq(responseReviews.surveyId, id));
      await db.delete(responseRevisions).where(eq(responseRevisions.surveyId, id));
      await db.delete(quotaHits).where(eq(quotaHits.surveyId, id));
      // No foreign keys: the people invited, with their addresses, would stay behind.
      await db.delete(surveyInvites).where(eq(surveyInvites.surveyId, id));
      await db.delete(contacts).where(eq(contacts.surveyId, id));
      await db.delete(contactLists).where(eq(contactLists.surveyId, id));
      await db.delete(surveyShares).where(eq(surveyShares.surveyId, id));
      await db.delete(surveys).where(eq(surveys.id, id));
      await dropObjects(stored);
    },
    listSurveys: () => listSurveys(),
    async quotaCounts(surveyId) {
      const rows = await db.select({ id: quotaHits.quotaId, n: count() }).from(quotaHits).where(eq(quotaHits.surveyId, surveyId)).groupBy(quotaHits.quotaId);
      return Object.fromEntries(rows.map((r) => [r.id, r.n]));
    },
    async saveResponse(surveyId: string, input: ResponseInput, opts?: { respondent?: RespondentRecord; tokenHash?: string; quotas?: QuotaLimit[]; idempotencyKey?: string; maxResponses?: number }) {
      const ts = now();
      // The row's id first: its sealed answers are tied to it.
      const id = randomUUID();
      const stored = await sealing(surveyId, answersPlace(surveyId, id), input.answers);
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
      // The count and the insert are one transaction on the survey's locked row, so two responses can't both take the last place.
      if (opts?.quotas?.length || opts?.maxResponses !== undefined) {
        await d.transaction(db, async (tx) => {
          await lockSurvey(tx, surveyId);
          await checkRoom(tx, surveyId, opts.maxResponses);
          await takeQuotas(tx, surveyId, row.id, opts.quotas ?? [], () => tx.insert(responses).values(row));
        });
      } else await db.insert(responses).values(row);
      return toResponse({ ...row, answers: input.answers });
    },
    async findResponseByKey(surveyId, key) {
      const row = (await db.select().from(responses).where(and(eq(responses.surveyId, surveyId), eq(responses.idempotencyKey, key))))[0];
      return row ? (await reader(surveyId, [row]))(row) : null;
    },
    async savePartialResponse(surveyId, input, tokenHash, respondent, idempotencyKey) {
      const ts = now();
      // The row's id first: its sealed answers are tied to it.
      const id = randomUUID();
      const stored = await sealing(surveyId, answersPlace(surveyId, id), input.answers);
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
      await db.insert(responses).values(row);
      return toResponse({ ...row, answers: input.answers });
    },
    async loadResponse(surveyId, responseId) {
      const row = (await db
        .select()
        .from(responses)
        .where(and(eq(responses.surveyId, surveyId), eq(responses.id, responseId)))
        )[0];
      return row ? { response: (await reader(surveyId, [row]))(row), tokenHash: row.resumeTokenHash } : null;
    },
    async setResponseMeta(surveyId, responseId, meta) {
      await db.update(responses).set({ meta }).where(and(eq(responses.surveyId, surveyId), eq(responses.id, responseId)));
    },
    async changeResponseMeta(surveyId, responseId, change) {
      const where = and(eq(responses.surveyId, surveyId), eq(responses.id, responseId));
      await d.transaction(db, async (tx) => {
        // The row stays locked until the transaction ends, so no other write of `meta` comes between.
        const row = (await tx.select({ meta: responses.meta }).from(responses).where(where).for("update"))[0];
        if (row) await tx.update(responses).set({ meta: change(row.meta ?? {}) }).where(where);
      });
    },
    async updateResponse(surveyId, responseId, input, opts) {
      const status = input.status ?? "complete";
      const where = and(eq(responses.surveyId, surveyId), eq(responses.id, responseId));
      // The record only grows: what the row already held as personal stays, and so does what was sealed in it.
      const old = (await db.select({ id: responses.id, surveyId: responses.surveyId, piiKeys: responses.piiKeys, answers: responses.answers }).from(responses).where(where))[0];
      // Sealed for the row's own ids, as in `editAnswers`.
      const place = answersPlace(old?.surveyId ?? surveyId, old?.id ?? responseId);
      const stored = await sealing(surveyId, place, input.answers);
      const known = old ? knownKeys(enc, old, old.piiKeys == null ? await legacyPaths(surveyId) : []) : [];
      const set = {
        answers: enc && old ? (keepSealed(enc, stored.answers, old.answers, place) as Answers) : stored.answers,
        piiKeys: mergeKeys(known, stored.paths),
        meta: input.meta ?? null,
        status,
        updatedAt: now(),
      };
      // With `quotas` (even none), the response's place in the quotas is worked out again from its new answers.
      if (opts?.quotas || opts?.onlyIfPartial || opts?.maxResponses !== undefined) {
        await d.transaction(db, async (tx) => {
          await lockSurvey(tx, surveyId);
          if (opts.onlyIfPartial && (await tx.select({ status: responses.status }).from(responses).where(where))[0]?.status !== "partial") {
            throw new ResponseCompleteError();
          }
          await checkRoom(tx, surveyId, opts.maxResponses);
          const write = () => tx.update(responses).set(set).where(where);
          if (!opts.quotas) return void (await write());
          await tx.delete(quotaHits).where(and(eq(quotaHits.surveyId, surveyId), eq(quotaHits.responseId, responseId)));
          await takeQuotas(tx, surveyId, responseId, opts.quotas, write);
        });
      } else await db.update(responses).set(set).where(where);
      return (await this.loadResponse(surveyId, responseId))!.response;
    },
    async deleteResponse(surveyId, responseId) {
      const found = await this.loadResponse(surveyId, responseId);
      if (!found) return null;
      await db.delete(responses).where(and(eq(responses.surveyId, surveyId), eq(responses.id, responseId)));
      await dropOrphans(surveyId);
      return found.response;
    },
    async deleteResponsesBefore(surveyId, before) {
      const where = and(eq(responses.surveyId, surveyId), lt(responses.createdAt, before));
      const rows = await db.select().from(responses).where(where);
      if (rows.length) {
        await db.delete(responses).where(where);
        await dropOrphans(surveyId);
      }
      return rows.map(await reader(surveyId, rows));
    },
    async deleteTestResponses(surveyId) {
      const changes = await d.changed(db.delete(responses).where(byFilter(surveyId, { status: "all", test: "only" })), responses.id);
      await dropOrphans(surveyId);
      return changes;
    },
    async deleteFiles(surveyId, fileIds) {
      if (!fileIds.length) return 0;
      const where = and(eq(files.surveyId, surveyId), inArray(files.id, fileIds));
      const stored = store ? await db.select({ id: files.id, surveyId: files.surveyId }).from(files).where(and(where, inStore)) : [];
      const deleted = await d.changed(db.delete(files).where(where), files.id);
      await dropObjects(stored);
      return deleted;
    },
    async deleteUnreferencedFiles(surveyId, fileIds) {
      let deleted = 0;
      // In chunks: a purge can name thousands of files, and an `IN` list has a limit.
      for (let i = 0; i < fileIds.length; i += 500) {
        const where = and(eq(files.surveyId, surveyId), inArray(files.id, fileIds.slice(i, i + 500)), unreferenced);
        const stored = store ? await db.select({ id: files.id, surveyId: files.surveyId }).from(files).where(and(where, inStore)) : [];
        deleted += await d.changed(db.delete(files).where(where), files.id);
        await dropObjects(stored);
      }
      return deleted;
    },
    async claimFiles(surveyId, responseId, fileIds) {
      for (let i = 0; i < fileIds.length; i += 500) {
        await db.update(files).set({ responseId }).where(and(eq(files.surveyId, surveyId), inArray(files.id, fileIds.slice(i, i + 500)), isNull(files.responseId)));
      }
    },
    async deleteOwnedFiles(surveyId, responseId) {
      const where = and(eq(files.surveyId, surveyId), eq(files.responseId, responseId));
      const stored = store ? await db.select({ id: files.id, surveyId: files.surveyId }).from(files).where(and(where, inStore)) : [];
      const deleted = await d.changed(db.delete(files).where(where), files.id);
      await dropObjects(stored);
      return deleted;
    },
    async hasRespondent(surveyId, key) {
      const row = (await db
        .select({ id: responses.id })
        .from(responses)
        .where(and(eq(responses.surveyId, surveyId), eq(responses.respondentKey, key)))
        )[0];
      return row !== undefined;
    },
    async countResponses(surveyId, filter) {
      const row = (await db.select({ n: count() }).from(responses).where(byFilter(surveyId, filter, await legacyFor(surveyId, filter))))[0];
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
        ;
      return rows.map(await reader(surveyId, rows));
    },
    async listResponses(surveyId) {
      const rows = await db.select().from(responses).where(eq(responses.surveyId, surveyId));
      return rows.map(await reader(surveyId, rows));
    },
    async createWebhook(input) {
      const row = { ...input, id: randomUUID(), createdAt: now() };
      await db.insert(webhooks).values({ ...row, secret: sealText(enc, row.secret, secretOf(row.id)) });
      return row;
    },
    async listWebhooks(surveyId) {
      const rows = await db.select().from(webhooks).where(eq(webhooks.surveyId, surveyId)).orderBy(webhooks.createdAt);
      return rows.map((w) => ({ ...w, secret: openText(enc, w.secret, secretOf(w.id)) }));
    },
    async deleteWebhook(surveyId, webhookId) {
      return (await d.changed(db.delete(webhooks).where(and(eq(webhooks.surveyId, surveyId), eq(webhooks.id, webhookId))), webhooks.id)) > 0;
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
      await db.insert(webhookDeliveries).values(row);
      return row;
    },
    async updateDelivery(id, patch) {
      await db.update(webhookDeliveries).set({ ...patch, updatedAt: now() }).where(eq(webhookDeliveries.id, id));
    },
    async listDeliveries(webhookId, limit) {
      return db
        .select()
        .from(webhookDeliveries)
        .where(eq(webhookDeliveries.webhookId, webhookId))
        .orderBy(desc(webhookDeliveries.createdAt))
        .limit(limit)
        ;
    },
    async dueDeliveries(at, limit, leaseUntil) {
      const due = and(eq(webhookDeliveries.status, "pending"), lte(webhookDeliveries.nextAttemptAt, at));
      const withHook = (tx: Pick<typeof db, "select">, where: typeof due) =>
        tx
          .select({ d: webhookDeliveries, url: webhooks.url, secret: webhooks.secret })
          .from(webhookDeliveries)
          .innerJoin(webhooks, eq(webhooks.id, webhookDeliveries.webhookId))
          .where(where)
          .orderBy(webhookDeliveries.nextAttemptAt, webhookDeliveries.createdAt);
      if (leaseUntil === undefined) return (await withHook(db, due).limit(limit)).map((r) => ({ ...r.d, url: r.url, secret: openText(enc, r.secret, secretOf(r.d.webhookId)) }));
      // Claimed in one transaction: rows another server has locked are skipped (only the deliveries are locked, not
      // their webhooks), and the ones taken move to the lease before the locks go.
      return d.transaction(db, async (tx) => {
        const hooked = exists(tx.select({ id: webhooks.id }).from(webhooks).where(eq(webhooks.id, webhookDeliveries.webhookId)));
        const ids = (
          await tx.select({ id: webhookDeliveries.id }).from(webhookDeliveries).where(and(due, hooked)).orderBy(webhookDeliveries.nextAttemptAt).limit(limit).for("update", { skipLocked: true })
        ).map((r) => r.id);
        if (!ids.length) return [];
        await tx.update(webhookDeliveries).set({ nextAttemptAt: leaseUntil }).where(inArray(webhookDeliveries.id, ids));
        return (await withHook(tx, inArray(webhookDeliveries.id, ids))).map((r) => ({ ...r.d, url: r.url, secret: openText(enc, r.secret, secretOf(r.d.webhookId)) }));
      });
    },
    async saveFile(input, data) {
      const file: StoredFile = { ...input, id: randomUUID(), createdAt: now() };
      const sealed = enc ? enc.sealBytes(data, filePlace(file.surveyId, file.id)) : data;
      // The bytes first: a file row without its bytes would be served as empty.
      if (store) await store.put(objectKey(file.surveyId, file.id), sealed, "application/octet-stream");
      await db.insert(files).values({ ...file, data: store ? new Uint8Array(0) : sealed });
      return file;
    },
    async fileBytes(surveyId) {
      const row = (await db.select({ n: sql<number>`coalesce(sum(${files.size}), 0)` }).from(files).where(eq(files.surveyId, surveyId)))[0];
      return Number(row?.n ?? 0);
    },
    async fileSizes(surveyId, fileIds) {
      if (!fileIds.length) return {};
      const rows = await db
        .select({ id: files.id, size: files.size })
        .from(files)
        .where(and(eq(files.surveyId, surveyId), inArray(files.id, fileIds)))
        ;
      return Object.fromEntries(rows.map((r) => [r.id, r.size]));
    },
    async deleteOrphanFiles(before) {
      // A response refers to a file through its URL, which ends in the file id.
      const where = and(lt(files.createdAt, before), unreferenced);
      const stored = store ? await db.select({ id: files.id, surveyId: files.surveyId }).from(files).where(and(where, inStore)) : [];
      const result = await d.changed(db.delete(files).where(where), files.id);
      await dropObjects(stored);
      return result;
    },
    async loadFile(surveyId, fileId) {
      const row = (await db
        .select()
        .from(files)
        .where(and(eq(files.surveyId, surveyId), eq(files.id, fileId)))
        )[0];
      if (!row) return null;
      const { data, responseId: _owner, ...file } = row;
      // With a store set, a row with no bytes has them there (an empty file stays empty if the store doesn't have it).
      const stored = store && data.length === 0 ? await store.get(objectKey(file.surveyId, file.id)) : null;
      if (store && data.length === 0 && !stored && file.size > 0) return null;
      const bytes = stored ?? new Uint8Array(data);
      return { file, data: enc && bytes.length ? enc.openBytes(bytes, filePlace(file.surveyId, file.id)) : bytes };
    },
  };
  return repo;
}
