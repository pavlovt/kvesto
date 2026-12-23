/**
 * Users, workspaces, invitations and local accounts on Postgres and MySQL (M68): `sharedWorkspaceStore` for a database
 * from `createPostgresDb` or `createMysqlDb`, with its tables (see `./repository.ts`). The types and `userAuth` are the
 * ones of `../workspaces.js`.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { LOCAL_SUBJECT } from "../oidc.js";
import { ROLES, type Role } from "../tokens.js";
import { readTwoFactor, sameTwoFactor, storedTwoFactor } from "../workspaces.js";
import type { Encryption } from "../encryption.js";
import type {
  Invitation,
  LocalAccountStore,
  RegisterResult,
  ResetResult,
  User,
  WorkspaceStore,
} from "../workspaces.js";
import type { PgDb } from "../pg/db.js";
import type { Dialect, PgTables, Tx } from "./dialect.js";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const isRole = (r: string): r is Role => (ROLES as readonly string[]).includes(r);

// The password and reset hashes never leave the store.
const rowUser = ({ passwordHash, siteRole, totp, resetHash: _h, resetExpiresAt: _e, localEmail: _l, ...r }: Omit<PgTables["users"]["$inferSelect"], "localEmail"> & { localEmail?: string | null }): User => ({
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
const invitationProblem = (row: PgTables["invitations"]["$inferSelect"] | undefined, secret: string, at: string) =>
  !row || !sameHash(secret, row.hash) ? "invalid" : row.revokedAt ? "revoked" : row.usedAt ? "used" : Date.parse(row.expiresAt) <= Date.parse(at) ? "expired" : null;
const noAccount = { passwordHash: null, siteRole: null, sessionsValidAfter: null, resetHash: null, resetExpiresAt: null, totp: null };
const rowInvitation = (r: PgTables["invitations"]["$inferSelect"]): Invitation => {
  const { hash: _h, ...rest } = r;
  return { ...rest, role: r.role as Role };
};

/** The store for the Drizzle database. With `enc`, the second factors are sealed. */
export function sharedWorkspaceStore(db: PgDb, t: PgTables, d: Dialect, enc: Encryption | null = null): WorkspaceStore & LocalAccountStore {
  const { apiTokens, invitations, memberships, surveyShares, surveys, users, workspaces } = t;
  const insertLocal = async (tx: Pick<PgDb, "insert">, input: { email: string; name: string | null; passwordHash: string; siteRole: Role | null }, at: string): Promise<User> => {
    const id = `usr_${randomUUID()}`;
    const row = { ...noAccount, ...input, id, subject: `${LOCAL_SUBJECT}${id}`, createdAt: at, lastSeenAt: at, disabled: false };
    await tx.insert(users).values(row);
    return rowUser(row);
  };
  /** Holds a lock named `key` until the transaction ends, so the checks that follow can't race another transaction's. */
  const lock = (tx: Tx, key: string) => d.lock(tx, key);
  const revokeTokensOf = (userId: string, workspaceId: string | null, at: string, from: Pick<PgDb, "update"> = db) =>
    from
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
        return { ...rowUser({ ...found, ...patch }), created: false };
      }
      const row = { ...noAccount, id: `usr_${randomUUID()}`, subject, email: email ?? null, name: name ?? null, createdAt: at, lastSeenAt: at, disabled: false };
      if (await d.insertNew(db.insert(users).values(row), users.subject, users.id)) return { ...rowUser(row), created: true };
      // A first sign-in on two requests at once: the other one made the user.
      const made = (await db.select().from(users).where(eq(users.subject, subject)))[0];
      if (!made) throw new Error("[kvesto] the user just stored is gone");
      return { ...rowUser(made), created: false };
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
      const changed = (await d.changed(db.update(users).set(patch).where(eq(users.id, id)), users.id)) > 0;
      if (changed && disabled) await revokeTokensOf(id, null, at);
      return changed;
    },
    async createWorkspace({ name, slug }, ownerId, at) {
      // The workspace and its owner in one transaction, the slug locked: the check can't race another server's.
      return d.transaction(db, async (tx) => {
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
      return d.transaction(db, async (tx) => {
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
      const removed = await d.transaction(db, async (tx) => {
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
        // Their shares of its surveys go too: without the membership a share would still let them in.
        const theirs = tx.select({ id: surveys.id }).from(surveys).where(eq(surveys.workspaceId, workspaceId));
        await tx.delete(surveyShares).where(and(eq(surveyShares.userId, userId), inArray(surveyShares.surveyId, theirs)));
        return true;
      });
      if (removed) await revokeTokensOf(userId, workspaceId, at);
      return removed;
    },
    async shareSurvey(surveyId, userId, role) {
      if (role === null) await db.delete(surveyShares).where(and(eq(surveyShares.surveyId, surveyId), eq(surveyShares.userId, userId)));
      else await d.upsert(db.insert(surveyShares).values({ surveyId, userId, role }), [surveyShares.surveyId, surveyShares.userId], { role });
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
      return (await d.changed(db.update(invitations).set({ revokedAt: at })
        .where(and(eq(invitations.id, id), eq(invitations.workspaceId, workspaceId), isNull(invitations.usedAt), isNull(invitations.revokedAt))), invitations.id)) > 0;
    },
    async acceptInvitation(token, user, at) {
      const [id = "", secret = ""] = token.split(".");
      const row = (await db.select().from(invitations).where(eq(invitations.id, id)))[0];
      const problem = invitationProblem(row, secret, at);
      if (!row || problem) return { ok: false, reason: problem ?? "invalid" };
      if (!user.email || user.email.toLowerCase() !== row.email) return { ok: false, reason: "email" };
      // Mark it used first, only if nobody else did: a link works once.
      const claimed = (await d.changed(db.update(invitations).set({ usedAt: at }).where(and(eq(invitations.id, id), isNull(invitations.usedAt))), invitations.id)) > 0;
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
      return row ? { user: rowUser(row), passwordHash: row.passwordHash!, twoFactor: readTwoFactor(enc, row.totp, row.id) } : null;
    },
    async setTwoFactor(userId, value, endSessionsAt) {
      const ended = endSessionsAt === undefined ? {} : { sessionsValidAfter: Date.parse(endSessionsAt) };
      await db.update(users).set({ totp: value ? storedTwoFactor(enc, value, userId) : null, ...ended }).where(eq(users.id, userId));
    },
    async swapTwoFactor(userId, expected, next) {
      const found = await d.transaction(db, async (tx) => {
        const row = (await tx.select({ totp: users.totp }).from(users).where(eq(users.id, userId)).for("update"))[0];
        // A sealed value differs each time it is written: compare it opened.
        if (!row?.totp || !sameTwoFactor(readTwoFactor(enc, row.totp, userId), expected)) return false;
        await tx.update(users).set({ totp: storedTwoFactor(enc, next, userId) }).where(eq(users.id, userId));
        return true;
      });
      return found;
    },
    async setPassword(userId, passwordHash, endSessionsAt) {
      const ended = endSessionsAt === null ? {} : { sessionsValidAfter: Date.parse(endSessionsAt), resetExpiresAt: null };
      if (endSessionsAt === null) {
        await db.update(users).set({ passwordHash }).where(eq(users.id, userId));
        return;
      }
      await d.transaction(db, async (tx) => {
        await tx.update(users).set({ passwordHash, ...ended }).where(eq(users.id, userId));
        // A new password also ends the API tokens this person made (audit S20c).
        await revokeTokensOf(userId, null, endSessionsAt, tx);
      });
    },
    async createFirstOwner({ email, name, passwordHash }, at) {
      return d.transaction(db, async (tx) => {
        await lock(tx, "first-owner");
        if (((await tx.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(users))[0]?.n ?? 0) > 0) return null;
        return insertLocal(tx, { email: email.trim().toLowerCase(), name, passwordHash, siteRole: "owner" }, at);
      });
    },
    async registerFromInvitation(token, { name, passwordHash, refusedEmail }, at) {
      const [id = "", secret = ""] = token.split(".");
      return d.transaction(db, async (tx): Promise<RegisterResult> => {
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
    async usePasswordReset(token, passwordHash, at, refuse) {
      const [userId = "", secret = ""] = token.split(".");
      return d.transaction(db, async (tx): Promise<ResetResult> => {
        const row = (await tx.select().from(users).where(eq(users.id, userId)).for("update"))[0];
        if (!row?.resetHash || !sameHash(secret, row.resetHash)) return { ok: false, reason: "invalid" };
        if (!row.resetExpiresAt || Date.parse(row.resetExpiresAt) <= Date.parse(at)) return { ok: false, reason: "gone" };
        if (row.disabled) return { ok: false, reason: "disabled" };
        const problem = refuse?.(row.email ?? "");
        if (problem) return { ok: false, reason: "refused", problem };
        const patch = { passwordHash, sessionsValidAfter: Date.parse(at), resetExpiresAt: null };
        await tx.update(users).set(patch).where(eq(users.id, userId));
        await revokeTokensOf(userId, null, at, tx);
        return { ok: true, user: rowUser({ ...row, ...patch }) };
      });
    },
  };
  return store;
}
