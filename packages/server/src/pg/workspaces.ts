/**
 * Users and workspaces (M85): people who signed in, the workspaces they belong to with a role in each, per-survey
 * sharing, and invitations. `userAuth` is an `authorize` that takes the role for a request from the membership in
 * the survey's workspace, not from a claim; `workspaceStore` keeps it all in the Drizzle database.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { Context } from "hono";
import { setActor } from "../audit.js";
import { RESPONDENT_ACTIONS, type Authorize } from "../auth.js";
import { LOCAL_SUBJECT, sameOriginWrite, sessionOf } from "../oidc.js";
import type { PgDb } from "./db.js";
import { apiTokens, invitations, memberships, surveyShares, surveys, users, workspaces } from "./schema.js";
import { ROLE_ACTIONS, ROLES, SITE_ACTIONS, type Role } from "../tokens.js";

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
}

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

export type ResetResult = { ok: true; user: User } | { ok: false; reason: "invalid" | "gone" | "disabled" };

/** Accounts with a password kept by this server (M85). Emails are compared in lower case. */
export interface LocalAccountStore {
  countUsers(): Promise<number>;
  localCredentials(email: string): Promise<{ user: User; passwordHash: string } | null>;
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
  usePasswordReset(token: string, passwordHash: string, at: string): Promise<ResetResult>;
}

