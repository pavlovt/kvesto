import { createHmac } from "node:crypto";
import { purposeKey } from "../src/keys.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { anyAuthorize, createApp, createSqliteDb, drizzleRepository, newToken, openAccess, ROLE_ACTIONS, ROLES, tokenAuth, userAuth, type Mail, type Role } from "../src/index.js";

const SECRET = "session-secret-for-tests";
const ORIGIN = "http://kvesto.test";
const survey = (id: string) => ({ schemaVersion: 1, id, title: id, pages: [{ id: "p", elements: [{ id: "q", type: "text", title: "Q" }] }] });

afterEach(() => vi.useRealTimers());

/** A session cookie as `oidcLogin` would set it, for a person the identity provider already vouched for. */
function cookieFor(sub: string, email: string, role: Role = "editor", iat?: number) {
  const body = Buffer.from(JSON.stringify({ sub, email, name: sub, role, iat, exp: Math.floor(Date.now() / 1000) + 30 * 86_400 })).toString("base64url");
  return `kvesto_session=${body}.${createHmac("sha256", purposeKey(SECRET, "session")).update(body).digest("base64url")}`;
}

function setup(options: { sendMail?: (m: Mail) => void; admins?: Set<string> } = {}) {
  const repository = drizzleRepository(createSqliteDb(":memory:"));
  // With `admins`, the site role is worked out again on each request, as `serve` does with KVESTO_OIDC_ADMINS.
  const admins = options.admins;
  const role = admins ? (claims: Record<string, unknown>): Role => (admins.has(String(claims.email)) ? "owner" : "viewer") : undefined;
  const app = createApp({
    repository,
    publicUrl: ORIGIN,
    ...(options.sendMail ? { sendMail: options.sendMail } : {}),
    authorize: anyAuthorize(
      userAuth({ store: repository, sessionSecret: SECRET, ...(role ? { role } : {}) }),
      tokenAuth({ store: repository, workspaces: repository, adminKeys: ["admin-key"], ...(role ? { role } : {}) }),
    ),
  });
  const send = (method: string, path: string, who: { cookie?: string; token?: string }, body?: unknown, workspace?: string) =>
    app.request(`${ORIGIN}${path}`, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        ...(who.cookie ? { cookie: who.cookie } : {}),
        ...(who.token ? { authorization: `Bearer ${who.token}` } : {}),
        ...(workspace ? { "x-kvesto-workspace": workspace } : {}),
      },
    });
  const as = (sub: string, role: Role = "editor") => ({ cookie: cookieFor(sub, `${sub}@example.com`, role) });
  /** Signs `sub` in, creates a workspace of their own and a survey in it. */
  const team = async (sub: string, surveyId: string) => {
    const who = as(sub);
    const ws = (await (await send("POST", "/workspaces", who, { name: `${sub} team` })).json()) as { id: string };
    expect((await send("POST", "/surveys", who, survey(surveyId), ws.id)).status).toBe(201);
    return { who, ws: ws.id };
  };
  const invite = async (owner: { cookie: string }, workspace: string, email: string, role: Role) =>
    (await (await send("POST", `/workspaces/${workspace}/invitations`, owner, { email, role })).json()) as { token: string; link: string; invitation: { id: string } };
  const join = async (owner: { cookie: string }, workspace: string, sub: string, role: Role) => {
    const { token } = await invite(owner, workspace, `${sub}@example.com`, role);
    const who = as(sub, "viewer");
    expect((await send("POST", "/invitations/accept", who, { token })).status).toBe(200);
    return who;
  };
  return { app, repository, send, as, team, invite, join };
}

