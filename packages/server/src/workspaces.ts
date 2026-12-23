/**
 * Users and workspaces (M85): people who signed in, the workspaces they belong to with a role in each, per-survey
 * sharing, and invitations. `userAuth` is an `authorize` that takes the role for a request from the membership in
 * the survey's workspace, not from a claim; `workspaceStore` keeps it all in the Drizzle database.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Context } from "hono";
import { setActor } from "./audit.js";
import { RESPONDENT_ACTIONS, type Authorize } from "./auth.js";
import { LOCAL_SUBJECT, sameOriginWrite, sessionOf } from "./oidc.js";
import type { KvestoDb } from "./db/sqlite.js";
import { apiTokens, invitations, memberships, surveyShares, surveys, users, workspaces } from "./db/schema.js";
import { openText, resealText, sealText, SEALED_PREFIX, textPlace, type Encryption } from "./encryption.js";
import { ROLE_ACTIONS, ROLES, SITE_ACTIONS, type Role } from "./tokens.js";

/** Whether a database error is a unique index refusing a second row with the same key (SQLite, Postgres or MySQL). */
export function isUniqueViolation(e: unknown): boolean {
  // Drizzle wraps the driver's error: look at the causes too.
  for (let err = e as { code?: unknown; errno?: unknown; message?: unknown; cause?: unknown } | undefined, depth = 0; err && depth < 4; err = err.cause as typeof err, depth++) {
    if (err.code === "23505" || err.code === "ER_DUP_ENTRY" || err.errno === 1062 || err.code === "SQLITE_CONSTRAINT_UNIQUE" || err.code === "SQLITE_CONSTRAINT_PRIMARYKEY") return true;
    if (/UNIQUE constraint failed|duplicate key value|Duplicate entry/i.test(String(err.message ?? ""))) return true;
  }
  return false;
}

export interface User {
  id: string;
  subject: string | null;
  email: string | null;
  name: string | null;
  createdAt: string;
  lastSeenAt: string;
  disabled: boolean;
  /** Signs in with an email and password kept by this server. */
  local: boolean;
  /** A local account's role for surveys with no workspace; null: none. Others get theirs from their sign-in. */
  siteRole: Role | null;
  /** Sessions issued before this time (ms) are refused. */
  sessionsValidAfter: number | null;
  /** A local account that signs in with a code from an authenticator app as well as the password. */
  twoFactor: boolean;
}

/** A local account's second factor, as the store keeps it. */
export interface TwoFactor {
  /** The TOTP secret, base32. */
  secret: string;
  /** The last 30-second step a code was accepted for: a code is good once. */
  step: number;
  /** SHA-256 hashes of the recovery codes not used yet. */
  recovery: string[];
}
/** The text the store keeps (always written the same way, so that a swap can compare it). */
export const encodeTwoFactor = (t: TwoFactor) => JSON.stringify({ secret: t.secret, step: t.step, recovery: t.recovery });
export const decodeTwoFactor = (text: string | null): TwoFactor | null => {
  if (!text) return null;
  try {
    const v = JSON.parse(text) as TwoFactor;
    return typeof v.secret === "string" && Array.isArray(v.recovery) ? { secret: v.secret, step: Number(v.step) || 0, recovery: v.recovery.map(String) } : null;
  } catch {
    return null;
  }
};
/** Where a user's second factor is sealed: the value opens only in that user's row (M93). */
export const twoFactorPlace = (userId: string) => textPlace("users", userId, "totp");
/**
 * The second factor as the column holds it: sealed with the encryption keys when they are set (audit S7c), for its user.
 * Not with `format: 1`, which writes what versions before 0.7 read: they take a sealed second factor for none, and let
 * the account in with its password only.
 */
export const storedTwoFactor = (enc: Encryption | null, t: TwoFactor, userId: string): string => (enc?.format === 1 ? encodeTwoFactor(t) : sealText(enc, encodeTwoFactor(t), twoFactorPlace(userId)));
/** For `reencrypt`: the column as `storedTwoFactor` would write it now (plain with `format: 1`), or undefined when it already is. */
export const restoredTwoFactor = (enc: Encryption, text: string | null, userId: string): string | undefined => {
  if (enc.format !== 1) return resealText(enc, text, twoFactorPlace(userId));
  return text === null || enc.keyOf(text) === null ? undefined : openText(enc, text, twoFactorPlace(userId));
};
/**
 * The second factor from the column. One stored before the keys were set is read as it is. A sealed one with no keys
 * to open it is an error, never "no second factor"; so is one that was sealed for another user.
 */
