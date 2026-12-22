/** The MySQL schema: the same tables and columns as `../db/schema.ts` (SQLite), with JSON as `json` and files as `longblob`. */
import { sql } from "drizzle-orm";
import { bigint, boolean, customType, index, int, json, longtext, mysqlTable, text, uniqueIndex, varchar } from "drizzle-orm/mysql-core";
import type { Answers, Survey } from "@kvesto/schema";

/** `longblob`, read as a `Uint8Array` (mysql2 gives a Buffer). */
const blob = customType<{ data: Uint8Array; driverData: Buffer }>({
  dataType: () => "longblob",
  toDriver: (value) => Buffer.from(value),
  fromDriver: (value) => new Uint8Array(value),
});

/** Ids, keys and anything indexed: MySQL can't index `text`. Case-sensitive, like the other databases (see the table collation in the migration). */
const key = (name: string) => varchar(name, { length: 255 });
/** An ISO timestamp, kept as text so it sorts and compares the same on every database. */
const stamp = (name: string) => varchar(name, { length: 40 });

export const surveys = mysqlTable("surveys", {
  id: key("id").primaryKey(),
  title: text("title").notNull(),
  schemaVersion: int("schema_version").notNull(),
  /** The full survey JSON document. */
  definition: json("definition").$type<Survey>().notNull(),
  createdAt: stamp("created_at").notNull(),
  updatedAt: stamp("updated_at").notNull(),
  /** The version respondents see (see `survey_versions`). Null: the survey has never been published, so `definition` is live. */
  publishedVersion: int("published_version"),
  /** The workspace the survey belongs to (M85). Null: no workspace, so the global role decides. */
  workspaceId: key("workspace_id"),
  /** The user who created it. */
  createdBy: key("created_by"),
}, (t) => [index("surveys_workspace_idx").on(t.workspaceId)]);

/** Every publish of a survey, as it was. Never changed after it is written. */
export const surveyVersions = mysqlTable(
  "survey_versions",
  {
    surveyId: key("survey_id")
      .notNull()
      .references(() => surveys.id, { onDelete: "cascade" }),
    version: int("version").notNull(),
    definition: json("definition").$type<Survey>().notNull(),
    note: text("note"),
    createdAt: stamp("created_at").notNull(),
  },
  (t) => [uniqueIndex("survey_versions_idx").on(t.surveyId, t.version)],
);

export const responses = mysqlTable(
  "responses",
  {
    id: key("id").primaryKey(),
    surveyId: key("survey_id")
      .notNull()
      .references(() => surveys.id, { onDelete: "cascade" }),
    answers: json("answers").$type<Answers>().notNull(),
    meta: json("meta").$type<Record<string, unknown>>(),
    /** "partial" while the respondent is still going, "complete" once submitted. */
    status: varchar("status", { length: 20, enum: ["partial", "complete"] }).notNull().default("complete"),
    createdAt: stamp("created_at").notNull(),
    updatedAt: stamp("updated_at"),
    /** SHA-256 of the secret part of a partial response's resume token. Never the token itself. */
    resumeTokenHash: text("resume_token_hash"),
    /** Who answered, from `identifyRespondent`. Null for anonymous surveys. */
    respondentId: key("respondent_id"),
    /** A salted hash of the respondent or browser, for `oneResponsePer`. Unique per survey. */
    respondentKey: key("respondent_key"),
    /** The published version of the survey this response answered. Null before the survey was published. */
    surveyVersion: int("survey_version"),
    /** A key the client chose for one submission, so a retry (an offline queue sending twice) stores nothing new. */
    idempotencyKey: key("idempotency_key"),
    /**
     * The answers that were personal (`pii`) when the response was stored or last written, as paths (`kids/kidName`).
     * Null: stored before the record existed.
     */
    piiKeys: json("pii_keys").$type<string[]>(),
  },
  (t) => [
    index("responses_survey_id_idx").on(t.surveyId, t.createdAt),
    uniqueIndex("responses_idempotency_idx").on(t.surveyId, t.idempotencyKey),
    uniqueIndex("responses_respondent_key_idx").on(t.surveyId, t.respondentKey),
  ],
);

/** Files uploaded to file questions. Deleted with their survey. */
export const files = mysqlTable(
  "files",
  {
    id: key("id").primaryKey(),
    surveyId: key("survey_id")
      .notNull()
      .references(() => surveys.id, { onDelete: "cascade" }),
    questionId: key("question_id").notNull(),
    name: text("name").notNull(),
    type: text("type").notNull(),
    size: int("size").notNull(),
    data: blob("data").notNull(),
    createdAt: stamp("created_at").notNull(),
    /**
     * The response that first named the file, so forgetting it deletes the file whoever else names it. Null until a
     * response does; "" for files from before this was recorded, which are never claimed.
     */
    responseId: key("response_id"),
  },
  (t) => [index("files_survey_id_idx").on(t.surveyId)],
);