export interface WorkspaceStore {
  /** The user for a sign-in: created the first time, and its name, email and last seen time updated. */
  signIn(input: { subject: string; email?: string; name?: string }, at: string): Promise<User>;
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
const rowUser = ({ passwordHash, siteRole, resetHash: _h, resetExpiresAt: _e, ...r }: typeof users.$inferSelect): User => ({
  ...r,
  local: passwordHash !== null,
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
const noAccount = { passwordHash: null, siteRole: null, sessionsValidAfter: null, resetHash: null, resetExpiresAt: null };
const rowInvitation = (r: typeof invitations.$inferSelect): Invitation => {
  const { hash: _h, ...rest } = r;
  return { ...rest, role: r.role as Role };
};

/** The store for the Drizzle database. */
export function workspaceStore(db: PgDb): WorkspaceStore & LocalAccountStore {
  const insertLocal = async (tx: Pick<PgDb, "insert">, input: { email: string; name: string | null; passwordHash: string; siteRole: Role | null }, at: string): Promise<User> => {
    const id = `usr_${randomUUID()}`;
    const row = { ...noAccount, ...input, id, subject: `${LOCAL_SUBJECT}${id}`, createdAt: at, lastSeenAt: at, disabled: false };
    await tx.insert(users).values(row);
    return rowUser(row);
  };
  /** Holds a lock named `key` until the transaction ends, so the checks that follow can't race another transaction's. */
  const lock = (tx: Pick<PgDb, "execute">, key: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtext(${key}))`);
  const revokeTokensOf = (userId: string, workspaceId: string | null, at: string) =>
    db
      .update(apiTokens)
      .set({ revokedAt: at })
      .where(and(eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt), workspaceId ? eq(apiTokens.workspaceId, workspaceId) : undefined))
      ;

  const ownersOf = async (tx: Pick<PgDb, "select">, workspaceId: string) =>
    (
      await tx
        .select({ n: sql<number>`count(*)`.mapWith(Number) })
        .from(memberships)
        .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.role, "owner")))
    )[0];

  const store: WorkspaceStore & LocalAccountStore = {
    async signIn({ subject, email, name }, at) {
      const found = (await db.select().from(users).where(eq(users.subject, subject)))[0];
      if (found) {
        // Last seen is updated once a minute, not on every request.
        const patch = {
          ...(email && email !== found.email ? { email } : {}),
          ...(name && name !== found.name ? { name } : {}),
          ...(Date.parse(at) - Date.parse(found.lastSeenAt) > 60_000 ? { lastSeenAt: at } : {}),
        };
        if (Object.keys(patch).length) await db.update(users).set(patch).where(eq(users.id, found.id));
        return rowUser({ ...found, ...patch });
      }
      const row = { ...noAccount, id: `usr_${randomUUID()}`, subject, email: email ?? null, name: name ?? null, createdAt: at, lastSeenAt: at, disabled: false };
      if ((await db.insert(users).values(row).onConflictDoNothing({ target: users.subject }).returning({ id: users.id })).length) return rowUser(row);
      // A first sign-in on two requests at once: the other one made the user.
      return rowUser((await db.select().from(users).where(eq(users.subject, subject)))[0]!);
    },
    async getUser(id) {
      const row = (await db.select().from(users).where(eq(users.id, id)))[0];
      return row ? rowUser(row) : null;
    },
    async listUsers() {
      return (await db.select().from(users).orderBy(asc(users.createdAt))).map(rowUser);
    },
    async setDisabled(id, disabled, at) {
      // Disabling also ends the sessions for good: enabling the account again doesn't bring them back.
      const patch = { disabled, ...(disabled ? { sessionsValidAfter: Date.parse(at) } : {}) };
      const changed = (await db.update(users).set(patch).where(eq(users.id, id)).returning({ id: users.id })).length > 0;
      if (changed && disabled) await revokeTokensOf(id, null, at);
      return changed;
    },
    async createWorkspace({ name, slug }, ownerId, at) {
      // The workspace and its owner in one transaction, the slug locked: the check can't race another server's.
      return db.transaction(async (tx) => {
        await lock(tx, `workspace-slug:${slug}`);
        if ((await tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.slug, slug)))[0]) return null;
        const workspace = { id: `ws_${randomUUID()}`, name, slug, createdAt: at };
        await tx.insert(workspaces).values(workspace);
        await tx.insert(memberships).values({ userId: ownerId, workspaceId: workspace.id, role: "owner", createdAt: at });
        return workspace;
      });
    },
    async getWorkspace(id) {
      return ((await db.select().from(workspaces).where(eq(workspaces.id, id)))[0]) ?? null;
    },
    async listWorkspaces(userId) {
      const rows = await db
        .select({ workspace: workspaces, role: memberships.role })
        .from(memberships)
        .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
        .where(eq(memberships.userId, userId))
        .orderBy(asc(workspaces.name))
        ;
      return rows.map((r) => ({ workspace: r.workspace, role: r.role as Role }));
    },
    async roleIn(userId, workspaceId) {
      const row = (await db
        .select({ role: memberships.role })
        .from(memberships)
        .where(and(eq(memberships.userId, userId), eq(memberships.workspaceId, workspaceId)))
        )[0];
      return row && isRole(row.role) ? row.role : null;
    },
    async listMembers(workspaceId) {
      const rows = await db
        .select({ user: users, role: memberships.role })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(eq(memberships.workspaceId, workspaceId))
        .orderBy(asc(memberships.createdAt))
        ;
      return rows.map((r) => ({ user: rowUser(r.user), role: r.role as Role }));
    },
    async setMember(workspaceId, userId, role, at) {
      return db.transaction(async (tx) => {
        await lock(tx, `members:${workspaceId}`);
        const current = (
          await tx
            .select({ role: memberships.role })
            .from(memberships)
            .where(and(eq(memberships.userId, userId), eq(memberships.workspaceId, workspaceId)))
        )[0];
        if (current?.role === "owner" && role !== "owner" && ((await ownersOf(tx, workspaceId))?.n ?? 0) <= 1) return false;
        if (current) await tx.update(memberships).set({ role }).where(and(eq(memberships.userId, userId), eq(memberships.workspaceId, workspaceId)));
        else await tx.insert(memberships).values({ userId, workspaceId, role, createdAt: at });
        return true;
      });
    },
    async removeMember(workspaceId, userId, at) {
      const removed = await db.transaction(async (tx) => {
        await lock(tx, `members:${workspaceId}`);
        const current = (
          await tx
            .select({ role: memberships.role })
            .from(memberships)
            .where(and(eq(memberships.userId, userId), eq(memberships.workspaceId, workspaceId)))
        )[0];
        if (!current) return false;
        if (current.role === "owner" && ((await ownersOf(tx, workspaceId))?.n ?? 0) <= 1) return false;
        await tx.delete(memberships).where(and(eq(memberships.userId, userId), eq(memberships.workspaceId, workspaceId)));
        return true;
      });
      if (removed) await revokeTokensOf(userId, workspaceId, at);
      return removed;
    },
    async shareSurvey(surveyId, userId, role) {
      if (role === null) await db.delete(surveyShares).where(and(eq(surveyShares.surveyId, surveyId), eq(surveyShares.userId, userId)));
      else
        await db
          .insert(surveyShares)
          .values({ surveyId, userId, role })
          .onConflictDoUpdate({ target: [surveyShares.surveyId, surveyShares.userId], set: { role } })
          ;
    },
    async shareRole(surveyId, userId) {
      const row = (await db
        .select({ role: surveyShares.role })
        .from(surveyShares)
        .where(and(eq(surveyShares.surveyId, surveyId), eq(surveyShares.userId, userId)))
        )[0];
      return row && isRole(row.role) ? row.role : null;
    },
    async surveyOwner(surveyId) {
      const row = (await db.select({ workspaceId: surveys.workspaceId, createdBy: surveys.createdBy }).from(surveys).where(eq(surveys.id, surveyId)))[0];
      return row ?? null;
    },
    async assignSurvey(surveyId, workspaceId, createdBy) {
      await db.update(surveys).set({ workspaceId, createdBy }).where(eq(surveys.id, surveyId));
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
      await db.insert(invitations).values(row);
      return { invitation: rowInvitation(row), token: `${id}.${secret}` };
    },
    async listInvitations(workspaceId) {
      return (await db.select().from(invitations).where(eq(invitations.workspaceId, workspaceId)).orderBy(asc(invitations.createdAt))).map(rowInvitation);
    },
    async revokeInvitation(workspaceId, id, at) {
      const result = await db
        .update(invitations)
        .set({ revokedAt: at })
        .where(and(eq(invitations.id, id), eq(invitations.workspaceId, workspaceId), isNull(invitations.usedAt), isNull(invitations.revokedAt)))
        .returning({ id: invitations.id });
      return result.length > 0;
    },
    async acceptInvitation(token, user, at) {
      const [id = "", secret = ""] = token.split(".");
      const row = (await db.select().from(invitations).where(eq(invitations.id, id)))[0];
      const problem = invitationProblem(row, secret, at);
      if (!row || problem) return { ok: false, reason: problem ?? "invalid" };
      if (!user.email || user.email.toLowerCase() !== row.email) return { ok: false, reason: "email" };
      // Mark it used first, only if nobody else did: a link works once.
      const claimed = (await db.update(invitations).set({ usedAt: at }).where(and(eq(invitations.id, id), isNull(invitations.usedAt))).returning({ id: invitations.id })).length > 0;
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
      return ((await db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(users))[0])?.n ?? 0;
    },
    async localCredentials(email) {
      const row = (await db
        .select()
        .from(users)
        .where(and(eq(users.email, email.trim().toLowerCase()), isNotNull(users.passwordHash)))
        )[0];
      return row ? { user: rowUser(row), passwordHash: row.passwordHash! } : null;
    },
    async setPassword(userId, passwordHash, endSessionsAt) {
      const ended = endSessionsAt === null ? {} : { sessionsValidAfter: Date.parse(endSessionsAt), resetExpiresAt: null };
      await db.update(users).set({ passwordHash, ...ended }).where(eq(users.id, userId));
    },
    async createFirstOwner({ email, name, passwordHash }, at) {
      return db.transaction(async (tx) => {
        await lock(tx, "first-owner");
        if (((await tx.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(users))[0]?.n ?? 0) > 0) return null;
        return insertLocal(tx, { email: email.trim().toLowerCase(), name, passwordHash, siteRole: "owner" }, at);
      });
    },
    async registerFromInvitation(token, { name, passwordHash, refusedEmail }, at) {
      const [id = "", secret = ""] = token.split(".");
      return db.transaction(async (tx): Promise<RegisterResult> => {
        const row = (await tx.select().from(invitations).where(eq(invitations.id, id)).for("update"))[0];
        const problem = invitationProblem(row, secret, at);
        if (!row || problem) return { ok: false, reason: problem ?? "invalid" };
        const workspace = (await tx.select().from(workspaces).where(eq(workspaces.id, row.workspaceId)))[0];
        if (!workspace) return { ok: false, reason: "invalid" };
        // Two invitations for one address can't both make an account.
        await lock(tx, `email:${row.email}`);
        const taken = (await tx.select({ id: users.id }).from(users).where(and(eq(users.email, row.email), isNotNull(users.passwordHash))))[0];
        if (taken) return { ok: false, reason: "exists" };
        if (refusedEmail === row.email) return { ok: false, reason: "weak" };
        const user = await insertLocal(tx, { email: row.email, name, passwordHash, siteRole: null }, at);
        const role = row.role as Role;
        await tx.insert(memberships).values({ userId: user.id, workspaceId: workspace.id, role, createdAt: at });
        await tx.update(invitations).set({ usedAt: at }).where(eq(invitations.id, id));
        return { ok: true, user, workspace, role };
      });
    },
    async createPasswordReset(userId, at) {
      const row = (await db.select().from(users).where(and(eq(users.id, userId), isNotNull(users.passwordHash))))[0];
      if (!row) return null;
      const secret = randomBytes(32).toString("base64url");
      const expiresAt = new Date(Date.parse(at) + 86_400_000).toISOString();
      await db.update(users).set({ resetHash: sha(secret), resetExpiresAt: expiresAt }).where(eq(users.id, userId));
      return { token: `${userId}.${secret}`, email: row.email!, expiresAt };
    },
    async usePasswordReset(token, passwordHash, at) {
      const [userId = "", secret = ""] = token.split(".");
      return db.transaction(async (tx): Promise<ResetResult> => {
        const row = (await tx.select().from(users).where(eq(users.id, userId)).for("update"))[0];
        if (!row?.resetHash || !sameHash(secret, row.resetHash)) return { ok: false, reason: "invalid" };
        if (!row.resetExpiresAt || Date.parse(row.resetExpiresAt) <= Date.parse(at)) return { ok: false, reason: "gone" };
        if (row.disabled) return { ok: false, reason: "disabled" };
        const patch = { passwordHash, sessionsValidAfter: Date.parse(at), resetExpiresAt: null };
        await tx.update(users).set(patch).where(eq(users.id, userId));
        return { ok: true, user: rowUser({ ...row, ...patch }) };
      });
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
  /** A workspace new users join, with the role their sign-in gave (`oidcLogin`'s `role` hook is the initial role). */
  joinWorkspace?: string;
}

/**
 * An `authorize` for people signed in with `oidcLogin`. The user is created on first sign-in. For a survey in a
 * workspace the role is the user's membership there (or their share of the survey); anything else, including
 * surveys with no workspace, keeps the role the sign-in gave. A disabled user, or one removed from a workspace,
 * is refused on the next request, so their sessions end at once.
 */
export function userAuth(options: UserAuthOptions): Authorize {
  const { store } = options;
  const joined = new Set<string>();
  return async (c, { action, surveyId }) => {
    if (RESPONDENT_ACTIONS.includes(action)) return true;
    const session = sessionOf(c, options.sessionSecret);
    if (!session) return c.json({ error: "Please sign in" }, 401);
    if (!sameOriginWrite(c, options.trustedOrigins)) return c.json({ error: "Cross-site request refused" }, 403);
    const at = new Date().toISOString();
    // A local account must already exist: its sign-in never creates one.
    const local = session.sub.startsWith(LOCAL_SUBJECT);
    if (local && !(await store.getUser(session.sub.slice(LOCAL_SUBJECT.length)))?.local) return c.json({ error: "Please sign in" }, 401);
    const user = await store.signIn({ subject: session.sub, ...(session.email ? { email: session.email } : {}), ...(session.name ? { name: session.name } : {}) }, at);
    setActor(c, `user:${user.id}`);
    if (user.disabled) return c.json({ error: "This account is disabled" }, 403);
    // Ending sessions at time T covers those issued in that same millisecond: a sign-in just before the end must not
    // outlive it. The session the ending request starts itself is dated T + 1 (`issueSession`'s `endedAt`).
    if (user.sessionsValidAfter !== null && (session.iat ?? 0) <= user.sessionsValidAfter) return c.json({ error: "Please sign in again" }, 401);
    set(c, "kvestoUser", user);
    // The role for what belongs to no workspace: a local account's own, kept here; otherwise what the sign-in said.
    const siteRole = local ? user.siteRole : session.role;
    if (siteRole && options.joinWorkspace && !joined.has(user.id)) {
      if (!(await store.roleIn(user.id, options.joinWorkspace)) && (await store.getWorkspace(options.joinWorkspace))) {
        await store.setMember(options.joinWorkspace, user.id, siteRole, at);
      }
      joined.add(user.id);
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