export const readTwoFactor = (enc: Encryption | null, text: string | null, userId: string): TwoFactor | null => {
  if (!enc && text?.startsWith(SEALED_PREFIX)) throw new Error("The second factor is sealed with the encryption keys: set KVESTO_ENCRYPTION_KEYS");
  return decodeTwoFactor(openText(enc, text, twoFactorPlace(userId)));
};
/** Whether two second factors are the same (a swap compares what is stored with what the request read). */
export const sameTwoFactor = (a: TwoFactor | null, b: TwoFactor) => a !== null && encodeTwoFactor(a) === encodeTwoFactor(b);

export interface Workspace {
  id: string;
  name: string;
  slug: string;
  createdAt: string;
}

export interface Member {
  user: User;
  role: Role;
}

export interface Invitation {
  id: string;
  workspaceId: string;
  email: string;
  role: Role;
  expiresAt: string;
  createdBy: string | null;
  createdAt: string;
  usedAt: string | null;
  revokedAt: string | null;
}

export type AcceptResult = { ok: true; workspace: Workspace; role: Role } | { ok: false; reason: "invalid" | "expired" | "used" | "revoked" | "email" };

export type RegisterResult =
  | { ok: true; user: User; workspace: Workspace; role: Role }
  | { ok: false; reason: "invalid" | "expired" | "used" | "revoked" | "exists" | "weak" };

export type ResetResult = { ok: true; user: User } | { ok: false; reason: "invalid" | "gone" | "disabled" } | { ok: false; reason: "refused"; problem: unknown };

/** Accounts with a password kept by this server (M85). Emails are compared in lower case. */
export interface LocalAccountStore {
  countUsers(): Promise<number>;
  localCredentials(email: string): Promise<{ user: User; passwordHash: string; twoFactor: TwoFactor | null } | null>;
  /** Turns the second factor on (replacing any earlier one) or, with null, off. */
  /** `endSessionsAt`: when turning the second step on, the time from which earlier sessions no longer count. */
  setTwoFactor(userId: string, value: TwoFactor | null, endSessionsAt?: string): Promise<void>;
  /** Replaces the second factor if it is still `expected` (a code or recovery code is used once, even by two requests at once). */
  swapTwoFactor(userId: string, expected: TwoFactor, next: TwoFactor): Promise<boolean>;
  /** With `endSessionsAt`, a new password: older sessions and reset links stop working. Without it, only the hash changes. */
  setPassword(userId: string, passwordHash: string, endSessionsAt: string | null): Promise<void>;
  /** The first account of an empty server, an owner everywhere. Null when there is already any user. */
  createFirstOwner(input: { email: string; name: string | null; passwordHash: string }, at: string): Promise<User | null>;
  /**
   * A new account for the invited email, a member of the invitation's workspace and nothing else. Uses the invitation.
   * `refusedEmail` is the password in lower case: when it is the invited email, the account isn't made ("weak").
   */
  registerFromInvitation(token: string, input: { name: string | null; passwordHash: string; refusedEmail?: string }, at: string): Promise<RegisterResult>;
  /** A single-use token (`<userId>.<secret>`) good for 24 hours, replacing any earlier one. Null when not a local account. */
  createPasswordReset(userId: string, at: string): Promise<{ token: string; email: string; expiresAt: string } | null>;
  /**
   * Sets the password. `refuse` runs once the token is known to be good (with the account's email) and may return a
   * problem: the password is then left alone and the token stays usable ("refused"). Token problems come first.
   */
  usePasswordReset(token: string, passwordHash: string, at: string, refuse?: (email: string) => unknown): Promise<ResetResult>;
}