/** One entry per admin request, append-only and hash-chained. */
export const auditLog = mysqlTable(
  "audit_log",
  {
    seq: int("seq").primaryKey(),
    at: stamp("at").notNull(),
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    method: text("method").notNull(),
    path: text("path").notNull(),
    surveyId: key("survey_id"),
    status: int("status").notNull(),
    ip: text("ip").notNull(),
    requestId: text("request_id").notNull(),
    hash: text("hash").notNull(),
  },
  (t) => [index("audit_log_at_idx").on(t.at)],
);

/** Scoped API tokens. Only a hash of each token's secret is kept. */
export const apiTokens = mysqlTable("api_tokens", {
  id: key("id").primaryKey(),
  name: text("name").notNull(),
  /** SHA-256 of the token's secret part. */
  hash: text("hash").notNull(),
  actions: json("actions").$type<string[]>().notNull(),
  /** Only these surveys, or all when null. */
  surveyIds: json("survey_ids").$type<string[] | null>(),
  expiresAt: stamp("expires_at"),
  createdAt: stamp("created_at").notNull(),
  lastUsedAt: stamp("last_used_at"),
  revokedAt: stamp("revoked_at"),
  /** The user who created the token (M85), and the workspace it works in. Neither: a token from an admin key. */
  userId: key("user_id"),
  workspaceId: key("workspace_id"),
}, (t) => [index("api_tokens_workspace_idx").on(t.workspaceId), index("api_tokens_user_idx").on(t.userId)]);