describe("users and workspaces", () => {
  it("creates the user on first sign-in and the creator of a workspace owns it", async () => {
    const { send, as } = setup();
    const me = await (await send("GET", "/me", as("ann"))).json();
    expect(me).toMatchObject({ user: { email: "ann@example.com", disabled: false }, workspaces: [] });
    const made = await send("POST", "/workspaces", as("ann"), { name: "Ann's team" });
    expect(made.status).toBe(201);
    expect(await made.json()).toMatchObject({ slug: "ann-s-team" });
    expect((await (await send("GET", "/me", as("ann"))).json()).workspaces).toMatchObject([{ name: "Ann's team", role: "owner" }]);
    // A slug is taken once.
    expect((await send("POST", "/workspaces", as("bob"), { name: "Another", slug: "ann-s-team" })).status).toBe(409);
    expect((await send("GET", "/me", { cookie: undefined as never })).status).toBe(401);
  });

  it("gives each role its actions in its own workspace and refuses it in another", async () => {
    const { send, team, join, as } = setup();
    const a = await team("ann", "a-survey");
    const b = await team("bob", "b-survey");
    for (const role of ROLES) {
      const who = await join(a.who, a.ws, `${role}-user`, role);
      const read = (await send("GET", "/surveys/a-survey/responses", who)).status;
      const write = (await send("PUT", "/surveys/a-survey", who, survey("a-survey"))).status;
      const tokens = (await send("GET", "/tokens", who, undefined, a.ws)).status;
      expect([role, "read", read !== 403]).toEqual([role, "read", ROLE_ACTIONS[role].includes("response:read")]);
      expect([role, "write", write !== 403]).toEqual([role, "write", ROLE_ACTIONS[role].includes("survey:write")]);
      expect([role, "tokens", tokens !== 403]).toEqual([role, "tokens", ROLE_ACTIONS[role].includes("token:manage")]);
      // The same person has no access to the other workspace's survey, whatever their role here.
      expect((await send("GET", "/surveys/b-survey", who)).status).toBe(200); // reading a survey is public...
      expect((await send("GET", "/surveys/b-survey/responses", who)).status).toBe(403);
      expect((await send("PUT", "/surveys/b-survey", who, survey("b-survey"))).status).toBe(403);
    }
    // Survey lists show only one's own workspaces.
    expect(((await (await send("GET", "/surveys", a.who)).json()) as { items: { id: string }[] }).items.map((s) => s.id)).toEqual(["a-survey"]);
    expect(((await (await send("GET", "/surveys", b.who)).json()) as { items: { id: string }[] }).items.map((s) => s.id)).toEqual(["b-survey"]);
    // A workspace named by the request must be one the user belongs to.
    expect((await send("GET", "/surveys", as("ann"), undefined, b.ws)).status).toBe(403);
    expect((await send("POST", "/surveys", as("ann"), survey("sneaky"), b.ws)).status).toBe(403);
  });

  it("puts a survey saved with PUT in the workspace the request names", async () => {
    const { send, team, as } = setup();
    const a = await team("ann", "a-survey");
    expect((await send("PUT", "/surveys/made-by-put", a.who, survey("made-by-put"), a.ws)).status).toBe(200);
    // It is Ann's workspace's now: Bob can't read its responses, and Ann's list has it.
    expect((await send("GET", "/surveys/made-by-put/responses", as("bob"))).status).toBe(403);
    const ids = ((await (await send("GET", "/surveys", a.who, undefined, a.ws)).json()) as { items: { id: string }[] }).items.map((s) => s.id).sort();
    expect(ids).toEqual(["a-survey", "made-by-put"]);
  });

  it("keeps surveys with no workspace on the role the sign-in gave", async () => {
    const { send, as, team } = setup();
    await team("ann", "a-survey");
    // Created with no workspace named: it belongs to nobody, so the global role decides.
    expect((await send("POST", "/surveys", as("ed", "editor"), survey("loose"))).status).toBe(201);
    expect((await send("PUT", "/surveys/loose", as("vi", "viewer"), survey("loose"))).status).toBe(403);
    expect((await send("PUT", "/surveys/loose", as("other", "editor"), survey("loose"))).status).toBe(200);
    const ids = ((await (await send("GET", "/surveys", as("ed"))).json()) as { items: { id: string }[] }).items.map((s) => s.id);
    expect(ids).toEqual(["loose"]); // not Ann's survey
  });

  it("shares one survey with someone outside the workspace", async () => {
    const { send, team, as } = setup();
    const a = await team("ann", "a-survey");
    const guest = as("guest");
    const guestUser = (await (await send("GET", "/me", guest)).json()).user as { id: string };
    expect((await send("GET", "/surveys/a-survey/responses", guest)).status).toBe(403);
    expect((await send("PUT", `/surveys/a-survey/shares/${guestUser.id}`, a.who, { role: "viewer" })).status).toBe(204);
    expect((await send("GET", "/surveys/a-survey/responses", guest)).status).toBe(200);
    expect((await send("PUT", "/surveys/a-survey", guest, survey("a-survey"))).status).toBe(403);
    // A guest can't share, and the owner can take the share away.
    expect((await send("PUT", `/surveys/a-survey/shares/${guestUser.id}`, guest, { role: "owner" })).status).toBe(403);
    expect((await send("PUT", `/surveys/a-survey/shares/${guestUser.id}`, a.who, { role: null })).status).toBe(204);
    expect((await send("GET", "/surveys/a-survey/responses", guest)).status).toBe(403);
  });

  it("accepts an invitation once, only for the invited email, and refuses it expired or revoked", async () => {
    const mails: Mail[] = [];
    const { send, team, invite, as } = setup({ sendMail: (m) => void mails.push(m) });
    const a = await team("ann", "a-survey");
    const first = await invite(a.who, a.ws, "Cy@Example.com", "editor");
    expect(first.link).toBe(`${ORIGIN}/accept-invitation#token=${encodeURIComponent(first.token)}`);
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: "cy@example.com" });
    expect(mails[0]!.text).toContain(first.link);
    const open = (await (await send("GET", `/workspaces/${a.ws}/invitations`, a.who)).json()) as { items: Record<string, unknown>[] };
    expect(open.items[0]).not.toHaveProperty("hash");
    expect(JSON.stringify(open)).not.toContain(first.token.split(".")[1]);

    // Someone else can't use it, a wrong secret is not found.
    expect((await send("POST", "/invitations/accept", as("eve"), { token: first.token })).status).toBe(403);
    expect((await send("POST", "/invitations/accept", as("cy"), { token: `${first.token}x` })).status).toBe(404);
    // The invited person joins with the invited role...
    const accepted = await send("POST", "/invitations/accept", as("cy"), { token: first.token });
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ role: "editor" });
    expect((await send("PUT", "/surveys/a-survey", as("cy", "viewer"), survey("a-survey"))).status).toBe(200);
    // ...and the link works once.
    expect((await send("POST", "/invitations/accept", as("cy"), { token: first.token })).status).toBe(410);

    const revoked = await invite(a.who, a.ws, "dee@example.com", "viewer");
    expect((await send("DELETE", `/workspaces/${a.ws}/invitations/${revoked.invitation.id}`, a.who)).status).toBe(204);
    expect((await send("POST", "/invitations/accept", as("dee"), { token: revoked.token })).status).toBe(410);

    const late = await invite(a.who, a.ws, "fay@example.com", "viewer");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 8 * 86_400_000);
    expect((await send("POST", "/invitations/accept", as("fay"), { token: late.token })).status).toBe(410);
  });

  it("only lets an owner invite, and not above their own role", async () => {
    const { send, team, join } = setup();
    const a = await team("ann", "a-survey");
    const ed = await join(a.who, a.ws, "ed", "editor");
    expect((await send("POST", `/workspaces/${a.ws}/invitations`, ed, { email: "x@example.com", role: "viewer" }, a.ws)).status).toBe(403);
    expect((await send("GET", `/workspaces/${a.ws}/members`, ed)).status).toBe(403);
    expect(((await (await send("GET", `/workspaces/${a.ws}/members`, a.who)).json()) as { items: unknown[] }).items).toHaveLength(2);
  });

  it("ends a removed member's session and revokes their tokens at once", async () => {
    const { send, team, join, repository } = setup();
    const a = await team("ann", "a-survey");
    const owner2 = await join(a.who, a.ws, "pat", "owner");
    const patId = ((await (await send("GET", "/me", owner2)).json()) as { user: { id: string } }).user.id;
    const made = (await (await send("POST", "/tokens", owner2, { name: "ci", role: "owner" }, a.ws)).json()) as { token: string; userId: string; workspaceId: string };
    expect(made).toMatchObject({ userId: patId, workspaceId: a.ws });
    const viaToken = () => send("GET", "/surveys/a-survey/responses", { token: made.token });
    expect((await viaToken()).status).toBe(200);
    expect((await send("GET", "/surveys/a-survey/responses", owner2)).status).toBe(200);

    expect((await send("DELETE", `/workspaces/${a.ws}/members/${patId}`, a.who)).status).toBe(204);
    expect((await send("GET", "/surveys/a-survey/responses", owner2)).status).toBe(403);
    expect((await viaToken()).status).toBe(401); // revoked
    expect((await repository.listTokens(a.ws))[0]!.revokedAt).not.toBeNull();
  });

  it("refuses a disabled user's session and tokens, and only an administrator can disable", async () => {
    const { send, team, as } = setup();
    const a = await team("ann", "a-survey");
    const annId = ((await (await send("GET", "/me", a.who)).json()) as { user: { id: string } }).user.id;
    const made = (await (await send("POST", "/tokens", a.who, { name: "ci", role: "viewer" }, a.ws)).json()) as { token: string };
    expect((await send("GET", "/surveys/a-survey/responses", { token: made.token })).status).toBe(200);
    // A workspace owner is not a site administrator.
    expect((await send("GET", "/users", a.who)).status).toBe(403);
    expect((await send("PUT", `/users/${annId}/disabled`, a.who, { disabled: true })).status).toBe(403);
    const admin = as("root", "owner");
    expect(((await (await send("GET", "/users", admin)).json()) as { items: unknown[] }).items.length).toBeGreaterThanOrEqual(2);
    expect((await send("PUT", `/users/${annId}/disabled`, admin, { disabled: true })).status).toBe(204);
    expect((await send("GET", "/surveys/a-survey/responses", a.who)).status).toBe(403);
    expect((await send("GET", "/surveys/a-survey/responses", { token: made.token })).status).toBe(401);
    expect((await send("PUT", `/users/${annId}/disabled`, admin, { disabled: false })).status).toBe(204);
    // Disabling ended the session for good: enabling the account again needs a new sign-in.
    expect((await send("GET", "/surveys/a-survey/responses", a.who)).status).toBe(401);
    const again = { cookie: cookieFor("ann", "ann@example.com", "editor", Date.now()) };
    expect((await send("GET", "/surveys/a-survey/responses", again)).status).toBe(200);
  });

  it("lets a session make tokens within its role, and a user's token make none beyond itself (audit S6a)", async () => {
    const { send, team, join } = setup();
    const a = await team("ann", "a-survey");
    // A session is limited by its role only: an owner may make a token that never expires.
    const lasting = await send("POST", "/tokens", a.who, { name: "ci", role: "owner", expiresInDays: 0 }, a.ws);
    expect(lasting.status).toBe(201);
    const ed = await join(a.who, a.ws, "ed", "editor");
    expect((await send("POST", "/tokens", ed, { name: "ci", role: "viewer" }, a.ws)).status).toBe(403); // editors don't manage tokens
    // A token of that owner, which expires, is held to itself as well as to the role.
    const { token } = (await (await send("POST", "/tokens", a.who, { name: "ci", actions: ["token:manage", "survey:read"], expiresInDays: 30 }, a.ws)).json()) as { token: string };
    expect((await send("POST", "/tokens", { token }, { name: "x", role: "owner", expiresInDays: 10 })).status).toBe(403);
    expect((await send("POST", "/tokens", { token }, { name: "x", actions: ["survey:read"], expiresInDays: 0 })).status).toBe(403);
    expect((await send("POST", "/tokens", { token }, { name: "x", actions: ["survey:read"], expiresInDays: 31 })).status).toBe(403);
    const made = await send("POST", "/tokens", { token }, { name: "x", actions: ["survey:read"], expiresInDays: 10 });
    expect(made.status).toBe(201);
    expect(await made.json()).toMatchObject({ workspaceId: a.ws, actions: ["survey:read"] });
  });

  it("never lets a token do more than its creator's role, even after a demotion", async () => {
    const { send, team, join } = setup();
    const a = await team("ann", "a-survey");
    const pat = await join(a.who, a.ws, "pat", "owner");
    const patId = ((await (await send("GET", "/me", pat)).json()) as { user: { id: string } }).user.id;
    const made = (await (await send("POST", "/tokens", pat, { name: "ci", role: "owner" }, a.ws)).json()) as { token: string };
    expect((await send("PUT", "/surveys/a-survey", { token: made.token }, survey("a-survey"))).status).toBe(200);
    // Pat is made a viewer: the token follows.
    expect((await send("PUT", `/workspaces/${a.ws}/members/${patId}`, a.who, { role: "viewer" })).status).toBe(204);
    // (`anyAuthorize` sends the first refusal, which is the session check's 401.)
    expect([401, 403]).toContain((await send("PUT", "/surveys/a-survey", { token: made.token }, survey("a-survey"))).status);
    expect((await send("GET", "/surveys/a-survey/responses", { token: made.token })).status).toBe(200);
    // A user's token reaches only its own workspace.
    const b = await team("bob", "b-survey");
    expect([401, 403]).toContain((await send("GET", "/surveys/b-survey/responses", { token: made.token })).status);
    expect(b.ws).not.toBe(a.ws);
  });

  it("lets `joinWorkspace` add a new person once, and a removed member stays removed after a restart (audit S24)", async () => {
    const repository = drizzleRepository(createSqliteDb(":memory:"));
    const at = new Date().toISOString();
    const owner = await repository.signIn({ subject: "owner", email: "owner@example.com" }, at);
    const ws = (await repository.createWorkspace({ name: "Everyone", slug: "everyone" }, owner.id, at))!;
    // Each `start` is a server starting with the same database.
    const start = () => {
      const app = createApp({ repository, publicUrl: ORIGIN, authorize: userAuth({ store: repository, sessionSecret: SECRET, joinWorkspace: ws.id }) });
      return (who: { cookie: string }) => app.request(`${ORIGIN}/me`, { headers: { origin: ORIGIN, cookie: who.cookie } });
    };
    const ann = { cookie: cookieFor("ann", "ann@example.com", "editor") };
    const me = await (await start()(ann)).json();
    expect(me).toMatchObject({ workspaces: [{ id: ws.id, role: "editor" }] });
    expect(me.user).not.toHaveProperty("created");
    const annId = (me as { user: { id: string } }).user.id;
    expect(await repository.removeMember(ws.id, annId, at)).toBe(true);
    // Signing in again, on this server or on one started later, doesn't bring the member back.
    const later = start();
    expect((await (await later(ann)).json()).workspaces).toEqual([]);
    expect(await repository.roleIn(annId, ws.id)).toBeNull();
    // Someone who was there before `joinWorkspace` was set doesn't join either; only a person the sign-in makes.
    await repository.signIn({ subject: "cy", email: "cy@example.com" }, at);
    expect((await (await later({ cookie: cookieFor("cy", "cy@example.com") })).json()).workspaces).toEqual([]);
    expect((await (await later({ cookie: cookieFor("bob", "bob@example.com", "viewer") })).json()).workspaces).toMatchObject([{ id: ws.id, role: "viewer" }]);
  });

  it("keeps at least one owner", async () => {
    const { send, team } = setup();
    const a = await team("ann", "a-survey");
    const annId = ((await (await send("GET", "/me", a.who)).json()) as { user: { id: string } }).user.id;
    expect((await send("PUT", `/workspaces/${a.ws}/members/${annId}`, a.who, { role: "viewer" })).status).toBe(409);
    expect((await send("DELETE", `/workspaces/${a.ws}/members/${annId}`, a.who)).status).toBe(409);
  });

  it("records the user id in the audit log", async () => {
    const { send, team, repository } = setup();
    const a = await team("ann", "a-survey");
    await send("GET", "/surveys/a-survey/responses", a.who);
    const annId = ((await (await send("GET", "/me", a.who)).json()) as { user: { id: string } }).user.id;
    const entries = await repository.listAudit({ actor: `user:${annId}` });
    expect(entries.length).toBeGreaterThan(0);
  });
});