export interface WorkspaceStore {
  /**
   * The user for a sign-in: created the first time, and its name, email and last seen time updated. `created` is true
   * only for the sign-in that made the user (of two at once, for one of them).
   */
  signIn(input: { subject: string; email?: string; name?: string }, at: string): Promise<User & { created: boolean }>;
  getUser(id: string): Promise<User | null>;
  listUsers(): Promise<User[]>;
  /** Disabling a user also revokes the tokens they created. */
  setDisabled(id: string, disabled: boolean, at: string): Promise<boolean>;
  /** The creator becomes the workspace's owner. Null when the slug is taken. */
  createWorkspace(input: { name: string; slug: string }, ownerId: string, at: string): Promise<Workspace | null>;
  getWorkspace(id: string): Promise<Workspace | null>;
  /** The workspaces a user is a member of, with their role. */
  listWorkspaces(userId: string): Promise<{ workspace: Workspace; role: Role }[]>;
  roleIn(userId: string, workspaceId: string): Promise<Role | null>;
  listMembers(workspaceId: string): Promise<Member[]>;
  /** Add a member or change their role. Refused (false) when it would leave the workspace with no owner. */
  setMember(workspaceId: string, userId: string, role: Role, at: string): Promise<boolean>;
  /** Remove a member and revoke the tokens they created in the workspace. False for the last owner or a non-member. */
  removeMember(workspaceId: string, userId: string, at: string): Promise<boolean>;
  /** Give a user a role on one survey (or take it away with null). */
  shareSurvey(surveyId: string, userId: string, role: Role | null): Promise<void>;
  shareRole(surveyId: string, userId: string): Promise<Role | null>;
  /** Where a survey belongs. Null when there is no such survey. */
  surveyOwner(surveyId: string): Promise<{ workspaceId: string | null; createdBy: string | null } | null>;
  assignSurvey(surveyId: string, workspaceId: string | null, createdBy: string | null): Promise<void>;
  createInvitation(
    input: { workspaceId: string; email: string; role: Role; createdBy: string | null; expiresInDays?: number },
    at: string,
  ): Promise<{ invitation: Invitation; token: string }>;
  listInvitations(workspaceId: string): Promise<Invitation[]>;
  revokeInvitation(workspaceId: string, id: string, at: string): Promise<boolean>;
  /** Use an invitation (`<id>.<secret>`) for a user: they join the workspace with the invited role. */
  acceptInvitation(token: string, user: User, at: string): Promise<AcceptResult>;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const isRole = (r: string): r is Role => (ROLES as readonly string[]).includes(r);

/** A URL-safe slug from a name. */
export function slugOf(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "workspace"
  );
}

// The password and reset hashes never leave the store.
const rowUser = ({ passwordHash, siteRole, totp, resetHash: _h, resetExpiresAt: _e, ...r }: typeof users.$inferSelect): User => ({
  ...r,
  local: passwordHash !== null,
  twoFactor: totp !== null,
  siteRole: siteRole && isRole(siteRole) ? siteRole : null,
});
const sameHash = (secret: string, hash: string) => {
  const given = Buffer.from(sha(secret));
  const expected = Buffer.from(hash);
  return given.length === expected.length && timingSafeEqual(given, expected);
};
/** Why an invitation can't be used, or null when it can. */
const invitationProblem = (row: typeof invitations.$inferSelect | undefined, secret: string, at: string) =>
  !row || !sameHash(secret, row.hash) ? "invalid" : row.revokedAt ? "revoked" : row.usedAt ? "used" : Date.parse(row.expiresAt) <= Date.parse(at) ? "expired" : null;
const noAccount = { passwordHash: null, siteRole: null, sessionsValidAfter: null, resetHash: null, resetExpiresAt: null, totp: null };
const rowInvitation = (r: typeof invitations.$inferSelect): Invitation => {
  const { hash: _h, ...rest } = r;
  return { ...rest, role: r.role as Role };
};

