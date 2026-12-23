/**
 * Roles and scoped API tokens. A token has a name, a role (or a list of
 * actions), optionally a list of surveys, and an expiry. Only its hash is
 * stored; the token itself is shown once, when it is created.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Context } from "hono";
import { KVESTO_ACTIONS, RESPONDENT_ACTIONS, type Authorize, type KvestoAction } from "./auth.js";
import { setActor } from "./audit.js";
import { roleCovers, setRequestScope, type User, type WorkspaceStore } from "./workspaces.js";

export type Role = "owner" | "editor" | "analyst" | "viewer";
export const ROLES: readonly Role[] = ["owner", "editor", "analyst", "viewer"];

/** What each role may do. Respondent actions are public unless `tokenAuth` is told otherwise. */
export const ROLE_ACTIONS: Record<Role, readonly KvestoAction[]> = {
  owner: KVESTO_ACTIONS,
  editor: ["survey:list", "survey:read", "survey:write", "response:read", "file:read", "file:upload", "webhook:manage", "report:manage", "response:review", "response:edit"],
  analyst: ["survey:list", "survey:read", "response:read", "response:read-pii", "file:read", "report:manage", "response:review"],
  viewer: ["survey:list", "survey:read", "response:read", "file:read"],
};

/** Actions over the whole server, not one workspace: only a site role allows them, never a role in a workspace. */
export const SITE_ACTIONS: ReadonlySet<KvestoAction> = new Set<KvestoAction>(["user:manage", "audit:read"]);

export interface StoredToken {
  id: string;
  name: string;
  /** The actions the token allows. */
  actions: KvestoAction[];
  /** Only these surveys, or every survey when null. */
  surveyIds: string[] | null;
  expiresAt: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  /** The user who created the token and the workspace it works in (M85). Neither: made with an admin key. */
  userId?: string | null;
  workspaceId?: string | null;
}

export interface TokenStore {
  createToken(token: StoredToken & { hash: string }): Promise<void>;
  /** A token with its hash, by id. */
  findToken(id: string): Promise<(StoredToken & { hash: string }) | null>;
  /** Only the tokens of one workspace, when given (M85). */
  listTokens(workspaceId?: string): Promise<StoredToken[]>;
  revokeToken(id: string, at: string, workspaceId?: string): Promise<boolean>;
  touchToken(id: string, at: string): Promise<void>;
}

const hash = (secret: string) => createHash("sha256").update(secret).digest("hex");
const TOKEN = /^kvt_([A-Za-z0-9]{16})_([A-Za-z0-9_-]{43})$/;

/** Make a token: returns the stored record and the token to show once (`kvt_<id>_<secret>`). */
export function newToken(input: {
  name: string;
  role?: Role;
  actions?: KvestoAction[];
  surveyIds?: string[] | null;
  expiresAt?: string | null;
  userId?: string | null;
  workspaceId?: string | null;
}): {
  token: string;
  record: StoredToken & { hash: string };
} {
  const id = randomBytes(12).toString("base64url").replace(/[-_]/g, "x").slice(0, 16);
  const secret = randomBytes(32).toString("base64url");
  const actions = [...new Set(input.actions ?? ROLE_ACTIONS[input.role ?? "viewer"])];
  return {
    token: `kvt_${id}_${secret}`,
    record: {
      id,
      name: input.name,
      actions,
      surveyIds: input.surveyIds?.length ? input.surveyIds : null,
      expiresAt: input.expiresAt ?? null,
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
      revokedAt: null,
      userId: input.userId ?? null,
      workspaceId: input.workspaceId ?? null,
      hash: hash(secret),
    },
  };
}

