import type { OpenAPIHono } from "@hono/zod-openapi";
import { createHash } from "node:crypto";
import type { Context } from "hono";
import { tooLarge, userBody, nowIso } from "../app-helpers.js";
import { setActor } from "../audit.js";
import { hashPassword, NO_ACCOUNT_HASH, sameSecret, verifyPassword } from "../local-accounts.js";
import { clearSession, issueSession, LOCAL_SUBJECT, sameOriginWrite } from "../oidc.js";
import { userOf, type LocalAccountStore, type WorkspaceStore } from "../workspaces.js";
import * as routes from "../routes.js";
import type { AppContext } from "../context.js";

/** Sign-in with an email and password kept by this server (`options.localAccounts`). */
export function registerLocalAccounts(app: OpenAPIHono, ctx: AppContext): void {
  const { options, log, repo, ipOf, spamStore, guard } = ctx;
  if (options.localAccounts) {
    const local = options.localAccounts;
    if (!("createFirstOwner" in repo)) throw new Error("localAccounts needs a repository that stores users (the Drizzle one does)");
    const accounts = repo as unknown as WorkspaceStore & LocalAccountStore;
    const minLength = local.minPasswordLength ?? 12;
    const trusted = [...(local.trustedOrigins ?? []), ...(options.publicUrl ? [new URL(options.publicUrl).origin] : [])];
    const originOf = (c: Context) => (options.publicUrl ?? new URL(c.req.url).origin).replace(/\/$/, "");
    /** `endedAt`: the time this request ended the user's other sessions (a new password), as an ISO string. */
    const signInAs = (c: Context, userId: string, endedAt?: string) =>
      // The role in the cookie isn't used for local accounts: `userAuth` reads theirs from the database.
      issueSession(c, local.sessionSecret, { sub: `${LOCAL_SUBJECT}${userId}`, role: "viewer" }, local.sessionSeconds ?? 8 * 3600, endedAt === undefined ? undefined : Date.parse(endedAt));
    // These routes have no `guard`, so what they do is named for the audit log here.
    const record = (c: Context, action: string, userId?: string) => {
      (c as unknown as { set(k: string, v: unknown): void }).set("kvestoAction", action);
      if (userId) setActor(c, `user:${userId}`);
    };
    const CROSS_SITE = { error: "Cross-site request refused" };
    const weak = (password: string, email: string) =>
      password.length < minLength
        ? { error: `The password needs at least ${minLength} characters` }
        : password.toLowerCase() === email.trim().toLowerCase()
          ? { error: "The password can't be your email address" }
          : null;
    // Guessing is limited whether or not `rateLimit` is on: per address, and per account being guessed at.
    const attempt = async (c: Context, subject?: string) => {
      const counted = [{ ...(await spamStore.hit(`password:${ipOf(c)}`, 900_000)), limit: 30 }];
      if (subject) {
        // One address can use up its own tries at an account without locking the account for everyone else; the
        // account has a higher limit over all addresses (audit T10).
        const account = createHash("sha256").update(subject).digest("hex");
        counted.push({ ...(await spamStore.hit(`password-for:${account}:${ipOf(c)}`, 900_000)), limit: 10 });
        counted.push({ ...(await spamStore.hit(`password-for:${account}`, 900_000)), limit: 100 });
      }
      const over = counted.find((h) => h.count > h.limit);
      return over ? { "retry-after": String(Math.max(1, Math.ceil((over.resetAt - Date.now()) / 1000))) } : null;
    };
    const TOO_MANY = { error: "Too many attempts, try again later" };
    for (const path of ["/setup", "/auth/local/login", "/auth/local/reset", "/invitations/register"]) app.on("POST", path, tooLarge(16 * 1024));
    guard("PUT", "/auth/local/password", "workspace:list");
    guard("POST", "/users/:userId/password-reset", "user:manage");

    app.openapi(routes.authOptions, async (c) => {
      const setupNeeded = !!local.setupCode && (await accounts.countUsers()) === 0;
      return c.json({ password: true, setupNeeded, externalSignIn: !!local.externalSignIn }, 200);
    });

    app.openapi(routes.setup, async (c) => {
      if (!local.setupCode) return c.json({ error: "This server has no setup code" }, 404);
      record(c, "account:setup");
      const { count, resetAt } = await spamStore.hit(`setup:${ipOf(c)}`, 900_000);
      if (count > 5) return c.json(TOO_MANY, 429, { "retry-after": String(Math.max(1, Math.ceil((resetAt - Date.now()) / 1000))) });
      if (!sameOriginWrite(c, trusted)) return c.json(CROSS_SITE, 403);
      const { code, email, password, name } = c.req.valid("json");
      const DONE = { error: "Already set up" };
      if ((await accounts.countUsers()) > 0) return c.json(DONE, 409);
      if (!sameSecret(code.trim(), local.setupCode)) return c.json({ error: "Wrong setup code" }, 403);
      const problem = weak(password, email);
      if (problem) return c.json(problem, 400);
      const user = await accounts.createFirstOwner({ email, name: name?.trim() || null, passwordHash: await hashPassword(password) }, nowIso());
      if (!user) return c.json(DONE, 409);
      record(c, "account:setup", user.id);
      signInAs(c, user.id);
      return c.json({ user: userBody(user) }, 201);
    });

    app.openapi(routes.localLogin, async (c) => {
      record(c, "account:sign-in");
      if (!sameOriginWrite(c, trusted)) return c.json(CROSS_SITE, 403);
      const { email, password } = c.req.valid("json");
      const wait = await attempt(c, email.trim().toLowerCase());
      if (wait) return c.json(TOO_MANY, 429, wait);
      const found = await accounts.localCredentials(email);
      const check = await verifyPassword(password, found?.passwordHash ?? NO_ACCOUNT_HASH);
      // One answer whether the account or the password is wrong, so nobody learns who has an account.
      if (!found || !check.ok) return c.json({ error: "Wrong email or password" }, 401);
      record(c, "account:sign-in", found.user.id);
      if (found.user.disabled) return c.json({ error: "This account is disabled" }, 403);
      if (check.rehash) await accounts.setPassword(found.user.id, await hashPassword(password), null);
      signInAs(c, found.user.id);
      return c.json({ user: userBody(found.user) }, 200);
    });

    app.openapi(routes.localLogout, (c) => {
      if (!sameOriginWrite(c, trusted)) return c.json(CROSS_SITE, 403);
      clearSession(c);
      return c.body(null, 204);
    });

    app.openapi(routes.changePassword, async (c) => {
      const user = userOf(c);
      const NOT_LOCAL = { error: "Not signed in with a local account" };
      if (!user?.local || !user.email) return c.json(NOT_LOCAL, 404);
      const wait = await attempt(c, user.email);
      if (wait) return c.json(TOO_MANY, 429, wait);
      const { current, password } = c.req.valid("json");
      const found = await accounts.localCredentials(user.email);
      if (!found) return c.json(NOT_LOCAL, 404);
      if (!(await verifyPassword(current, found.passwordHash)).ok) return c.json({ error: "The current password is wrong" }, 401);
      const problem = weak(password, user.email);
      if (problem) return c.json(problem, 400);
      const at = nowIso();
      await accounts.setPassword(user.id, await hashPassword(password), at);
      signInAs(c, user.id, at);
      return c.body(null, 204);
    });

    app.openapi(routes.registerInvitation, async (c) => {
      record(c, "account:register");
      if (!sameOriginWrite(c, trusted)) return c.json(CROSS_SITE, 403);
      const { token, password, name } = c.req.valid("json");
      const wait = await attempt(c, `invitation:${token.split(".")[0]}`);
      if (wait) return c.json(TOO_MANY, 429, wait);
      const short = weak(password, "");
      if (short) return c.json(short, 400);
      const input = { name: name?.trim() || null, passwordHash: await hashPassword(password), refusedEmail: password.trim().toLowerCase() };
      const result = await accounts.registerFromInvitation(token, input, nowIso());
      if (!result.ok) {
        if (result.reason === "weak") return c.json({ error: "The password can't be your email address" }, 400);
        if (result.reason === "invalid") return c.json({ error: "No such invitation" }, 404);
        if (result.reason === "exists") return c.json({ error: "There is already an account with this email: sign in, then accept the invitation" }, 409);
        return c.json({ error: `The invitation was ${result.reason === "expired" ? "expired" : result.reason === "used" ? "already used" : "revoked"}` }, 410);
      }
      record(c, "account:register", result.user.id);
      signInAs(c, result.user.id);
      return c.json({ user: userBody(result.user), workspace: result.workspace, role: result.role }, 201);
    });

    app.openapi(routes.createPasswordReset, async (c) => {
      const { userId } = c.req.valid("param");
      if (!(await accounts.getUser(userId))) return c.json({ error: "No such user" }, 404);
      const reset = await accounts.createPasswordReset(userId, nowIso());
      if (!reset) return c.json({ error: "This user has no password here" }, 409);
      const link = `${originOf(c)}/app#reset=${encodeURIComponent(reset.token)}`;
      if (options.sendMail) {
        const send = options.sendMail;
        void Promise.resolve(send({ to: reset.email, subject: "Set a new password", text: `Set a new password for your account: ${link}\n\nThe link works once and expires on ${reset.expiresAt.slice(0, 16).replace("T", " ")} UTC.` })).catch((e) =>
          log.error("[kvesto] sending a password reset failed", e),
        );
      }
      return c.json({ link, expiresAt: reset.expiresAt }, 201);
    });

    app.openapi(routes.resetPassword, async (c) => {
      record(c, "account:password-reset");
      if (!sameOriginWrite(c, trusted)) return c.json(CROSS_SITE, 403);
      const { token, password } = c.req.valid("json");
      const userId = token.split(".")[0]!;
      const wait = await attempt(c, `reset:${userId}`);
      if (wait) return c.json(TOO_MANY, 429, wait);
      const problem = weak(password, (await accounts.getUser(userId))?.email ?? "");
      if (problem) return c.json(problem, 400);
      const at = nowIso();
      const result = await accounts.usePasswordReset(token, await hashPassword(password), at);
      if (!result.ok) {
        if (result.reason === "invalid") return c.json({ error: "No such reset link" }, 404);
        if (result.reason === "disabled") return c.json({ error: "This account is disabled" }, 403);
        return c.json({ error: "This reset link was already used or has expired" }, 410);
      }
      record(c, "account:password-reset", result.user.id);
      signInAs(c, result.user.id, at);
      return c.body(null, 204);
    });
  }
}