/** The store for the Drizzle database. With `enc`, the second factors are sealed. */
export function workspaceStore(db: KvestoDb, enc: Encryption | null = null): WorkspaceStore & LocalAccountStore {
  const insertLocal = (tx: Pick<KvestoDb, "insert">, input: { email: string; name: string | null; passwordHash: string; siteRole: Role | null }, at: string): User => {
    const id = `usr_${randomUUID()}`;
    const row = { ...noAccount, ...input, id, subject: `${LOCAL_SUBJECT}${id}`, createdAt: at, lastSeenAt: at, disabled: false };
    tx.insert(users).values(row).run();
    return rowUser(row);
  };
  const revokeTokensOf = (userId: string, workspaceId: string | null, at: string, from: Pick<KvestoDb, "update"> = db) =>
    from
      .update(apiTokens)
      .set({ revokedAt: at })
      .where(and(eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt), workspaceId ? eq(apiTokens.workspaceId, workspaceId) : undefined))
      .run();

  const ownersOf = (tx: Pick<KvestoDb, "select">, workspaceId: string) =>
    tx
      .select({ n: sql<number>`count(*)` })
      .from(memberships)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.role, "owner")))
      .get();

  const store: WorkspaceStore & LocalAccountStore = {
    async signIn({ subject, email, name }, at) {
      const found = await db.select().from(users).where(eq(users.subject, subject)).get();
      if (found) {
        // Last seen is updated once a minute, not on every request.
        const patch = {
          ...(email && email !== found.email ? { email } : {}),
          ...(name && name !== found.name ? { name } : {}),
          ...(Date.parse(at) - Date.parse(found.lastSeenAt) > 60_000 ? { lastSeenAt: at } : {}),
        };
        if (Object.keys(patch).length) await db.update(users).set(patch).where(eq(users.id, found.id)).run();
        return { ...rowUser({ ...found, ...patch }), created: false };
      }
      const row = { ...noAccount, id: `usr_${randomUUID()}`, subject, email: email ?? null, name: name ?? null, createdAt: at, lastSeenAt: at, disabled: false };
      try {
        await db.insert(users).values(row).run();
      } catch (e) {
        // A first sign-in on two requests at once: the other one made the user.
        const made = isUniqueViolation(e) ? await db.select().from(users).where(eq(users.subject, subject)).get() : undefined;
        if (!made) throw e;
        return { ...rowUser(made), created: false };
      }
      return { ...rowUser(row), created: true };
    },
    async getUser(id) {
      const row = await db.select().from(users).where(eq(users.id, id)).get();
      return row ? rowUser(row) : null;
    },
    async listUsers() {
      return (await db.select().from(users).orderBy(asc(users.createdAt)).all()).map(rowUser);
    },
    async setDisabled(id, disabled, at) {
      // Disabling also ends the sessions for good: enabling the account again doesn't bring them back.
      const patch = { disabled, ...(disabled ? { sessionsValidAfter: Date.parse(at) } : {}) };
      const changed = (await db.update(users).set(patch).where(eq(users.id, id)).run()).changes > 0;
      if (changed && disabled) await revokeTokensOf(id, null, at);
      return changed;
    },
    async createWorkspace({ name, slug }, ownerId, at) {
      const workspace = { id: `ws_${randomUUID()}`, name, slug, createdAt: at };
      // The workspace and its owner in one immediate transaction: the slug check can't race another server's.
      return db.transaction(
        (tx) => {
          if (tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.slug, slug)).get()) return null;
          tx.insert(workspaces).values(workspace).run();
          tx.insert(memberships).values({ userId: ownerId, workspaceId: workspace.id, role: "owner", createdAt: at }).run();
          return workspace;
        },
        { behavior: "immediate" },
      );
    },
    async getWorkspace(id) {
      return (await db.select().from(workspaces).where(eq(workspaces.id, id)).get()) ?? null;
    },
    async listWorkspaces(userId) {
      const rows = await db
        .select({ workspace: workspaces, role: memberships.role })
        .from(memberships)
        .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
        .where(eq(memberships.userId, userId))
        .orderBy(asc(workspaces.name))
        .all();
      return rows.map((r) => ({ workspace: r.workspace, role: r.role as Role }));
    },
    async roleIn(userId, workspaceId) {
      const row = await db
        .select({ role: memberships.role })
        .from(memberships)
        .where(and(eq(memberships.userId, userId), eq(memberships.workspaceId, workspaceId)))
        .get();
      return row && isRole(row.role) ? row.role : null;
    },
    async listMembers(workspaceId) {
      const rows = await db
        .select({ user: users, role: memberships.role })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(eq(memberships.workspaceId, workspaceId))
        .orderBy(asc(memberships.createdAt))
        .all();
      return rows.map((r) => ({ user: rowUser(r.user), role: r.role as Role }));
    },
    async setMember(workspaceId, userId, role, at) {
      return db.transaction((tx) => {
        const current = tx
          .select({ role: memberships.role })
          .from(memberships)
          .where(and(eq(memberships.userId, userId), eq(memberships.workspaceId, workspaceId)))
          .get();
        if (current?.role === "owner" && role !== "owner" && (ownersOf(tx, workspaceId)?.n ?? 0) <= 1) return false;
        if (current) tx.update(memberships).set({ role }).where(and(eq(memberships.userId, userId), eq(memberships.workspaceId, workspaceId))).run();
        else tx.insert(memberships).values({ userId, workspaceId, role, createdAt: at }).run();
        return true;
      });
    },
    async removeMember(workspaceId, userId, at) {
      const removed = db.transaction((tx) => {
        const current = tx
          .select({ role: memberships.role })
          .from(memberships)
          .where(and(eq(memberships.userId, userId), eq(memberships.workspaceId, workspaceId)))
          .get();
        if (!current) return false;
        if (current.role === "owner" && (ownersOf(tx, workspaceId)?.n ?? 0) <= 1) return false;
        tx.delete(memberships).where(and(eq(memberships.userId, userId), eq(memberships.workspaceId, workspaceId))).run();
        // Their shares of its surveys go too: without the membership a share would still let them in.
        const theirs = tx.select({ id: surveys.id }).from(surveys).where(eq(surveys.workspaceId, workspaceId));
        tx.delete(surveyShares).where(and(eq(surveyShares.userId, userId), inArray(surveyShares.surveyId, theirs))).run();
        return true;
      });
      if (removed) await revokeTokensOf(userId, workspaceId, at);
      return removed;
    },
    async shareSurvey(surveyId, userId, role) {
      if (role === null) await db.delete(surveyShares).where(and(eq(surveyShares.surveyId, surveyId), eq(surveyShares.userId, userId))).run();
      else
        await db
          .insert(surveyShares)
          .values({ surveyId, userId, role })
          .onConflictDoUpdate({ target: [surveyShares.surveyId, surveyShares.userId], set: { role } })
          .run();
    },
    async shareRole(surveyId, userId) {
      const row = await db
        .select({ role: surveyShares.role })
        .from(surveyShares)
        .where(and(eq(surveyShares.surveyId, surveyId), eq(surveyShares.userId, userId)))
        .get();
      return row && isRole(row.role) ? row.role : null;
    },
    async surveyOwner(surveyId) {
      const row = await db.select({ workspaceId: surveys.workspaceId, createdBy: surveys.createdBy }).from(surveys).where(eq(surveys.id, surveyId)).get();
      return row ?? null;
    },
    async assignSurvey(surveyId, workspaceId, createdBy) {
      await db.update(surveys).set({ workspaceId, createdBy }).where(eq(surveys.id, surveyId)).run();
    },
    async createInvitation({ workspaceId, email, role, createdBy, expiresInDays = 7 }, at) {
      const id = randomBytes(12).toString("base64url").replace(/[-_]/g, "x").slice(0, 16);
      const secret = randomBytes(32).toString("base64url");
      const row = {
        id,
        workspaceId,
        email: email.trim().toLowerCase(),
        role,
        hash: sha(secret),
        expiresAt: new Date(Date.parse(at) + expiresInDays * 86_400_000).toISOString(),
        createdBy,
        createdAt: at,
        usedAt: null,
        revokedAt: null,
      };
      await db.insert(invitations).values(row).run();
      return { invitation: rowInvitation(row), token: `${id}.${secret}` };
    },
    async listInvitations(workspaceId) {
      return (await db.select().from(invitations).where(eq(invitations.workspaceId, workspaceId)).orderBy(asc(invitations.createdAt)).all()).map(rowInvitation);
    },
    async revokeInvitation(workspaceId, id, at) {
      const result = await db
        .update(invitations)
        .set({ revokedAt: at })
        .where(and(eq(invitations.id, id), eq(invitations.workspaceId, workspaceId), isNull(invitations.usedAt), isNull(invitations.revokedAt)))
        .run();
      return result.changes > 0;
    },
    async acceptInvitation(token, user, at) {
      const [id = "", secret = ""] = token.split(".");
      const row = await db.select().from(invitations).where(eq(invitations.id, id)).get();
      const problem = invitationProblem(row, secret, at);
      if (!row || problem) return { ok: false, reason: problem ?? "invalid" };
      if (!user.email || user.email.toLowerCase() !== row.email) return { ok: false, reason: "email" };
      // Mark it used first, only if nobody else did: a link works once.
      const claimed = (await db.update(invitations).set({ usedAt: at }).where(and(eq(invitations.id, id), isNull(invitations.usedAt))).run()).changes > 0;
      if (!claimed) return { ok: false, reason: "used" };
      const workspace = await store.getWorkspace(row.workspaceId);
      if (!workspace) return { ok: false, reason: "invalid" };
      // Someone who is already a member keeps the higher of the two roles.
      const current = await store.roleIn(user.id, row.workspaceId);
      const invited = row.role as Role;
      const role = current && ROLES.indexOf(current) < ROLES.indexOf(invited) ? current : invited;
      await store.setMember(row.workspaceId, user.id, role, at);
      return { ok: true, workspace, role };
    },

    async countUsers() {
      return (await db.select({ n: sql<number>`count(*)` }).from(users).get())?.n ?? 0;
    },
    async localCredentials(email) {
      const row = await db
        .select()
        .from(users)
        .where(and(eq(users.email, email.trim().toLowerCase()), isNotNull(users.passwordHash)))
        .get();
      return row ? { user: rowUser(row), passwordHash: row.passwordHash!, twoFactor: readTwoFactor(enc, row.totp, row.id) } : null;
    },
    async setTwoFactor(userId, value, endSessionsAt) {
      const ended = endSessionsAt === undefined ? {} : { sessionsValidAfter: Date.parse(endSessionsAt) };
      await db.update(users).set({ totp: value ? storedTwoFactor(enc, value, userId) : null, ...ended }).where(eq(users.id, userId)).run();
    },
    async swapTwoFactor(userId, expected, next) {
      // A sealed value differs each time it is written: compare it opened, then replace exactly the text that was read.
      const row = await db.select({ totp: users.totp }).from(users).where(eq(users.id, userId)).get();
      if (!row?.totp || !sameTwoFactor(readTwoFactor(enc, row.totp, userId), expected)) return false;
      const done = await db.update(users).set({ totp: storedTwoFactor(enc, next, userId) }).where(and(eq(users.id, userId), eq(users.totp, row.totp))).run();
      return done.changes > 0;
    },
    async setPassword(userId, passwordHash, endSessionsAt) {
      const ended = endSessionsAt === null ? {} : { sessionsValidAfter: Date.parse(endSessionsAt), resetExpiresAt: null };
      await db.transaction((tx) => {
        tx.update(users).set({ passwordHash, ...ended }).where(eq(users.id, userId)).run();
        // A new password also ends the API tokens this person made (audit S20c).
        if (endSessionsAt !== null) revokeTokensOf(userId, null, endSessionsAt, tx);
      });
    },
    async createFirstOwner({ email, name, passwordHash }, at) {
      return db.transaction(
        (tx) => {
          if ((tx.select({ n: sql<number>`count(*)` }).from(users).get()?.n ?? 0) > 0) return null;
          return insertLocal(tx, { email: email.trim().toLowerCase(), name, passwordHash, siteRole: "owner" }, at);
        },
        { behavior: "immediate" },
      );
    },
    async registerFromInvitation(token, { name, passwordHash, refusedEmail }, at) {
      const [id = "", secret = ""] = token.split(".");
      return db.transaction(
        (tx): RegisterResult => {
          const row = tx.select().from(invitations).where(eq(invitations.id, id)).get();
          const problem = invitationProblem(row, secret, at);
          if (!row || problem) return { ok: false, reason: problem ?? "invalid" };
          const workspace = tx.select().from(workspaces).where(eq(workspaces.id, row.workspaceId)).get();
          if (!workspace) return { ok: false, reason: "invalid" };
          const taken = tx.select({ id: users.id }).from(users).where(and(eq(users.email, row.email), isNotNull(users.passwordHash))).get();
          if (taken) return { ok: false, reason: "exists" };
          if (refusedEmail === row.email) return { ok: false, reason: "weak" };
          const user = insertLocal(tx, { email: row.email, name, passwordHash, siteRole: null }, at);
          const role = row.role as Role;
          tx.insert(memberships).values({ userId: user.id, workspaceId: workspace.id, role, createdAt: at }).run();
          tx.update(invitations).set({ usedAt: at }).where(eq(invitations.id, id)).run();
          return { ok: true, user, workspace, role };
        },
        { behavior: "immediate" },
      );
    },
    async createPasswordReset(userId, at) {
      const row = await db.select().from(users).where(and(eq(users.id, userId), isNotNull(users.passwordHash))).get();
      if (!row) return null;
      const secret = randomBytes(32).toString("base64url");
      const expiresAt = new Date(Date.parse(at) + 86_400_000).toISOString();
      await db.update(users).set({ resetHash: sha(secret), resetExpiresAt: expiresAt }).where(eq(users.id, userId)).run();
      return { token: `${userId}.${secret}`, email: row.email!, expiresAt };
    },
    async usePasswordReset(token, passwordHash, at, refuse) {
      const [userId = "", secret = ""] = token.split(".");
      return db.transaction(
        (tx): ResetResult => {
          const row = tx.select().from(users).where(eq(users.id, userId)).get();
          if (!row?.resetHash || !sameHash(secret, row.resetHash)) return { ok: false, reason: "invalid" };
          if (!row.resetExpiresAt || Date.parse(row.resetExpiresAt) <= Date.parse(at)) return { ok: false, reason: "gone" };
          if (row.disabled) return { ok: false, reason: "disabled" };
          const problem = refuse?.(row.email ?? "");
          if (problem) return { ok: false, reason: "refused", problem };
          const patch = { passwordHash, sessionsValidAfter: Date.parse(at), resetExpiresAt: null };
          tx.update(users).set(patch).where(eq(users.id, userId)).run();
          revokeTokensOf(userId, null, at, tx);
          return { ok: true, user: rowUser({ ...row, ...patch }) };
        },
        { behavior: "immediate" },
      );
    },
  };
  return store;
}