describe("site administration", () => {
  it("is not given to a token made in a workspace, whatever the token lists", async () => {
    const { send, team } = setup();
    // Anyone who signs in can make a workspace of their own and an owner token in it.
    const eve = await team("eve", "eve-survey");
    const made = await send("POST", "/tokens", eve.who, { name: "mine", role: "owner" }, eve.ws);
    expect(made.status).toBe(201);
    const { token } = (await made.json()) as { token: string };
    expect((await send("GET", "/surveys", { token })).status).toBe(200);
    // Refused with 403: the token check knew who asked and said they may not; the session check's "please sign in" does not hide that.
    expect((await send("GET", "/users", { token })).status).toBe(403);
    const me = (await (await send("GET", "/me", eve.who)).json()) as { user: { id: string } };
    expect((await send("PUT", `/users/${me.user.id}/disabled`, { token }, { disabled: true })).status).toBe(403);
  });

  it("keeps a token made in one workspace out of another workspace's members and invitations", async () => {
    const { send, team } = setup();
    const ann = await team("ann", "ann-survey");
    const eve = await team("eve", "eve-survey");
    const { token } = (await (await send("POST", "/tokens", eve.who, { name: "mine", role: "owner" }, eve.ws)).json()) as { token: string };
    const eveId = ((await (await send("GET", "/me", eve.who)).json()) as { user: { id: string } }).user.id;
    // Refused: with two checks, the first one's refusal (no session) is the one sent.
    expect((await send("GET", `/workspaces/${ann.ws}/members`, { token })).status).toBe(403);
    expect((await send("PUT", `/workspaces/${ann.ws}/members/${eveId}`, { token }, { role: "owner" })).status).toBe(403);
    expect((await send("GET", `/workspaces/${ann.ws}/invitations`, { token })).status).toBe(403);
    expect((await send("POST", `/workspaces/${ann.ws}/invitations`, { token }, { email: "eve2@example.com", role: "owner" })).status).toBe(403);
    const members = ((await (await send("GET", `/workspaces/${ann.ws}/members`, ann.who)).json()) as { items: unknown[] }).items;
    expect(members).toHaveLength(1);
    // Its own workspace is still managed with it.
    expect((await send("GET", `/workspaces/${eve.ws}/members`, { token })).status).toBe(200);
  });

  it("keeps the server's audit log from workspace owners, which anyone can become", async () => {
    const { send, team, as } = setup();
    const eve = await team("eve", "eve-survey");
    const { token } = (await (await send("POST", "/tokens", eve.who, { name: "mine", role: "owner" }, eve.ws)).json()) as { token: string };
    for (const path of ["/audit", "/audit.csv"]) {
      expect((await send("GET", path, eve.who, undefined, eve.ws)).status).toBe(403);
      expect((await send("GET", path, { token })).status).toBe(403);
      // A site administrator still reads it.
      expect((await send("GET", path, as("root", "owner"))).status).toBe(200);
    }
  });

  it("keeps who made a site-level token, and holds the token to what that person may still do (audit S6b)", async () => {
    const admins = new Set(["root@example.com", "sue@example.com"]);
    const { send, as } = setup({ admins });
    const root = as("root");
    const rootId = ((await (await send("GET", "/me", root)).json()) as { user: { id: string } }).user.id;
    const made = await send("POST", "/tokens", root, { name: "site", role: "owner" });
    expect(made.status).toBe(201);
    const site = (await made.json()) as { token: string; userId: string | null; workspaceId: string | null };
    expect(site).toMatchObject({ userId: rootId, workspaceId: null });
    const t = { token: site.token };
    expect((await send("GET", "/users", t)).status).toBe(200);
    expect((await send("POST", "/surveys", t, survey("site-survey"))).status).toBe(201);
    // A token it makes belongs to the same person.
    const child = (await (await send("POST", "/tokens", t, { name: "child", role: "viewer" })).json()) as { token: string; userId: string | null };
    expect(child.userId).toBe(rootId);
    // A token made with an admin key has no maker and is not held to anyone.
    const keyMade = (await (await send("POST", "/tokens", { token: "admin-key" }, { name: "ci", role: "owner" })).json()) as { token: string; userId: string | null };
    expect(keyMade.userId).toBeNull();

    // Taken off the administrators: the token does no more than the person now may (a viewer here).
    admins.delete("root@example.com");
    expect((await send("GET", "/users", t)).status).toBe(403);
    expect((await send("GET", "/audit", t)).status).toBe(403);
    expect([401, 403]).toContain((await send("PUT", "/surveys/site-survey", t, survey("site-survey"))).status);
    expect([401, 403]).toContain((await send("POST", "/tokens", t, { name: "more", role: "viewer" })).status);
    expect((await send("GET", "/surveys/site-survey/responses", t)).status).toBe(200);
    admins.add("root@example.com");
    expect((await send("GET", "/users", t)).status).toBe(200);

    // Disabled: every token the person made is refused.
    const sue = as("sue");
    expect((await send("PUT", `/users/${rootId}/disabled`, sue, { disabled: true })).status).toBe(204);
    for (const token of [site.token, child.token]) expect([401, 403]).toContain((await send("GET", "/surveys/site-survey/responses", { token })).status);
    // The admin key's token still works.
    expect((await send("GET", "/users", { token: keyMade.token })).status).toBe(200);
  });

  it("refuses a site-level token when its maker is disabled, even if it was never revoked (audit S6b)", async () => {
    const { send, as, repository } = setup({ admins: new Set(["root@example.com"]) });
    const rootId = ((await (await send("GET", "/me", as("root"))).json()) as { user: { id: string } }).user.id;
    // Tokens that no revocation reached (made before one, or written straight into the database).
    const mint = async () => {
      const { token, record } = newToken({ name: "site", role: "owner", userId: rootId, workspaceId: null });
      await repository.createToken(record);
      return { token };
    };
    const t = await mint();
    expect((await send("GET", "/users", t)).status).toBe(200);
    await repository.setDisabled(rootId, true, new Date().toISOString());
    const late = await mint();
    expect((await send("GET", "/surveys", late)).status).toBe(403);
  });
});