/** What a request's API token allows: set by `tokenAuth`, so a token it makes gets no more (audit S6a). */
export type CallingToken = Pick<StoredToken, "actions" | "surveyIds" | "expiresAt">;
const TOKEN_KEY = "kvestoToken";
const setCallingToken = (c: Context, token: CallingToken) => (c as unknown as { set(key: string, value: unknown): void }).set(TOKEN_KEY, token);
/** The API token this request was allowed with; undefined for an admin key, a session or open access. */
export const tokenOf = (c: Context) => (c as unknown as { get(key: string): unknown }).get(TOKEN_KEY) as CallingToken | undefined;

/**
 * Why a token that `caller` makes may not have these actions, surveys and expiry, or null when it may: it can do
 * no more, reach no more surveys and last no longer than the token that makes it.
 */
export function beyondCallingToken(
  caller: CallingToken,
  wanted: { actions: readonly KvestoAction[]; surveyIds?: readonly string[] | null; expiresAt: string | null },
): string | null {
  const extra = wanted.actions.filter((a) => !caller.actions.includes(a));
  if (extra.length) return `A token can't do more than the token that makes it (it may not ${extra.join(", ")})`;
  if (caller.surveyIds) {
    const surveys = wanted.surveyIds ?? [];
    if (!surveys.length || surveys.some((s) => !caller.surveyIds!.includes(s))) return "A token can't reach surveys that the token making it can't";
  }
  if (caller.expiresAt) {
    if (!wanted.expiresAt) return `A token can't outlive the token that makes it, which expires at ${caller.expiresAt}: give expiresInDays`;
    if (Date.parse(wanted.expiresAt) > Date.parse(caller.expiresAt)) return `A token can't outlive the token that makes it, which expires at ${caller.expiresAt}`;
  }
  return null;
}

export interface TokenAuthOptions {
  store: TokenStore;
  /** Keys that allow everything, e.g. to create the first tokens. Compared in constant time. */
  adminKeys?: readonly string[];
  /** Actions allowed without a token. Default `RESPONDENT_ACTIONS`. */
  publicActions?: readonly KvestoAction[];
  /**
   * With users and workspaces (M85): a token made by a user works only while that user is enabled and a member of
   * the token's workspace, never does more than the user's role there allows, and only reaches that workspace's surveys.
   * A site-level token (made by a user outside any workspace) works only while its maker is enabled and never does
   * more than their site role now allows (M93). It reaches a workspace's surveys, members and invitations only when
   * its maker is a member of it (or the survey is shared with them), and does no more there than that role allows.
   */
  workspaces?: WorkspaceStore;
  /**
   * The site role of a person who signed in with a provider, from the claims kept for them (`sub`, `email`, `name`):
   * pass the same hook as `userAuth`'s `role`. Then a site-level token is refused at once when its maker is no longer
   * an administrator (null: no site role, every action refused). A local account's site role is read from the
   * database. Without it, a provider's person keeps the site role their token was made with (M93).
   */
  role?: (claims: Record<string, unknown>) => Role | null | Promise<Role | null>;
}

/** The claims `userAuth`'s `role` hook reads, as kept for the user. */
const claimsOf = (user: User): Record<string, unknown> => ({
  ...(user.subject ? { sub: user.subject } : {}),
  ...(user.email ? { email: user.email } : {}),
  ...(user.name ? { name: user.name } : {}),
});