// ── What `userAuth` tells the routes ──

const get = (c: Context, key: string) => (c as unknown as { get(key: string): unknown }).get(key);
const set = (c: Context, key: string, value: unknown) => (c as unknown as { set(key: string, value: unknown): void }).set(key, value);
/** The signed-in user of this request, when `userAuth` (or a user's token) allowed it. */
export const userOf = (c: Context) => get(c, "kvestoUser") as User | undefined;
/** The workspace the request works in: the survey's, the one the client named, or the token's. */
export const workspaceOf = (c: Context) => get(c, "kvestoWorkspace") as string | undefined;
/** The requester's role for this request (in the workspace), used to cap what a new token may do. */
export const roleOf = (c: Context) => get(c, "kvestoRole") as Role | undefined;
/** Used by `tokenAuth` for the tokens of users. */
export function setRequestScope(c: Context, scope: { user: User; workspaceId: string | null; role: Role }): void {
  set(c, "kvestoUser", scope.user);
  if (scope.workspaceId) set(c, "kvestoWorkspace", scope.workspaceId);
  set(c, "kvestoRole", scope.role);
}

/** Every signed-in user may do these; the routes only show them what is theirs. */
const SIGNED_IN_ACTIONS = new Set(["workspace:list", "workspace:create"]);

export interface UserAuthOptions {
  store: WorkspaceStore;
  /** The `sessionSecret` of `oidcLogin`: its session cookie says who signed in. */
  sessionSecret: string;
  /** Origins (besides the server's own) whose pages may write with the session. */
  trustedOrigins?: string[];
  /**
   * A workspace new users join, with the role their sign-in gave (`oidcLogin`'s `role` hook is the initial role). Only
   * the first sign-in, which creates the user, joins: someone removed from it later is not added again, and people
   * who existed before this was set (and local accounts, which sign-in never creates) are added by an owner.
   */
  joinWorkspace?: string;
  /**
   * The role of a provider's session, worked out again on each request from the claims the session keeps (`sub`,
   * `email`, `name`): pass `oidcLogin`'s `role` hook when it reads only those. Then a change to who is an admin
   * applies at once, and null refuses the person. Without it the role from sign-in holds for the session's length.
   */
  role?: (claims: Record<string, unknown>) => Role | null | Promise<Role | null>;
}

