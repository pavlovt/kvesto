import { createHmac, randomBytes, scryptSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { anyAuthorize, createApp, createSqliteDb, drizzleRepository, newSetupCode, oidcLogin, tokenAuth, userAuth, type CreateAppOptions, type Mail } from "../src/index.js";

const SECRET = "session-secret-for-tests";
const ORIGIN = "http://kvesto.test";
const CODE = "TEST-SETUP-CODE-0000-0000";
const PASSWORD = "correct horse battery";
const survey = (id: string) => ({ schemaVersion: 1, id, title: id, pages: [{ id: "p", elements: [{ id: "q", type: "text", title: "Q" }] }] });

afterEach(() => vi.useRealTimers());

type Who = { cookie?: string; token?: string; origin?: string | null; ip?: string };
type Body = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function setup(local: Partial<NonNullable<CreateAppOptions["localAccounts"]>> = {}, extra: Partial<CreateAppOptions> = {}) {
  const repository = drizzleRepository(createSqliteDb(":memory:"));
  const mails: Mail[] = [];
  const app = createApp({
    repository,
    publicUrl: ORIGIN,
    sendMail: (m) => void mails.push(m),
    localAccounts: { sessionSecret: SECRET, setupCode: CODE, ...local },
    ...extra,
    authorize: anyAuthorize(userAuth({ store: repository, sessionSecret: SECRET }), tokenAuth({ store: repository, workspaces: repository, adminKeys: ["admin-key"] })),
  });
  const send = async (method: string, path: string, who: Who = {}, body?: unknown, workspace?: string) => {
    const res = await app.request(`${ORIGIN}${path}`, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      headers: {
        "content-type": "application/json",
        ...(who.origin === null ? {} : { origin: who.origin ?? ORIGIN }),
        ...(who.cookie ? { cookie: who.cookie } : {}),
        ...(who.ip ? { "x-forwarded-for": who.ip } : {}),
        ...(who.token ? { authorization: `Bearer ${who.token}` } : {}),
        ...(workspace ? { "x-kvesto-workspace": workspace } : {}),
      },
    });
    const text = await res.text();
    const cookie = res.headers.get("set-cookie")?.split(";")[0] ?? "";
    return { status: res.status, headers: res.headers, text, body: (text.startsWith("{") ? JSON.parse(text) : {}) as Body, cookie };
  };
  const login = (email: string, password = PASSWORD, ip?: string) => send("POST", "/auth/local/login", ip ? { ip } : {}, { email, password });
  /** The first owner, with a workspace holding one survey. */
  const owner = async () => {
    const made = await send("POST", "/setup", {}, { code: CODE, email: "Ana@Example.com", password: PASSWORD, name: "Ana" });
    expect(made.status).toBe(201);
    const who = { cookie: made.cookie };
    const ws = (await send("POST", "/workspaces", who, { name: "Research" })).body.id as string;
    expect((await send("POST", "/surveys", who, survey("team"), ws)).status).toBe(201);
    return { who, ws, id: made.body.user.id as string };
  };
  const invite = async (who: Who, ws: string, email: string, role = "editor") =>
    (await send("POST", `/workspaces/${ws}/invitations`, who, { email, role })).body.token as string;
  /** Someone who joined through an invitation. */
  const member = async (boss: { who: Who; ws: string }, email: string, role = "editor") => {
    const made = await send("POST", "/invitations/register", {}, { token: await invite(boss.who, boss.ws, email, role), password: PASSWORD });
    expect(made.status).toBe(201);
    return { who: { cookie: made.cookie }, id: made.body.user.id as string };
  };
  return { app, repository, mails, send, login, owner, invite, member };
}