describe("removing a member, and tokens of people", () => {
  const idOf = async (send: ReturnType<typeof setup>["send"], who: { cookie: string }) => ((await (await send("GET", "/me", who)).json()) as { user: { id: string } }).user.id;

  it("takes a removed member's shares of that workspace's surveys with the membership", async () => {
    const { send, team, join } = setup();
    const a = await team("ann", "a-survey");
    const b = await team("bob", "b-survey");
    const eve = await join(a.who, a.ws, "eve", "viewer");
    const eveId = await idOf(send, eve);
    expect((await send("PUT", `/surveys/a-survey/shares/${eveId}`, a.who, { role: "viewer" })).status).toBe(204);
    expect((await send("PUT", `/surveys/b-survey/shares/${eveId}`, b.who, { role: "viewer" })).status).toBe(204);
    expect((await send("DELETE", `/workspaces/${a.ws}/members/${eveId}`, a.who)).status).toBe(204);
    expect((await send("GET", "/surveys/a-survey/responses", eve)).status).toBe(403);
    // A share from a workspace they were not removed from stays.
    expect((await send("GET", "/surveys/b-survey/responses", eve)).status).toBe(200);
  });

  it("lets a site administrator's token into a workspace only as their own session gets in", async () => {
    const { send, as, team, join } = setup({ admins: new Set(["root@example.com"]) });
    const root = as("root");
    const rootId = await idOf(send, root);
    const a = await team("ann", "a-survey");
    const { token } = (await (await send("POST", "/tokens", root, { name: "site", role: "owner" })).json()) as { token: string };
    const t = { token };
    for (const who of [root, t]) {
      expect((await send("GET", "/surveys/a-survey/responses", who)).status).toBe(403);
      expect((await send("PUT", "/surveys/a-survey", who, survey("a-survey"))).status).toBe(403);
      // Nor may it make its maker a member.
      expect((await send("PUT", `/workspaces/${a.ws}/members/${rootId}`, who, { role: "owner" })).status).toBe(403);
    }
    // An admin key's token has no maker, and keeps its reach.
    const keyMade = (await (await send("POST", "/tokens", { token: "admin-key" }, { name: "ci", role: "owner" })).json()) as { token: string };
    expect((await send("GET", "/surveys/a-survey/responses", { token: keyMade.token })).status).toBe(200);
    // A share opens the survey, to the share's role.
    expect((await send("PUT", `/surveys/a-survey/shares/${rootId}`, a.who, { role: "viewer" })).status).toBe(204);
    expect((await send("GET", "/surveys/a-survey/responses", t)).status).toBe(200);
    expect((await send("PUT", "/surveys/a-survey", t, survey("a-survey"))).status).toBe(403);
    // Membership counts the same way.
    await join(a.who, a.ws, "root", "editor");
    expect((await send("PUT", "/surveys/a-survey", t, survey("a-survey"))).status).toBe(200);
    expect((await send("GET", `/workspaces/${a.ws}/members`, t)).status).toBe(403);
  });
});