/**
 * An `authorize` for people signed in with `oidcLogin`. The user is created on first sign-in. For a survey in a
 * workspace the role is the user's membership there (or their share of the survey); anything else, including
 * surveys with no workspace, keeps the role the sign-in gave (or, with `role`, the role now). A disabled user, or one removed from a workspace,
 * is refused on the next request, so their sessions end at once.
 */
export function userAuth(options: UserAuthOptions): Authorize {
  const { store } = options;
  return async (c, { action, surveyId }) => {
    if (RESPONDENT_ACTIONS.includes(action)) return true;
    const session = sessionOf(c, options.sessionSecret);
    if (!session) return c.json({ error: "Please sign in" }, 401);
    if (!sameOriginWrite(c, options.trustedOrigins)) return c.json({ error: "Cross-site request refused" }, 403);
    const at = new Date().toISOString();
    // A local account must already exist: its sign-in never creates one.
    const local = session.sub.startsWith(LOCAL_SUBJECT);
    if (local && !(await store.getUser(session.sub.slice(LOCAL_SUBJECT.length)))?.local) return c.json({ error: "Please sign in" }, 401);
    const { created, ...user } = await store.signIn({ subject: session.sub, ...(session.email ? { email: session.email } : {}), ...(session.name ? { name: session.name } : {}) }, at);
    setActor(c, `user:${user.id}`);
    if (user.disabled) return c.json({ error: "This account is disabled" }, 403);
    // Ending sessions at time T covers those issued in that same millisecond: a sign-in just before the end must not
    // outlive it. The session the ending request starts itself is dated T + 1 (`issueSession`'s `endedAt`).
    if (user.sessionsValidAfter !== null && (session.iat ?? 0) <= user.sessionsValidAfter) return c.json({ error: "Please sign in again" }, 401);
    set(c, "kvestoUser", user);
    // The role for what belongs to no workspace: a local account's own, kept here; otherwise the `role` hook's answer
    // now, or what the sign-in said.
    const siteRole = local ? user.siteRole : options.role ? await options.role({ sub: session.sub, email: session.email, name: session.name }) : session.role;
    if (!local && !siteRole) return c.json({ error: "This account has no access" }, 403);
    // Only the sign-in that made the person joins them: a member an owner removed later stays removed, on every
    // server and after a restart (audit S24).
    if (created && siteRole && options.joinWorkspace && (await store.getWorkspace(options.joinWorkspace))) {
      await store.setMember(options.joinWorkspace, user.id, siteRole, at);
    }
    if (SIGNED_IN_ACTIONS.has(action)) return true;
    // Managing users and reading the server's audit log are for site administrators: the global role, never a
    // workspace role.
    if (SITE_ACTIONS.has(action)) return !!siteRole && ROLE_ACTIONS[siteRole].includes(action);

    const hint = c.req.param("workspaceId") ?? c.req.header("x-kvesto-workspace") ?? c.req.query("workspace");
    let role: Role | null;
    const owner = surveyId ? await store.surveyOwner(surveyId) : null;
    if (owner?.workspaceId) {
      role = (await store.roleIn(user.id, owner.workspaceId)) ?? (await store.shareRole(surveyId!, user.id));
      set(c, "kvestoWorkspace", owner.workspaceId);
    } else if (hint && (!surveyId || owner === null)) {
      // A request inside a workspace, or one that would create a survey in it.
      role = await store.roleIn(user.id, hint);
      set(c, "kvestoWorkspace", hint);
    } else if (!siteRole && action === "survey:list" && c.req.path.endsWith("/surveys")) {
      return true; // the list shows such a person only the surveys of their workspaces
    } else {
      role = siteRole; // no workspace
    }
    if (!role) return c.json({ error: "You are not a member of this workspace" }, 403);
    set(c, "kvestoRole", role);
    return ROLE_ACTIONS[role].includes(action);
  };
}

/** Whether a role may do everything another role may: its actions contain the other's. */
export const roleCovers = (role: Role, other: Role) => ROLE_ACTIONS[other].every((a) => ROLE_ACTIONS[role].includes(a));
