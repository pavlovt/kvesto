/** The Postgres schema: the same tables and columns as `../db/schema.ts` (SQLite), with JSON as `jsonb` and files as `bytea`. */
import { sql } from "drizzle-orm";
import { bigint, boolean, customType, index, integer, jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import type { Answers, Survey } from "@kvesto/schema";

/** `bytea`, read as a `Uint8Array` (node-postgres gives a Buffer, PGlite a Uint8Array). */
const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType: () => "bytea",
  toDriver: (value) => value,
  fromDriver: (value) => new Uint8Array(value),
});

export const surveys = pgTable("surveys", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  schemaVersion: integer("schema_version").notNull(),
  /** The full survey JSON document. */
  definition: jsonb("definition").$type<Survey>().notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  /** The version respondents see (see `survey_versions`). Null: the survey has never been published, so `definition` is live. */
  publishedVersion: integer("published_version"),
  /** The workspace the survey belongs to (M85). Null: no workspace, so the global role decides. */
  workspaceId: text("workspace_id"),
  /** The user who created it. */
  createdBy: text("created_by"),
}, (t) => [index("surveys_workspace_idx").on(t.workspaceId)]);

/** Every publish of a survey, as it was. Never changed after it is written. */
export const surveyVersions = pgTable(
  "survey_versions",
  {
    surveyId: text("survey_id")
      .notNull()
      .references(() => surveys.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    definition: jsonb("definition").$type<Survey>().notNull(),
    note: text("note"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [uniqueIndex("survey_versions_idx").on(t.surveyId, t.version)],
);

export const responses = pgTable(
  "responses",
  {
    id: text("id").primaryKey(),
    surveyId: text("survey_id")
      .notNull()
      .references(() => surveys.id, { onDelete: "cascade" }),
    answers: jsonb("answers").$type<Answers>().notNull(),
    meta: jsonb("meta").$type<Record<string, unknown>>(),
    /** "partial" while the respondent is still going, "complete" once submitted. */
    status: text("status", { enum: ["partial", "complete"] }).notNull().default("complete"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at"),
    /** SHA-256 of the secret part of a partial response's resume token. Never the token itself. */
    resumeTokenHash: text("resume_token_hash"),
    /** Who answered, from `identifyRespondent`. Null for anonymous surveys. */
    respondentId: text("respondent_id"),
    /** A salted hash of the respondent or browser, for `oneResponsePer`. Unique per survey. */
    respondentKey: text("respondent_key"),
    /** The published version of the survey this response answered. Null before the survey was published. */
    surveyVersion: integer("survey_version"),
    /** A key the client chose for one submission, so a retry (an offline queue sending twice) stores nothing new. */
    idempotencyKey: text("idempotency_key"),
    /**
     * The answers that were personal (`pii`) when the response was stored or last written, as paths (`kids/kidName`).
     * Null: stored before the record existed.
     */
    piiKeys: jsonb("pii_keys").$type<string[]>(),
  },
  (t) => [
    index("responses_survey_id_idx").on(t.surveyId, t.createdAt),
    uniqueIndex("responses_idempotency_idx").on(t.surveyId, t.idempotencyKey),
    uniqueIndex("responses_respondent_key_idx").on(t.surveyId, t.respondentKey),
  ],
);

/** Files uploaded to file questions. Deleted with their survey. */
export const files = pgTable(
  "files",
  {
    id: text("id").primaryKey(),
    surveyId: text("survey_id")
      .notNull()
      .references(() => surveys.id, { onDelete: "cascade" }),
    questionId: text("question_id").notNull(),
    name: text("name").notNull(),
    type: text("type").notNull(),
    size: integer("size").notNull(),
    data: bytea("data").notNull(),
    createdAt: text("created_at").notNull(),
    /**
     * The response that first named the file, so forgetting it deletes the file whoever else names it. Null until a
     * response does; "" for files from before this was recorded, which are never claimed.
     */
    responseId: text("response_id"),
  },
  (t) => [index("files_survey_id_idx").on(t.surveyId)],
);

/** One entry per admin request, append-only and hash-chained. */
export const auditLog = pgTable(
  "audit_log",
  {
    seq: integer("seq").primaryKey(),
    at: text("at").notNull(),
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    method: text("method").notNull(),
    path: text("path").notNull(),
    surveyId: text("survey_id"),
    status: integer("status").notNull(),
    ip: text("ip").notNull(),
    requestId: text("request_id").notNull(),
    hash: text("hash").notNull(),
  },
  (t) => [index("audit_log_at_idx").on(t.at)],
);

/** Scoped API tokens. Only a hash of each token's secret is kept. */
export const apiTokens = pgTable("api_tokens", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  /** SHA-256 of the token's secret part. */
  hash: text("hash").notNull(),
  actions: jsonb("actions").$type<string[]>().notNull(),
  /** Only these surveys, or all when null. */
  surveyIds: jsonb("survey_ids").$type<string[] | null>(),
  expiresAt: text("expires_at"),
  createdAt: text("created_at").notNull(),
  lastUsedAt: text("last_used_at"),
  revokedAt: text("revoked_at"),
  /** The user who created the token (M85), and the workspace it works in. Neither: a token from an admin key. */
  userId: text("user_id"),
  workspaceId: text("workspace_id"),
}, (t) => [index("api_tokens_workspace_idx").on(t.workspaceId), index("api_tokens_user_idx").on(t.userId)]);

/** Where to send events about a survey's responses. */
export const webhooks = pgTable(
  "webhooks",
  {
    id: text("id").primaryKey(),
    surveyId: text("survey_id")
      .notNull()
      .references(() => surveys.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    /** The events to send, e.g. ["response.completed"]. */
    events: jsonb("events").$type<string[]>().notNull(),
    /** Signs each delivery (HMAC-SHA256). Shown once, when the webhook is created. */
    secret: text("secret").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("webhooks_survey_id_idx").on(t.surveyId)],
);

/** Each attempt to send an event, for the delivery log and retries. */
export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: text("id").primaryKey(),
    webhookId: text("webhook_id")
      .notNull()
      .references(() => webhooks.id, { onDelete: "cascade" }),
    event: text("event").notNull(),
    /** The exact body sent, so retries send the same bytes and signature input. */
    payload: text("payload").notNull(),
    status: text("status", { enum: ["pending", "succeeded", "failed"] }).notNull(),
    attempts: integer("attempts").notNull().default(0),
    lastStatusCode: integer("last_status_code"),
    lastError: text("last_error"),
    nextAttemptAt: text("next_attempt_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("webhook_deliveries_webhook_id_idx").on(t.webhookId, t.createdAt), index("webhook_deliveries_due_idx").on(t.status, t.nextAttemptAt)],
);

/** People who signed in (M85). */
export const users = pgTable(
  "users",
  {
    id: text("id").primaryKey(),
    /** The identity provider's subject (`sub`). */
    subject: text("subject"),
    email: text("email"),
    name: text("name"),
    createdAt: text("created_at").notNull(),
    lastSeenAt: text("last_seen_at").notNull(),
    disabled: boolean("disabled").notNull().default(false),
    /** Local accounts only: the scrypt hash of the password. Null for people from an identity provider. */
    passwordHash: text("password_hash"),
    /** Local accounts only: the second factor, as JSON (`{secret, step, recovery}`: the TOTP secret, the last step used and the hashes of the recovery codes). Null: none. */
    totp: text("totp"),
    /** A local account's role for surveys with no workspace. Null: none. */
    siteRole: text("site_role"),
    /** Sessions issued before this time (ms) are refused. */
    sessionsValidAfter: bigint("sessions_valid_after", { mode: "number" }),
    /** The SHA-256 of the secret in the last password reset link, and when it stops working (null once used). */
    resetHash: text("reset_hash"),
    resetExpiresAt: text("reset_expires_at"),
  },
  (t) => [
    uniqueIndex("users_subject_idx").on(t.subject),
    uniqueIndex("users_local_email_idx").on(t.email).where(sql`${t.passwordHash} is not null`),
  ],
);

export const workspaces = pgTable(
  "workspaces",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [uniqueIndex("workspaces_slug_idx").on(t.slug)],
);

export const memberships = pgTable(
  "memberships",
  {
    userId: text("user_id").notNull(),
    workspaceId: text("workspace_id").notNull(),
    role: text("role").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [uniqueIndex("memberships_idx").on(t.workspaceId, t.userId), index("memberships_user_idx").on(t.userId)],
);

/** A role on one survey for a user who isn't in its workspace. */
export const surveyShares = pgTable(
  "survey_shares",
  {
    surveyId: text("survey_id").notNull(),
    userId: text("user_id").notNull(),
    role: text("role").notNull(),
  },
  (t) => [uniqueIndex("survey_shares_idx").on(t.surveyId, t.userId)],
);

export const invitations = pgTable("invitations", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull(),
  email: text("email").notNull(),
  role: text("role").notNull(),
  /** SHA-256 of the secret in the invitation link. */
  hash: text("hash").notNull(),
  expiresAt: text("expires_at").notNull(),
  createdBy: text("created_by"),
  createdAt: text("created_at").notNull(),
  usedAt: text("used_at"),
  revokedAt: text("revoked_at"),
}, (t) => [index("invitations_workspace_idx").on(t.workspaceId)]);

/** Questions and panels saved for reuse (M64), per workspace (null: shared by surveys that belong to none). */
export const libraryItems = pgTable(
  "library_items",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id"),
    name: text("name").notNull(),
    element: jsonb("element").$type<Record<string, unknown>>().notNull(),
    createdBy: text("created_by"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("library_items_workspace_idx").on(t.workspaceId)],
);

/** Saved, shared reports (M61): a view of the results behind a scoped token. Only the token's hash is kept. */
export const reports = pgTable(
  "reports",
  {
    id: text("id").primaryKey(),
    surveyId: text("survey_id").notNull(),
    name: text("name").notNull(),
    config: jsonb("config").$type<Record<string, unknown>>().notNull(),
    /** The smallest group the report shows; the survey's own setting counts too. */
    minimum: integer("minimum"),
    hash: text("hash").notNull(),
    expiresAt: text("expires_at"),
    createdBy: text("created_by"),
    createdAt: text("created_at").notNull(),
    revokedAt: text("revoked_at"),
  },
  (t) => [index("reports_survey_idx").on(t.surveyId)],
);

/** Comments on a survey's elements (M67), or on the survey itself when `element_id` is null. */
export const comments = pgTable(
  "comments",
  {
    id: text("id").primaryKey(),
    surveyId: text("survey_id").notNull(),
    elementId: text("element_id"),
    /** The comment this one replies to. */
    parentId: text("parent_id"),
    text: text("text").notNull(),
    authorId: text("author_id"),
    authorName: text("author_name"),
    createdAt: text("created_at").notNull(),
    resolvedAt: text("resolved_at"),
  },
  (t) => [index("comments_survey_idx").on(t.surveyId, t.createdAt)],
);

/** Which quota each completed response counts towards (M46), so a quota can be counted and kept from overfilling. */
export const quotaHits = pgTable(
  "quota_hits",
  {
    surveyId: text("survey_id").notNull(),
    quotaId: text("quota_id").notNull(),
    responseId: text("response_id").notNull(),
  },
  (t) => [uniqueIndex("quota_hits_idx").on(t.surveyId, t.quotaId, t.responseId)],
);

/** How a response is being handled (M78), next to the response so its answers stay as they were. */
export const responseReviews = pgTable(
  "response_reviews",
  {
    responseId: text("response_id").primaryKey(),
    surveyId: text("survey_id").notNull(),
    status: text("status").notNull().default("new"),
    assignee: text("assignee"),
    tags: jsonb("tags").$type<string[]>().notNull(),
    notes: jsonb("notes").$type<{ id: string; at: string; by: string; text: string }[]>().notNull(),
    /** Each approval step decided so far, in order. */
    decisions: jsonb("decisions").$type<{ step: string; by: string; decision: "approve" | "reject"; comment?: string; at: string }[]>().notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("response_reviews_survey_idx").on(t.surveyId, t.status)],
);

/** What an administrator changed in a response's answers: who, when, and the answers before and after. */
export const responseRevisions = pgTable(
  "response_revisions",
  {
    id: text("id").primaryKey(),
    responseId: text("response_id").notNull(),
    surveyId: text("survey_id").notNull(),
    at: text("at").notNull(),
    by: text("by").notNull(),
    reason: text("reason"),
    before: jsonb("before").$type<Answers>().notNull(),
    after: jsonb("after").$type<Answers>().notNull(),
  },
  (t) => [index("response_revisions_response_idx").on(t.responseId, t.at), index("response_revisions_survey_idx").on(t.surveyId)],
);

/** Lists of people to invite to a survey (M56), with the reminder rule used when they are invited. */
export const contactLists = pgTable(
  "contact_lists",
  {
    id: text("id").primaryKey(),
    surveyId: text("survey_id").notNull(),
    name: text("name").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("contact_lists_survey_idx").on(t.surveyId)],
);

/** One person in a list: an email address, a phone number, or both. Unsubscribing covers the whole survey. */
export const contacts = pgTable(
  "contacts",
  {
    id: text("id").primaryKey(),
    listId: text("list_id").notNull(),
    surveyId: text("survey_id").notNull(),
    email: text("email"),
    phone: text("phone"),
    name: text("name"),
    unsubscribedAt: text("unsubscribed_at"),
  },
  (t) => [index("contacts_list_idx").on(t.listId), index("contacts_survey_idx").on(t.surveyId)],
);

/**
 * A personal link to a survey for one contact (M56). Only hashes of its tokens are kept (a reminder issues a new
 * token and the old links keep working), and the link works until the response it started is completed.
 */
export const surveyInvites = pgTable(
  "survey_invites",
  {
    id: text("id").primaryKey(),
    surveyId: text("survey_id").notNull(),
    listId: text("list_id").notNull(),
    contactId: text("contact_id").notNull(),
    tokenHashes: jsonb("token_hashes").$type<string[]>().notNull(),
    channel: text("channel", { enum: ["email", "sms"] }).notNull(),
    /** The reminder rule of the send that created it: wait this many days between reminders, at most this many. */
    remindAfterDays: integer("remind_after_days"),
    maxReminders: integer("max_reminders"),
    reminderSubject: text("reminder_subject"),
    reminderMessage: text("reminder_message"),
    sentAt: text("sent_at").notNull(),
    remindedAt: text("reminded_at"),
    reminders: integer("reminders").notNull().default(0),
    startedAt: text("started_at"),
    completedAt: text("completed_at"),
    responseId: text("response_id"),
  },
  (t) => [uniqueIndex("survey_invites_contact_idx").on(t.surveyId, t.contactId), index("survey_invites_list_idx").on(t.listId), index("survey_invites_response_idx").on(t.surveyId, t.responseId)],
);

/** Values the server keeps for itself (M90): the secret it made when none was given. */
export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

/**
 * Checkouts of `@kvesto/payments` (M90): what the provider said about each, and whether a response has used it. No
 * personal data, and kept when the survey is deleted, so a payment that was made is never forgotten.
 */
export const payments = pgTable(
  "payments",
  {
    id: text("id").primaryKey(),
    surveyId: text("survey_id").notNull(),
    questionId: text("question_id").notNull(),
    amount: bigint("amount", { mode: "number" }).notNull(),
    currency: text("currency").notNull(),
    status: text("status").notNull(),
    claimed: boolean("claimed").notNull().default(false),
    createdAt: text("created_at").notNull(),
    /** The provider's payment behind the checkout (Stripe's payment intent), once paid: refunds name it (M93). */
    paymentIntent: text("payment_intent"),
  },
  (t) => [index("payments_payment_intent_idx").on(t.paymentIntent)],
);

/**
 * Bookings of `@kvesto/scheduling` that a response has used (M90): one response each, of any survey (M93: the key is
 * the booking alone; `survey_id` says which survey used it).
 */
export const bookings = pgTable("bookings", {
  bookingId: text("booking_id").primaryKey(),
  surveyId: text("survey_id").notNull(),
  claimedAt: text("claimed_at").notNull(),
});