describe("the self-hosted app", () => {
  const make = (app: boolean) => createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess, app });

  it("is off unless asked for", async () => {
    expect((await make(false).request("http://kvesto.test/app")).status).toBe(404);
  });

  it("serves the page behind an invitation link", async () => {
    const page = await make(true).request(`${ORIGIN}/accept-invitation`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(page.headers.get("content-security-policy")).toContain("script-src 'self'");
    // Without the app, an embedding host serves its own page there.
    expect((await make(false).request(`${ORIGIN}/accept-invitation`)).status).toBe(404);
  });

  it("serves a page with no inline script under a strict policy, and the bundles", async () => {
    const app = make(true);
    const page = await app.request("http://kvesto.test/app");
    expect(page.status).toBe(200);
    const csp = page.headers.get("content-security-policy")!;
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    const html = await page.text();
    expect(html).not.toMatch(/<script>[^<]/);
    for (const file of ["app.js", "app.css", "kvesto.css", "editor.js", "dashboard.js"]) {
      const res = await app.request(`http://kvesto.test/app/assets/${file}`);
      expect(res.status, file).toBe(200);
      expect((await res.text()).length, file).toBeGreaterThan(100);
    }
    expect((await app.request("http://kvesto.test/app/assets/other.js")).status).toBe(404);
    expect((await app.request("http://kvesto.test/app/assets/app.txt")).status).toBe(400);
    // The page names every file with a hash of its body: a browser keeps those for ever, and never meets a stale one.
    for (const [, file] of html.matchAll(/(?:href|src)="app\/assets\/([^"]+)"/g)) {
      expect(file, file).toMatch(/^[a-z]+\.[0-9a-f]{10}\.(js|css)$/);
      const res = await app.request(`http://kvesto.test/app/assets/${file}`);
      expect(res.status, file).toBe(200);
      expect(res.headers.get("cache-control"), file).toBe("public, max-age=31536000, immutable");
      const stale = file!.replace(/\.[0-9a-f]{10}\./, ".0000000000.");
      expect((await app.request(`http://kvesto.test/app/assets/${stale}`)).status, stale).toBe(404);
    }
    const hashedShell = html.match(/app\/assets\/(app\.[0-9a-f]{10}\.js)/)![1]!;
    const shellBody = await (await app.request(`http://kvesto.test/app/assets/${hashedShell}`)).text();
    // The shell loads the editor and the dashboard under their hashed names too.
    expect(shellBody).toMatch(/import\("\.\/editor\.[0-9a-f]{10}\.js"\)/);
    expect(shellBody).toMatch(/import\("\.\/dashboard\.[0-9a-f]{10}\.js"\)/);
    expect((await app.request("http://kvesto.test/app/assets/editor.js")).headers.get("cache-control")).toBe("no-cache");
    // The shell puts what the server sends into the page as text only.
    const shell = await (await app.request("http://kvesto.test/app/assets/app.js")).text();
    expect(shell).not.toContain("innerHTML");
  });
});