/** An `authorize` that accepts scoped tokens (and optional admin keys) as `Authorization: Bearer …`. */
export function tokenAuth(options: TokenAuthOptions): Authorize {
  const open = new Set(options.publicActions ?? RESPONDENT_ACTIONS);
  const adminKeys = (options.adminKeys ?? []).filter(Boolean).map((k) => hash(k));
  const deny = (c: Parameters<Authorize>[0], error: string, status: 401 | 403 = 401) =>
    c.json({ error }, status, status === 401 ? { "www-authenticate": 'Bearer realm="kvesto"' } : {});

  return async (c, { action, surveyId }) => {
    if (open.has(action)) return true;
    const match = /^Bearer\s+(\S+)$/i.exec((c.req.header("authorization") ?? "").trim());
    if (!match) return deny(c, "An API token is required");
    const given = hash(match[1]!);
    if (adminKeys.some((k) => timingSafeEqual(Buffer.from(k), Buffer.from(given)))) {
      setActor(c, "admin-key");
      return true;
    }
    const parts = TOKEN.exec(match[1]!);
    const found = parts ? await options.store.findToken(parts[1]!) : null;
    if (!found || !timingSafeEqual(Buffer.from(found.hash), Buffer.from(hash(parts![2]!)))) return deny(c, "Invalid API token");
    const now = new Date();
    if (found.revokedAt) return deny(c, "This API token was revoked");
    if (found.expiresAt && Date.parse(found.expiresAt) <= now.getTime()) return deny(c, "This API token has expired");
    if (!found.actions.includes(action)) return deny(c, `This token may not ${action}`, 403);
    // Managing users and reading the server's audit log are for site administrators. Being an owner of a workspace,
    // which anyone can create, is not that.
    if (found.userId && found.workspaceId && SITE_ACTIONS.has(action)) return deny(c, `A token made in a workspace may not ${action}`, 403);
    if (found.userId && options.workspaces) {
      const store = options.workspaces;
      const user = await store.getUser(found.userId);
      if (!user || user.disabled) return deny(c, "The user who made this token is disabled", 403);
      let role: Role | null;
      if (found.workspaceId) {
        // A route of another workspace (its members, its invitations) is out of reach.
        const target = c.req.param("workspaceId");
        if (target !== undefined && target !== found.workspaceId) return deny(c, "This token is not for this workspace", 403);
        role = await store.roleIn(user.id, found.workspaceId);
        if (!role) return deny(c, "The user who made this token is no longer in its workspace", 403);
        if (surveyId) {
          const owner = await store.surveyOwner(surveyId);
          if (owner && owner.workspaceId !== found.workspaceId) return deny(c, "This token is not for this survey", 403);
        }
      } else {
        // A site-level token is its maker's: it does no more than their site role allows now, so it ends with their
        // role as an administrator (audit S6b). With no `role` hook a provider's site role is known only at sign-in,
        // so their token keeps the one it was made with: owner, the only role that may make tokens.
        role = user.local ? user.siteRole : options.role ? await options.role(claimsOf(user)) : "owner";
        if (!role) return deny(c, "The user who made this token is no longer a site administrator", 403);
      }
      let workspaceId = found.workspaceId ?? null;
      let there: Role | null = null;
      // Being a site administrator opens no workspace to a session (`userAuth`), so their site-level token gets into a
      // workspace's survey, or a workspace's own routes, only as they would: as a member, or by a share of the survey.
      if (!workspaceId && !SITE_ACTIONS.has(action)) {
        workspaceId = (surveyId ? (await store.surveyOwner(surveyId))?.workspaceId : c.req.param("workspaceId")) ?? null;
        if (workspaceId) {
          there = (await store.roleIn(user.id, workspaceId)) ?? (surveyId ? await store.shareRole(surveyId, user.id) : null);
          if (!there) return deny(c, "The user who made this token is not a member of this workspace", 403);
        }
      }
      if (![role, there ?? role].every((r) => ROLE_ACTIONS[r].includes(action))) return deny(c, `The role of the user who made this token may not ${action}`, 403);
      setRequestScope(c, { user, workspaceId, role: there && roleCovers(role, there) ? there : role });
    }
    // A token for some surveys works only on those (so it can't list all surveys either).
    if (found.surveyIds && (!surveyId || !found.surveyIds.includes(surveyId))) return deny(c, "This token is not for this survey", 403);
    await options.store.touchToken(found.id, now.toISOString());
    setActor(c, `token:${found.id}`);
    setCallingToken(c, { actions: found.actions, surveyIds: found.surveyIds, expiresAt: found.expiresAt });
    return true;
  };
}