// Each password check takes a fraction of a second on purpose.
describe("local accounts (M85)", { timeout: 60_000 }, () => {
  it("are off unless asked for", async () => {
    const app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: () => true });
    expect((await app.request(`${ORIGIN}/auth/options`)).status).toBe(404);
    expect((await app.request(`${ORIGIN}/auth/local/login`, { method: "POST" })).status).toBe(404);
  });

  it("lets only someone with the setup code claim a new server, once", async () => {
    const { send, repository } = setup();
    expect((await send("GET", "/auth/options")).body).toEqual({ password: true, setupNeeded: true, externalSignIn: false });
    expect((await send("GET", "/surveys", { token: "admin-key" })).status).toBe(200);
    const account = { code: CODE, email: "ana@example.com", password: PASSWORD };
    expect((await send("POST", "/setup", {}, { ...account, code: "WRONG" })).status).toBe(403);
    expect((await send("POST", "/setup", {}, { ...account, password: "short" })).status).toBe(400);
    expect((await send("POST", "/setup", { origin: "http://evil.test" }, account)).status).toBe(403);
    expect(await repository.countUsers()).toBe(0);
    const made = await send("POST", "/setup", {}, account);
    expect(made.status).toBe(201);
    expect(made.headers.get("set-cookie")).toMatch(/HttpOnly/);
    expect(made.headers.get("set-cookie")).toMatch(/Secure/);
    expect(made.headers.get("set-cookie")).toMatch(/SameSite=Lax/);
    expect((await send("GET", "/me", { cookie: made.cookie })).body.workspaceOnly).toBe(false);
    expect((await send("GET", "/users", { cookie: made.cookie })).status).toBe(200);
    expect((await send("POST", "/surveys", { cookie: made.cookie }, survey("global"))).status).toBe(201);
    expect((await send("POST", "/setup", {}, { ...account, email: "eve@example.com" })).status).toBe(409);
    expect((await send("GET", "/auth/options")).body.setupNeeded).toBe(false);
    expect((await send("GET", "/surveys", { token: "admin-key" })).status).toBe(200);
  });

  it("makes one owner when two set up at once", async () => {
    const { send, repository } = setup();
    const results = await Promise.all(["a", "b"].map((n) => send("POST", "/setup", {}, { code: CODE, email: `${n}@example.com`, password: PASSWORD })));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await repository.countUsers()).toBe(1);
  });

  it("has no setup without a code, and limits wrong codes", async () => {
    const without = setup({ setupCode: undefined });
    expect((await without.send("POST", "/setup", {}, { code: "x", email: "a@example.com", password: PASSWORD })).status).toBe(404);
    expect((await without.send("GET", "/auth/options")).body.setupNeeded).toBe(false);
    const { send } = setup();
    const guess = () => send("POST", "/setup", {}, { code: "WRONG", email: "a@example.com", password: PASSWORD });
    for (let i = 0; i < 5; i++) expect((await guess()).status).toBe(403);
    const limited = await guess();
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(newSetupCode()).toMatch(/^([A-Z0-9]{4}-){4}[A-Z0-9]{4}$/);
    expect(newSetupCode()).not.toBe(newSetupCode());
  });

  it("signs in and out, answering a wrong password and an unknown email alike", async () => {
    const { send, login, owner } = setup();
    await owner();
    const good = await login(" ANA@example.com ".trim());
    expect(good.status).toBe(200);
    expect((await send("GET", "/me", { cookie: good.cookie })).body.user.email).toBe("ana@example.com");
    const wrong = await login("ana@example.com", "not the password");
    const unknown = await login("nobody@example.com");
    expect([wrong.status, unknown.status]).toEqual([401, 401]);
    expect(unknown.text).toBe(wrong.text);
    expect(wrong.cookie).toBe("");
    const account = { email: "ana@example.com", password: PASSWORD };
    expect((await send("POST", "/auth/local/login", { origin: "http://evil.test" }, account)).status).toBe(403);
    expect((await send("POST", "/auth/local/login", { origin: null }, account)).status).toBe(403);
    const out = await send("POST", "/auth/local/logout", { cookie: good.cookie });
    expect(out.status).toBe(204);
    expect(out.headers.get("set-cookie")).toMatch(/kvesto_session=;/);
    expect((await send("POST", "/auth/local/logout", { origin: "http://evil.test" })).status).toBe(403);
  });

  it("limits guesses at one account", async () => {
    const { login, owner } = setup();
    await owner();
    for (let i = 0; i < 10; i++) expect((await login("ana@example.com", "wrong")).status).toBe(401);
    const limited = await login("ana@example.com");
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
  });

  it("does not let one address lock the owner out from every other address (audit T10)", async () => {
    const { login, owner } = setup({}, { clientAddress: { trustProxy: 1 } });
    await owner();
    for (let i = 0; i < 10; i++) expect((await login("ana@example.com", "wrong", "6.6.6.6")).status).toBe(401);
    expect((await login("ana@example.com", PASSWORD, "6.6.6.6")).status).toBe(429);
    expect((await login("ana@example.com", PASSWORD, "7.7.7.7")).status).toBe(200);
  });

  it("creates an account from an invitation that reaches its workspace and nothing else", async () => {
    const { send, owner, invite, repository } = setup();
    const boss = await owner();
    expect((await send("POST", "/surveys", boss.who, survey("global"))).status).toBe(201);
    const token = await invite(boss.who, boss.ws, "bo@example.com", "editor");
    expect((await send("POST", "/invitations/register", {}, { token, password: "short" })).status).toBe(400);
    const long = await invite(boss.who, boss.ws, "someone.long@example.com");
    expect((await send("POST", "/invitations/register", {}, { token: long, password: "Someone.Long@example.com" })).status).toBe(400);
    expect((await send("POST", "/invitations/register", { origin: "http://evil.test" }, { token, password: PASSWORD })).status).toBe(403);
    const made = await send("POST", "/invitations/register", {}, { token, password: PASSWORD, name: "Bo" });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ user: { email: "bo@example.com", name: "Bo" }, workspace: { id: boss.ws }, role: "editor" });
    const bo = { cookie: made.cookie };

    const me = (await send("GET", "/me", bo)).body;
    expect(me.workspaceOnly).toBe(true);
    expect(me.workspaces.map((w: Body) => w.id)).toEqual([boss.ws]);
    expect((await send("GET", "/surveys", bo)).body.items.map((s: Body) => s.id)).toEqual(["team"]);
    expect((await send("GET", "/surveys/team/responses", bo)).status).toBe(200);
    expect((await send("GET", "/surveys/global/responses", bo)).status).toBe(403);
    expect((await send("POST", "/surveys", bo, survey("loose"))).status).toBe(403);
    expect((await send("GET", "/library", bo)).status).toBe(403);
    expect((await send("GET", "/users", bo)).status).toBe(403);
    expect((await send("GET", "/audit", bo)).status).toBe(403);

    expect((await send("POST", "/invitations/register", {}, { token, password: PASSWORD })).status).toBe(410);
    expect((await send("POST", "/invitations/register", {}, { token: "nope.nope", password: PASSWORD })).status).toBe(404);
    // A second invitation for someone who has an account: they sign in and accept it.
    const other = (await send("POST", "/workspaces", boss.who, { name: "Sales" })).body.id as string;
    const again = await invite(boss.who, other, "bo@example.com", "viewer");
    expect((await send("POST", "/invitations/register", {}, { token: again, password: PASSWORD })).status).toBe(409);
    expect((await send("POST", "/invitations/accept", bo, { token: again })).status).toBe(200);

    const late = await invite(boss.who, boss.ws, "cy@example.com");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 8 * 86_400_000);
    expect((await send("POST", "/invitations/register", {}, { token: late, password: PASSWORD })).status).toBe(410);
    expect(await repository.countUsers()).toBe(2);
  });

  it("ends other sessions when the password changes", async () => {
    const { send, login, owner } = setup();
    const boss = await owner();
    const second = (await login("ana@example.com")).cookie;
    const change = (who: Who, body: Body) => send("PUT", "/auth/local/password", who, body);
    expect((await change(boss.who, { current: "wrong", password: "another long password" })).status).toBe(401);
    expect((await change(boss.who, { current: PASSWORD, password: "short" })).status).toBe(400);
    expect((await change({ token: "admin-key" }, { current: PASSWORD, password: "another long password" })).status).toBe(404);
    const done = await change(boss.who, { current: PASSWORD, password: "another long password" });
    expect(done.status).toBe(204);
    expect((await send("GET", "/me", boss.who)).status).toBe(401);
    expect((await send("GET", "/me", { cookie: second })).status).toBe(401);
    expect((await send("GET", "/me", { cookie: done.cookie })).status).toBe(200);
    expect((await login("ana@example.com")).status).toBe(401);
    expect((await login("ana@example.com", "another long password")).status).toBe(200);
  });

  it("refuses a disabled account, and its old sessions stay ended", async () => {
    const { send, login, owner, member } = setup();
    const boss = await owner();
    const bo = await member(boss, "bo@example.com");
    const disable = (disabled: boolean) => send("PUT", `/users/${bo.id}/disabled`, boss.who, { disabled });
    expect((await disable(true)).status).toBe(204);
    expect((await send("GET", "/me", bo.who)).status).toBe(403);
    expect((await login("bo@example.com")).status).toBe(403);
    expect((await login("bo@example.com", "wrong")).status).toBe(401);
    expect((await disable(false)).status).toBe(204);
    expect((await send("GET", "/me", bo.who)).status).toBe(401);
    expect((await send("GET", "/me", { cookie: (await login("bo@example.com")).cookie })).status).toBe(200);
  });

  it("ends sessions started in the same millisecond, but not the one a password change or reset starts", async () => {
    // Every request below happens in one millisecond.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-11T10:00:00.000Z"));
    const { send, login, owner, member } = setup();
    const boss = await owner();
    const bo = await member(boss, "bo@example.com");
    const disable = (disabled: boolean) => send("PUT", `/users/${bo.id}/disabled`, boss.who, { disabled });
    expect((await disable(true)).status).toBe(204);
    expect((await disable(false)).status).toBe(204);
    expect((await send("GET", "/me", bo.who)).status).toBe(401);

    const second = (await login("ana@example.com")).cookie;
    const changed = await send("PUT", "/auth/local/password", boss.who, { current: PASSWORD, password: "another long password" });
    expect(changed.status).toBe(204);
    expect((await send("GET", "/me", { cookie: second })).status).toBe(401);
    expect((await send("GET", "/me", boss.who)).status).toBe(401);
    expect((await send("GET", "/me", { cookie: changed.cookie })).status).toBe(200);

    const link = (await send("POST", `/users/${bo.id}/password-reset`, { cookie: changed.cookie })).body.link as string;
    const reset = await send("POST", "/auth/local/reset", {}, { token: decodeURIComponent(link.split("#reset=")[1]!), password: "a brand new password" });
    expect(reset.status).toBe(204);
    expect((await send("GET", "/me", { cookie: reset.cookie })).status).toBe(200);
  });

  it("resets a lost password with a link a site administrator makes, once", async () => {
    const { send, login, owner, member, mails, repository } = setup();
    const boss = await owner();
    const bo = await member(boss, "bo@example.com");
    expect((await send("POST", `/users/${boss.id}/password-reset`, bo.who)).status).toBe(403);
    expect((await send("POST", "/users/usr_none/password-reset", boss.who)).status).toBe(404);
    const fromProvider = await repository.signIn({ subject: "idp|1", email: "idp@example.com" }, new Date().toISOString());
    expect((await send("POST", `/users/${fromProvider.id}/password-reset`, boss.who)).status).toBe(409);

    const made = await send("POST", `/users/${bo.id}/password-reset`, boss.who);
    expect(made.status).toBe(201);
    expect(made.body.link).toMatch(`${ORIGIN}/app#reset=`);
    expect(mails.at(-1)).toMatchObject({ to: "bo@example.com" });
    expect(mails.at(-1)!.text).toContain(made.body.link);
    const token = decodeURIComponent(made.body.link.split("#reset=")[1]);
    const reset = (body: Body, who: Who = {}) => send("POST", "/auth/local/reset", who, body);
    expect((await reset({ token: `${bo.id}.wrong`, password: "a brand new password" })).status).toBe(404);
    expect((await reset({ token, password: "short" })).status).toBe(400);
    expect((await reset({ token, password: "a brand new password" }, { origin: "http://evil.test" })).status).toBe(403);
    const done = await reset({ token, password: "a brand new password" });
    expect(done.status).toBe(204);
    expect((await send("GET", "/me", { cookie: done.cookie })).status).toBe(200);
    expect((await send("GET", "/me", bo.who)).status).toBe(401);
    expect((await reset({ token, password: "yet another password" })).status).toBe(410);
    expect((await login("bo@example.com", "a brand new password")).status).toBe(200);

    const second = decodeURIComponent((await send("POST", `/users/${bo.id}/password-reset`, boss.who)).body.link.split("#reset=")[1]);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 25 * 3_600_000);
    expect((await reset({ token: second, password: "yet another password" })).status).toBe(410);
  });

  it("never sends a password hash anywhere, and writes what happened to the audit log", async () => {
    const { app, send, login, owner, member, repository } = setup();
    const boss = await owner();
    await member(boss, "bo@example.com");
    await login("ana@example.com", "wrong");
    for (const path of ["/users", "/me", `/workspaces/${boss.ws}/members`]) expect((await send("GET", path, boss.who)).text).not.toMatch(/scrypt|passwordHash|resetHash/);
    expect(JSON.stringify(await repository.listUsers())).not.toMatch(/scrypt|passwordHash|resetHash/);
    await app.audit.flush();
    const entries = await repository.listAudit({ limit: 100 });
    expect(entries.map((e) => `${e.action} ${e.status}`)).toEqual(expect.arrayContaining(["account:setup 201", "account:register 201", "account:sign-in 401"]));
    expect(entries.find((e) => e.action === "account:setup")!.actor).toBe(`user:${boss.id}`);
    expect(JSON.stringify(entries)).not.toContain(PASSWORD);
  });

  it("re-hashes a password stored with weaker settings at the next sign-in", async () => {
    const { login, owner, repository } = setup();
    const boss = await owner();
    const salt = randomBytes(16);
    const old = `scrypt$16384$8$1$${salt.toString("base64url")}$${scryptSync(PASSWORD, salt, 32, { N: 16384, r: 8, p: 1 }).toString("base64url")}`;
    await repository.setPassword(boss.id, old, null);
    expect((await login("ana@example.com")).status).toBe(200);
    expect((await repository.localCredentials("ana@example.com"))!.passwordHash).toMatch(/^scrypt\$32768\$8\$3\$/);
    expect((await login("ana@example.com")).status).toBe(200);
  });

  it("accepts a local session only through userAuth, and never makes an account from one", async () => {
    const { send, owner, repository } = setup();
    const boss = await owner();
    const plain = createApp({
      repository,
      authorize: oidcLogin({ issuer: "http://idp.test", clientId: "c", redirectUri: `${ORIGIN}/auth/callback`, sessionSecret: SECRET, role: () => "owner" }).authorize,
    });
    expect((await plain.request(`${ORIGIN}/surveys`, { headers: { cookie: boss.who.cookie } })).status).toBe(401);
    const body = Buffer.from(JSON.stringify({ sub: "local:usr_ghost", role: "owner", iat: Date.now(), exp: Math.floor(Date.now() / 1000) + 60 })).toString("base64url");
    const ghost = `kvesto_session=${body}.${createHmac("sha256", SECRET).update(body).digest("base64url")}`;
    expect((await send("GET", "/me", { cookie: ghost })).status).toBe(401);
    expect(await repository.countUsers()).toBe(1);
  });
});