describe("the question library", () => {
  const element = { id: "email", type: "text", inputType: "email", title: "Your email", required: true };

  it("keeps saved questions per workspace", async () => {
    const { send, team, join } = setup();
    const a = await team("ann", "a-survey");
    const b = await team("bob", "b-survey");
    const saved = await send("POST", "/library", a.who, { name: "Email", element }, a.ws);
    expect(saved.status).toBe(201);
    const item = (await saved.json()) as { id: string; element: unknown; createdBy: string };
    expect(item.element).toEqual(element);
    expect(item.createdBy).toMatch(/^usr_/);
    const names = async (who: { cookie: string }, ws: string) => ((await (await send("GET", "/library", who, undefined, ws)).json()) as { items: { name: string }[] }).items.map((i) => i.name);
    expect(await names(a.who, a.ws)).toEqual(["Email"]);
    expect(await names(b.who, b.ws)).toEqual([]);
    // Another workspace's library is not reachable, and its items can't be deleted from outside.
    expect((await send("GET", "/library", b.who, undefined, a.ws)).status).toBe(403);
    expect((await send("DELETE", `/library/${item.id}`, b.who, undefined, b.ws)).status).toBe(404);
    // A viewer reads the library but can't change it.
    const viewer = await join(a.who, a.ws, "vi", "viewer");
    expect(await names(viewer, a.ws)).toEqual(["Email"]);
    expect((await send("POST", "/library", viewer, { name: "Nope", element }, a.ws)).status).toBe(403);
    expect((await send("DELETE", `/library/${item.id}`, viewer, undefined, a.ws)).status).toBe(403);
    expect((await send("DELETE", `/library/${item.id}`, a.who, undefined, a.ws)).status).toBe(204);
    expect(await names(a.who, a.ws)).toEqual([]);
  });

  it("refuses what is not a valid question or panel", async () => {
    const { send, team } = setup();
    const a = await team("ann", "a-survey");
    const bad = await send("POST", "/library", a.who, { name: "Bad", element: { id: "q", type: "rating", title: "Q", min: 5, max: 1 } }, a.ws);
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { issues: unknown[] }).issues.length).toBeGreaterThan(0);
    expect((await send("POST", "/library", a.who, { name: "Bad", element: { type: "nonsense" } }, a.ws)).status).toBe(400);
    const panel = { id: "group", type: "panel", title: "Group", elements: [{ id: "q1", type: "text", title: "One" }, { id: "q1", type: "text", title: "Two" }] };
    expect((await send("POST", "/library", a.who, { name: "Dup", element: panel }, a.ws)).status).toBe(400);
  });

  it("works with an admin key, for the surveys that belong to no workspace", async () => {
    const repository = drizzleRepository(createSqliteDb(":memory:"));
    const app = createApp({ repository, authorize: openAccess });
    const post = await app.request("http://kvesto.test/library", { method: "POST", body: JSON.stringify({ name: "Email", element }), headers: { "content-type": "application/json" } });
    expect(post.status).toBe(201);
    expect(((await (await app.request("http://kvesto.test/library")).json()) as { items: unknown[] }).items).toHaveLength(1);
  });
});