/** Where to send events about a survey's responses. */
export const webhooks = mysqlTable(
  "webhooks",
  {
    id: key("id").primaryKey(),
    surveyId: key("survey_id")
      .notNull()
      .references(() => surveys.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    /** The events to send, e.g. ["response.completed"]. */
    events: json("events").$type<string[]>().notNull(),
    /** Signs each delivery (HMAC-SHA256). Shown once, when the webhook is created. */
    secret: text("secret").notNull(),
    createdAt: stamp("created_at").notNull(),
  },
  (t) => [index("webhooks_survey_id_idx").on(t.surveyId)],
);

/** Each attempt to send an event, for the delivery log and retries. */
export const webhookDeliveries = mysqlTable(
  "webhook_deliveries",
  {
    id: key("id").primaryKey(),
    webhookId: key("webhook_id")
      .notNull()
      .references(() => webhooks.id, { onDelete: "cascade" }),
    event: text("event").notNull(),
    /** The exact body sent, so retries send the same bytes and signature input. */
    payload: longtext("payload").notNull(),
    status: varchar("status", { length: 20, enum: ["pending", "succeeded", "failed"] }).notNull(),
    attempts: int("attempts").notNull().default(0),
    lastStatusCode: int("last_status_code"),
    lastError: text("last_error"),
    nextAttemptAt: stamp("next_attempt_at"),
    createdAt: stamp("created_at").notNull(),
    updatedAt: stamp("updated_at").notNull(),
  },
  (t) => [index("webhook_deliveries_webhook_id_idx").on(t.webhookId, t.createdAt), index("webhook_deliveries_due_idx").on(t.status, t.nextAttemptAt)],
);

/** People who signed in (M85). */
export const users = mysqlTable(
  "users",
  {
    id: key("id").primaryKey(),
    /** The identity provider's subject (`sub`). */
    subject: key("subject"),
    email: key("email"),
    name: text("name"),
    createdAt: stamp("created_at").notNull(),
    lastSeenAt: stamp("last_seen_at").notNull(),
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
    resetExpiresAt: stamp("reset_expires_at"),
    /**
     * Derived, never written: the email of an account with a password, so that one index keeps local emails unique
     * (MySQL has no partial indexes) while people from an identity provider may share an address.
     */
    localEmail: key("local_email").generatedAlwaysAs(sql`(case when \`password_hash\` is not null then \`email\` end)`, { mode: "virtual" }),
  },
  (t) => [uniqueIndex("users_subject_idx").on(t.subject), uniqueIndex("users_local_email_idx").on(t.localEmail)],
);

export const workspaces = mysqlTable(
  "workspaces",
  {
    id: key("id").primaryKey(),
    name: text("name").notNull(),
    slug: key("slug").notNull(),
    createdAt: stamp("created_at").notNull(),
  },
  (t) => [uniqueIndex("workspaces_slug_idx").on(t.slug)],
);

export const memberships = mysqlTable(
  "memberships",
  {
    userId: key("user_id").notNull(),
    workspaceId: key("workspace_id").notNull(),
    role: text("role").notNull(),
    createdAt: stamp("created_at").notNull(),
  },
  (t) => [uniqueIndex("memberships_idx").on(t.workspaceId, t.userId), index("memberships_user_idx").on(t.userId)],
);

/** A role on one survey for a user who isn't in its workspace. */
export const surveyShares = mysqlTable(
  "survey_shares",
  {
    surveyId: key("survey_id").notNull(),
    userId: key("user_id").notNull(),
    role: text("role").notNull(),
  },
  (t) => [uniqueIndex("survey_shares_idx").on(t.surveyId, t.userId)],
);

export const invitations = mysqlTable("invitations", {
  id: key("id").primaryKey(),
  workspaceId: key("workspace_id").notNull(),
  email: key("email").notNull(),
  role: text("role").notNull(),
  /** SHA-256 of the secret in the invitation link. */
  hash: text("hash").notNull(),
  expiresAt: stamp("expires_at").notNull(),
  createdBy: key("created_by"),
  createdAt: stamp("created_at").notNull(),
  usedAt: stamp("used_at"),
  revokedAt: stamp("revoked_at"),
}, (t) => [index("invitations_workspace_idx").on(t.workspaceId)]);

/** Questions and panels saved for reuse (M64), per workspace (null: shared by surveys that belong to none). */
export const libraryItems = mysqlTable(
  "library_items",
  {
    id: key("id").primaryKey(),
    workspaceId: key("workspace_id"),
    name: text("name").notNull(),
    element: json("element").$type<Record<string, unknown>>().notNull(),
    createdBy: key("created_by"),
    createdAt: stamp("created_at").notNull(),
  },
  (t) => [index("library_items_workspace_idx").on(t.workspaceId)],
);

/** Saved, shared reports (M61): a view of the results behind a scoped token. Only the token's hash is kept. */
export const reports = mysqlTable(
  "reports",
  {
    id: key("id").primaryKey(),
    surveyId: key("survey_id").notNull(),
    name: text("name").notNull(),
    config: json("config").$type<Record<string, unknown>>().notNull(),
    /** The smallest group the report shows; the survey's own setting counts too. */
    minimum: int("minimum"),
    hash: text("hash").notNull(),
    expiresAt: stamp("expires_at"),
    createdBy: key("created_by"),
    createdAt: stamp("created_at").notNull(),
    revokedAt: stamp("revoked_at"),
  },
  (t) => [index("reports_survey_idx").on(t.surveyId)],
);

/** Comments on a survey's elements (M67), or on the survey itself when `element_id` is null. */
export const comments = mysqlTable(
  "comments",
  {
    id: key("id").primaryKey(),
    surveyId: key("survey_id").notNull(),
    elementId: key("element_id"),
    /** The comment this one replies to. */
    parentId: key("parent_id"),
    text: text("text").notNull(),
    authorId: key("author_id"),
    authorName: text("author_name"),
    createdAt: stamp("created_at").notNull(),
    resolvedAt: stamp("resolved_at"),
  },
  (t) => [index("comments_survey_idx").on(t.surveyId, t.createdAt)],
);

/** Which quota each completed response counts towards (M46), so a quota can be counted and kept from overfilling. */
export const quotaHits = mysqlTable(
  "quota_hits",
  {
    surveyId: key("survey_id").notNull(),
    quotaId: key("quota_id").notNull(),
    responseId: key("response_id").notNull(),
  },
  (t) => [uniqueIndex("quota_hits_idx").on(t.surveyId, t.quotaId, t.responseId)],
);

/** How a response is being handled (M78), next to the response so its answers stay as they were. */
export const responseReviews = mysqlTable(
  "response_reviews",
  {
    responseId: key("response_id").primaryKey(),
    surveyId: key("survey_id").notNull(),
    status: varchar("status", { length: 40 }).notNull().default("new"),
    assignee: key("assignee"),
    tags: json("tags").$type<string[]>().notNull(),
    notes: json("notes").$type<{ id: string; at: string; by: string; text: string }[]>().notNull(),
    /** Each approval step decided so far, in order. */
    decisions: json("decisions").$type<{ step: string; by: string; decision: "approve" | "reject"; comment?: string; at: string }[]>().notNull(),
    updatedAt: stamp("updated_at").notNull(),
  },
  (t) => [index("response_reviews_survey_idx").on(t.surveyId, t.status)],
);

/** What an administrator changed in a response's answers: who, when, and the answers before and after. */
export const responseRevisions = mysqlTable(
  "response_revisions",
  {
    id: key("id").primaryKey(),
    responseId: key("response_id").notNull(),
    surveyId: key("survey_id").notNull(),
    at: stamp("at").notNull(),
    by: text("by").notNull(),
    reason: text("reason"),
    before: json("before").$type<Answers>().notNull(),
    after: json("after").$type<Answers>().notNull(),
  },
  (t) => [index("response_revisions_response_idx").on(t.responseId, t.at), index("response_revisions_survey_idx").on(t.surveyId)],
);

/** Lists of people to invite to a survey (M56), with the reminder rule used when they are invited. */
export const contactLists = mysqlTable(
  "contact_lists",
  {
    id: key("id").primaryKey(),
    surveyId: key("survey_id").notNull(),
    name: text("name").notNull(),
    createdAt: stamp("created_at").notNull(),
  },
  (t) => [index("contact_lists_survey_idx").on(t.surveyId)],
);

/** One person in a list: an email address, a phone number, or both. Unsubscribing covers the whole survey. */
export const contacts = mysqlTable(
  "contacts",
  {
    id: key("id").primaryKey(),
    listId: key("list_id").notNull(),
    surveyId: key("survey_id").notNull(),
    /** Text, not a key: sealed with the encryption keys it is longer than 255 characters. */
    email: text("email"),
    phone: text("phone"),
    name: text("name"),
    unsubscribedAt: stamp("unsubscribed_at"),
  },
  (t) => [index("contacts_list_idx").on(t.listId), index("contacts_survey_idx").on(t.surveyId)],
);

/**
 * A personal link to a survey for one contact (M56). Only hashes of its tokens are kept (a reminder issues a new
 * token and the old links keep working), and the link works until the response it started is completed.
 */
export const surveyInvites = mysqlTable(
  "survey_invites",
  {
    id: key("id").primaryKey(),
    surveyId: key("survey_id").notNull(),
    listId: key("list_id").notNull(),
    contactId: key("contact_id").notNull(),
    tokenHashes: json("token_hashes").$type<string[]>().notNull(),
    channel: varchar("channel", { length: 10, enum: ["email", "sms"] }).notNull(),
    /** The reminder rule of the send that created it: wait this many days between reminders, at most this many. */
    remindAfterDays: int("remind_after_days"),
    maxReminders: int("max_reminders"),
    reminderSubject: text("reminder_subject"),
    reminderMessage: text("reminder_message"),
    sentAt: stamp("sent_at").notNull(),
    remindedAt: stamp("reminded_at"),
    reminders: int("reminders").notNull().default(0),
    startedAt: stamp("started_at"),
    completedAt: stamp("completed_at"),
    responseId: key("response_id"),
  },
  (t) => [uniqueIndex("survey_invites_contact_idx").on(t.surveyId, t.contactId), index("survey_invites_list_idx").on(t.listId), index("survey_invites_response_idx").on(t.surveyId, t.responseId)],
);

/**
 * Named locks: a transaction that has to run alone for a name (the last owner of a workspace, the first account of a
 * server) writes its row, and the row stays locked until the transaction ends. MySQL has no transaction-scoped
 * advisory locks, and `GET_LOCK` would outlive the transaction.
 */
export const locks = mysqlTable("locks", {
  name: varchar("name", { length: 64 }).primaryKey(),
});

/** Values the server keeps for itself (M90): the secret it made when none was given. */
export const settings = mysqlTable("settings", {
  key: varchar("key", { length: 64 }).primaryKey(),
  value: text("value").notNull(),
});

/**
 * Checkouts of `@kvesto/payments` (M90): what the provider said about each, and whether a response has used it. No
 * personal data, and kept when the survey is deleted, so a payment that was made is never forgotten.
 */
export const payments = mysqlTable(
  "payments",
  {
    id: key("id").primaryKey(),
    surveyId: key("survey_id").notNull(),
    questionId: key("question_id").notNull(),
    amount: bigint("amount", { mode: "number" }).notNull(),
    currency: varchar("currency", { length: 16 }).notNull(),
    status: varchar("status", { length: 16 }).notNull(),
    claimed: boolean("claimed").notNull().default(false),
    createdAt: stamp("created_at").notNull(),
    /** The provider's payment behind the checkout (Stripe's payment intent), once paid: refunds name it (M93). */
    paymentIntent: key("payment_intent"),
  },
  (t) => [index("payments_payment_intent_idx").on(t.paymentIntent)],
);

/**
 * Bookings of `@kvesto/scheduling` that a response has used (M90): one response each, of any survey (M93: the key is
 * the booking alone; `survey_id` says which survey used it).
 */
export const bookings = mysqlTable("bookings", {
  bookingId: key("booking_id").primaryKey(),
  surveyId: key("survey_id").notNull(),
  claimedAt: stamp("claimed_at").notNull(),
});
