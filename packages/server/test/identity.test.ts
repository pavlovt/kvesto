import { generateKeyPairSync, sign } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  anyAuthorize,
  createApp,
  createSqliteDb,
  drizzleRepository,
  KVESTO_ACTIONS,
  oidcLogin,
  ROLE_ACTIONS,
  ROLES,
  tokenAuth,
  userAuth,
  type KvestoAction,
  type OidcOptions,
  type Role,
} from "../src/index.js";

const survey = { schemaVersion: 1, id: "team", title: "Team", pages: [{ id: "p", elements: [{ id: "q", type: "text", title: "Q" }] }] };
const ADMIN = "admin-key-for-tests";

function setup() {
  const repository = drizzleRepository(createSqliteDb(":memory:"));
  const app = createApp({ repository, authorize: tokenAuth({ store: repository, adminKeys: [ADMIN] }) });
  const send = (method: string, path: string, token: string | null, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(`http://kvesto.test${path}`, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    });
  const token = async (body: Record<string, unknown>) => (await (await send("POST", "/tokens", ADMIN, { name: "t", ...body })).json()) as { token: string; id: string };
  return { app, repository, send, token };
}

/** One request that needs each admin action. */
const PROBES: [KvestoAction, string, string, unknown?][] = [
  ["survey:list", "GET", "/surveys"],
  ["survey:write", "PUT", "/surveys/team", survey],
  ["response:read", "GET", "/surveys/team/responses"],
  ["response:delete", "DELETE", "/surveys/team/responses/none"],
  ["webhook:manage", "GET", "/surveys/team/webhooks"],
  ["token:manage", "GET", "/tokens"],
];

afterEach(() => vi.useRealTimers());

describe("roles and scoped tokens", () => {
  it("lets each role do exactly its actions", async () => {
    const { send, token } = setup();
    await send("POST", "/surveys", ADMIN, survey);
    for (const role of ROLES) {
      const { token: t } = await token({ role });
      for (const [action, method, path, body] of PROBES) {
        const status = (await send(method, path, t, body)).status;
        const allowed = ROLE_ACTIONS[role].includes(action);
        expect([role, action, allowed ? status !== 403 && status !== 401 : status === 403]).toEqual([role, action, true]);
      }
    }
    expect(ROLE_ACTIONS.owner).toEqual(KVESTO_ACTIONS);
  });

  it("shows a token once and stores only its hash", async () => {
    const { send, token, repository } = setup();
    const made = await token({ role: "viewer" });
    // The secret is base64url and may contain "_", so take it by position, not by splitting on "_".
    const secret = made.token.match(/^kvt_\w{16}_([\w-]{43})$/)?.[1];
    expect(secret).toHaveLength(43);
    const list = await (await send("GET", "/tokens", ADMIN)).json();
    expect(JSON.stringify(list)).not.toContain(secret);
    expect((await repository.findToken(made.id))!.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(list.items[0]).toMatchObject({ id: made.id, actions: ROLE_ACTIONS.viewer, revokedAt: null });
  });

  it("refuses an expired token and a revoked one", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { send, token } = setup();
    const short = await token({ role: "viewer", expiresInDays: 1 });
    expect((await send("GET", "/surveys", short.token)).status).toBe(200);
    vi.setSystemTime(Date.now() + 2 * 86_400_000);
    const expired = await send("GET", "/surveys", short.token);
    expect(expired.status).toBe(401);
    expect((await expired.json()).error).toContain("expired");

    const forever = await token({ role: "viewer", expiresInDays: 0 });
    expect((await send("GET", "/surveys", forever.token)).status).toBe(200);
    expect((await send("DELETE", `/tokens/${forever.id}`, ADMIN)).status).toBe(204);
    const revoked = await send("GET", "/surveys", forever.token);
    expect(revoked.status).toBe(401);
    expect((await revoked.json()).error).toContain("revoked");
    expect((await send("GET", "/surveys", forever.token.slice(0, -2) + "xx")).status).toBe(401);
  });

  it("limits a token to its surveys and its own actions", async () => {
    const { send, token } = setup();
    await send("POST", "/surveys", ADMIN, survey);
    await send("POST", "/surveys", ADMIN, { ...survey, id: "other" });
    const scoped = await token({ actions: ["response:read"], surveyIds: ["team"] });
    expect((await send("GET", "/surveys/team/responses", scoped.token)).status).toBe(200);
    expect((await send("GET", "/surveys/other/responses", scoped.token)).status).toBe(403);
    expect((await send("GET", "/surveys", scoped.token)).status).toBe(403);
    expect((await send("PUT", "/surveys/team", scoped.token, survey)).status).toBe(403);
    // Respondents need no token.
    expect((await send("POST", "/surveys/team/responses", null, { answers: { q: "hi" } })).status).toBe(201);
  });
});

describe("tokens made with a token (audit S6a)", () => {
  const make = (send: ReturnType<typeof setup>["send"], by: string, body: Record<string, unknown>) => send("POST", "/tokens", by, { name: "made", ...body });

  it("gives a new token no more actions than the token that makes it", async () => {
    const { send, token } = setup();
    const manager = await token({ actions: ["token:manage"] });
    for (const body of [{ role: "owner" }, { role: "viewer" }, {}, { actions: ["token:manage", "survey:write"] }, { actions: KVESTO_ACTIONS }]) {
      const res = await make(send, manager.token, { ...body, expiresInDays: 30 });
      expect([body, res.status]).toEqual([body, 403]);
      expect((await res.json()).error).toContain("can't do more than the token that makes it");
    }
    const same = await make(send, manager.token, { actions: ["token:manage"], expiresInDays: 30 });
    expect(same.status).toBe(201);
    expect(await same.json()).toMatchObject({ actions: ["token:manage"] });

    const editor = await token({ role: "editor" });
    expect((await make(send, editor.token, { role: "editor" })).status).toBe(403); // no token:manage: the guard refuses
    const owner = await token({ role: "owner" });
    const fewer = await make(send, owner.token, { actions: ["survey:read", "token:manage"] });
    expect(fewer.status).toBe(201);
    const { token: child } = (await fewer.json()) as { token: string };
    expect((await make(send, child, { actions: ["survey:read"] })).status).toBe(201);
    expect((await make(send, child, { actions: ["survey:read", "survey:write"] })).status).toBe(403);
  });

  it("never lets a token that expires make one that lives longer, or forever", async () => {
    const { send, token, repository } = setup();
    const short = await token({ role: "owner", expiresInDays: 10 });
    const callerExpiry = (await repository.findToken(short.id))!.expiresAt!;
    const forever = await make(send, short.token, { role: "viewer", expiresInDays: 0 });
    expect(forever.status).toBe(403);
    expect((await forever.json()).error).toContain("outlive");
    expect((await make(send, short.token, { role: "viewer", expiresInDays: 11 })).status).toBe(403);
    const shorter = await make(send, short.token, { role: "viewer", expiresInDays: 5 });
    expect(shorter.status).toBe(201);
    // Unasked, it gets what is left of the caller's life, not the default 90 days.
    const unasked = await make(send, short.token, { role: "viewer" });
    expect(unasked.status).toBe(201);
    expect(((await unasked.json()) as { expiresAt: string }).expiresAt).toBe(callerExpiry);

    // A token that never expires may make one that never expires.
    const lasting = await token({ role: "owner", expiresInDays: 0 });
    expect((await make(send, lasting.token, { role: "owner", expiresInDays: 0 })).status).toBe(201);
  });

  it("keeps an admin key free to make any token", async () => {
    const { send } = setup();
    for (const body of [{ role: "owner", expiresInDays: 0 }, { actions: KVESTO_ACTIONS, expiresInDays: 3650 }, { role: "viewer" }]) {
      expect((await make(send, ADMIN, body)).status).toBe(201);
    }
  });
});

describe("OpenID Connect sign-in", () => {
  const ISSUER = "https://id.test";
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" };
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const idToken = (claims: Record<string, unknown>, key = privateKey) => {
    const head = `${b64({ alg: "RS256", kid: "k1", typ: "JWT" })}.${b64(claims)}`;
    return `${head}.${sign("RSA-SHA256", Buffer.from(head), key).toString("base64url")}`;
  };

  function provider(claimsFor: (nonce: string) => Record<string, unknown>) {
    let nonce = "";
    const fetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("/.well-known/openid-configuration")) {
        return Response.json({ authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/jwks` });
      }
      if (u === `${ISSUER}/jwks`) return Response.json({ keys: [jwk] });
      if (u === `${ISSUER}/token`) {
        const form = new URLSearchParams(String(init?.body));
        if (form.get("code") !== "good-code" || !form.get("code_verifier")) return new Response("no", { status: 400 });
        return Response.json({ id_token: idToken(claimsFor(nonce)) });
      }
      return new Response("?", { status: 404 });
    });
    return { fetch, setNonce: (n: string) => (nonce = n) };
  }

  function setupLogin(
    claimsFor: (nonce: string) => Record<string, unknown>,
    issuer = ISSUER,
    redirectUri = "http://kvesto.test/auth/callback",
    extra: Partial<OidcOptions> & { users?: boolean; userRole?: OidcOptions["role"] } = {},
  ) {
    const p = provider(claimsFor);
    const { users, userRole, ...more } = extra;
    const login = oidcLogin({
      issuer,
      clientId: "kvesto",
      clientSecret: "s3cret",
      redirectUri,
      sessionSecret: "session-secret-for-tests",
      role: (claims) => (claims.email === "ed@example.com" ? "editor" : claims.email === "vi@example.com" ? "viewer" : null),
      fetch: p.fetch as unknown as typeof fetch,
      ...more,
    });
    const repository = drizzleRepository(createSqliteDb(":memory:"));
    const first = users ? userAuth({ store: repository, sessionSecret: "session-secret-for-tests", ...(userRole ? { role: userRole } : {}) }) : login.authorize;
    const app = createApp({ repository, authorize: anyAuthorize(first, tokenAuth({ store: repository, workspaces: repository })) });
    app.route("/", login.routes);
    /** Signs in through the mocked provider; returns the session cookie. */
    const signIn = async (code = "good-code") => {
      const start = await app.request("http://kvesto.test/auth/login");
      expect(start.status).toBe(302);
      const to = new URL(start.headers.get("location")!);
      expect(to.origin + to.pathname).toBe(`${ISSUER}/authorize`);
      expect(to.searchParams.get("code_challenge_method")).toBe("S256");
      p.setNonce(to.searchParams.get("nonce")!);
      const flow = start.headers.get("set-cookie")!.split(";")[0]!;
      expect(start.headers.get("set-cookie")).toMatch(/HttpOnly/i);
      const back = await app.request(`http://kvesto.test/auth/callback?code=${code}&state=${to.searchParams.get("state")}`, { headers: { cookie: flow } });
      return { back, cookie: (back.headers.get("set-cookie") ?? "").split(", ").find((c) => c.startsWith("kvesto_session="))?.split(";")[0] };
    };
    return { app, repository, signIn };
  }

  const good = (nonce: string, email = "ed@example.com") => ({ iss: ISSUER, aud: "kvesto", sub: "u1", email, nonce, exp: Math.floor(Date.now() / 1000) + 300 });

  it("signs in, sets a secure session cookie and allows the role's actions", async () => {
    const { app, signIn } = setupLogin((n) => good(n));
    const { back, cookie } = await signIn();
    expect(back.status).toBe(302);
    expect(back.headers.get("set-cookie")).toMatch(/kvesto_session=.*HttpOnly.*Secure.*SameSite=Lax/i);
    const me = await (await app.request("http://kvesto.test/auth/me", { headers: { cookie: cookie! } })).json();
    expect(me).toMatchObject({ sub: "u1", email: "ed@example.com", role: "editor" });
    const put = await app.request("http://kvesto.test/surveys/team", {
      method: "PUT",
      body: JSON.stringify(survey),
      headers: { cookie: cookie!, "content-type": "application/json", origin: "http://kvesto.test" },
    });
    expect(put.status).toBe(200);
    expect((await app.request("http://kvesto.test/tokens", { headers: { cookie: cookie! } })).status).toBe(403);
  });

  it("signs in with an issuer whose name ends in a slash (as Auth0's does)", async () => {
    const { back } = await setupLogin((n) => ({ ...good(n), iss: `${ISSUER}/` }), `${ISSUER}/`).signIn();
    expect(back.status).toBe(302);
    // The ID token's issuer must still match exactly.
    expect((await setupLogin((n) => good(n), `${ISSUER}/`).signIn()).back.status).toBe(401);
  });

  it("doesn't take the sign-in flow cookie for a session", async () => {
    const { app } = setupLogin((n) => good(n));
    const start = await app.request("http://kvesto.test/auth/login");
    const flow = start.headers.get("set-cookie")!.split(";")[0]!.replace(/^kvesto_oidc=/, "");
    const headers = { cookie: `kvesto_session=${flow}` };
    expect((await app.request("http://kvesto.test/auth/me", { headers })).status).toBe(401);
    expect((await app.request("http://kvesto.test/surveys", { headers })).status).toBe(401);
  });

  it("signs out a session signed with the secret as it is (0.6), and signing in again works (M93)", async () => {
    const { oldSessionCookie } = await import("./legacy-keys.js");
    for (const users of [false, true]) {
      const { app, signIn } = setupLogin((n) => good(n), ISSUER, undefined, { users });
      const old = { cookie: oldSessionCookie("session-secret-for-tests", { sub: "u1", email: "ed@example.com", role: "editor", iat: Date.now(), exp: Math.floor(Date.now() / 1000) + 3600 }) };
      const me = await app.request("http://kvesto.test/auth/me", { headers: old });
      expect(me.status).toBe(401);
      expect(await me.json()).toEqual({ error: "Not signed in" });
      const list = await app.request("http://kvesto.test/surveys", { headers: old });
      expect(list.status).toBe(401);
      expect(await list.json()).toEqual({ error: "Please sign in" });
      const { back, cookie } = await signIn();
      expect(back.status).toBe(302);
      expect((await app.request("http://kvesto.test/surveys", { headers: { cookie: cookie! } })).status).toBe(200);
    }
  });

  it("refuses cookie writes from another site (CSRF)", async () => {
    const { app, signIn } = setupLogin((n) => good(n));
    const { cookie } = await signIn();
    const write = (headers: Record<string, string>) =>
      app.request("http://kvesto.test/surveys/team", { method: "PUT", body: JSON.stringify(survey), headers: { cookie: cookie!, "content-type": "application/json", ...headers } });
    const evil = await write({ origin: "https://evil.test" });
    expect(evil.status).toBe(403);
    expect((await evil.json()).error).toBe("Cross-site request refused");
    expect((await write({})).status).toBe(403);
    expect((await write({ "sec-fetch-site": "same-origin" })).status).toBe(200);
    // Reading doesn't need the check.
    expect((await app.request("http://kvesto.test/surveys", { headers: { cookie: cookie!, origin: "https://evil.test" } })).status).toBe(200);
  });

  it("accepts writes from the public origin behind a proxy that ends HTTPS", async () => {
    // The browser sends `Origin: https://…`, but the proxy talks plain HTTP to the server.
    const { app, signIn } = setupLogin((n) => good(n), ISSUER, "https://kvesto.test/auth/callback");
    const { cookie } = await signIn();
    const headers = { cookie: cookie!, "content-type": "application/json", origin: "https://kvesto.test" };
    expect((await app.request("http://kvesto.test/surveys/team", { method: "PUT", body: JSON.stringify(survey), headers })).status).toBe(200);
    expect((await app.request("http://kvesto.test/auth/logout", { method: "POST", headers })).status).toBe(204);
  });

  it("refuses a bad state, a bad code, a wrong nonce, audience or expiry, and an account without a role", async () => {
    const { app } = setupLogin((n) => good(n));
    expect((await app.request("http://kvesto.test/auth/callback?code=good-code&state=x")).status).toBe(400);
    expect((await setupLogin((n) => good(n)).signIn("bad-code")).back.status).toBe(401);
    expect((await setupLogin((n) => ({ ...good(n), nonce: "other" })).signIn()).back.status).toBe(401);
    expect((await setupLogin((n) => ({ ...good(n), aud: "someone-else" })).signIn()).back.status).toBe(401);
    expect((await setupLogin((n) => ({ ...good(n), exp: 1 })).signIn()).back.status).toBe(401);
    expect((await setupLogin((n) => good(n, "stranger@example.com")).signIn()).back.status).toBe(403);
  });

  it("refuses an ID token without a usable sub", async () => {
    for (const sub of [undefined, "", 7, null]) {
      const { back } = await setupLogin((n) => ({ ...good(n), sub })).signIn();
      expect(back.status).toBe(401);
    }
  });

  it("doesn't trust an email the provider says is unverified (as `false` or \"false\")", async () => {
    for (const email_verified of [false, "false"]) {
      // The role hook only grants ed@example.com: without a trusted email there is no role.
      expect((await setupLogin((n) => ({ ...good(n), email_verified })).signIn()).back.status).toBe(403);
    }
    // Some providers never send the claim: by default the email is then trusted.
    for (const email_verified of [true, "true", undefined]) {
      const { app, signIn } = setupLogin((n) => ({ ...good(n), email_verified }));
      const { back, cookie } = await signIn();
      expect(back.status).toBe(302);
      expect(await (await app.request("http://kvesto.test/auth/me", { headers: { cookie: cookie! } })).json()).toMatchObject({ email: "ed@example.com" });
    }
  });

  it("with requireVerifiedEmail, also doesn't trust an email without the claim", async () => {
    const strict = { requireVerifiedEmail: true };
    expect((await setupLogin((n) => good(n), ISSUER, undefined, strict).signIn()).back.status).toBe(403);
    expect((await setupLogin((n) => ({ ...good(n), email_verified: true }), ISSUER, undefined, strict).signIn()).back.status).toBe(302);
  });

  it("doesn't let an unverified email accept an invitation sent to that address", async () => {
    const claims = (email_verified: unknown) => (n: string) => ({ ...good(n, "victim@example.com"), sub: "attacker", email_verified });
    for (const [email_verified, status] of [[false, 403], ["false", 403], [true, 200]] as const) {
      const { app, repository, signIn } = setupLogin(claims(email_verified), ISSUER, undefined, { users: true, role: () => "viewer" });
      const owner = await repository.signIn({ subject: "owner" }, new Date().toISOString());
      const workspace = await repository.createWorkspace({ name: "Team", slug: "team" }, owner.id, new Date().toISOString());
      const { token } = await repository.createInvitation({ workspaceId: workspace!.id, email: "victim@example.com", role: "editor", createdBy: owner.id }, new Date().toISOString());
      const { cookie } = await signIn();
      const accept = await app.request("http://kvesto.test/invitations/accept", {
        method: "POST",
        body: JSON.stringify({ token }),
        headers: { cookie: cookie!, "content-type": "application/json", origin: "http://kvesto.test" },
      });
      expect(accept.status, `email_verified: ${email_verified}`).toBe(status);
    }
  });

  it("checks the role again on each request with userAuth's `role`, so a change to the admin list applies at once (F15)", async () => {
    let now: Role | null = "owner";
    const role: OidcOptions["role"] = (claims) => (claims.email === "ed@example.com" ? now : null);
    const { app, signIn } = setupLogin((n) => good(n), ISSUER, undefined, { users: true, role, userRole: role });
    const { cookie } = await signIn();
    const get = (path: string) => app.request(`http://kvesto.test${path}`, { headers: { cookie: cookie! } });
    expect((await get("/audit")).status).toBe(200);
    now = "viewer"; // taken off the admin list: the same cookie now has the default role
    expect((await get("/audit")).status).toBe(403);
    expect((await get("/surveys")).status).toBe(200);
    now = null; // refused altogether
    const refused = await get("/surveys");
    expect(refused.status).toBe(403);
    expect((await refused.json()).error).toBe("This account has no access");
  });

  it("checks the role again on each request with oidcLogin's `recheckRole` (F15)", async () => {
    let now: Role | null = "editor";
    const role: OidcOptions["role"] = (claims) => (claims.email === "ed@example.com" ? now : null);
    const { app, signIn } = setupLogin((n) => good(n), ISSUER, undefined, { role, recheckRole: true });
    const { cookie } = await signIn();
    const put = () =>
      app.request("http://kvesto.test/surveys/team", { method: "PUT", body: JSON.stringify(survey), headers: { cookie: cookie!, "content-type": "application/json", origin: "http://kvesto.test" } });
    const me = () => app.request("http://kvesto.test/auth/me", { headers: { cookie: cookie! } });
    expect((await put()).status).toBe(200);
    now = "viewer";
    expect((await put()).status).toBe(403);
    expect(await (await me()).json()).toMatchObject({ sub: "u1", role: "viewer" });
    now = null;
    expect((await app.request("http://kvesto.test/surveys", { headers: { cookie: cookie! } })).status).toBe(403);
    expect((await me()).status).toBe(401);
  });

  it("refuses an ID token that is not valid yet (nbf)", async () => {
    const { verifyIdToken } = await import("../src/index.js");
    const opts = { jwks: { keys: [jwk] }, issuer: ISSUER, clientId: "kvesto", nonce: "n" };
    const soon = Math.floor(Date.now() / 1000) + 3600;
    await expect(verifyIdToken(idToken({ ...good("n"), nbf: soon }), opts)).rejects.toThrow("not valid yet");
    await expect(verifyIdToken(idToken({ ...good("n"), nbf: Math.floor(Date.now() / 1000) - 5 }), opts)).resolves.toMatchObject({ sub: "u1" });
  });

  it("refuses a sign-in flow cookie without text for state, nonce and verifier", async () => {
    const { createHmac } = await import("node:crypto");
    const { purposeKey } = await import("../src/keys.js");
    const { oidcLogin: make } = await import("../src/index.js");
    const app = make({ issuer: ISSUER, clientId: "kvesto", redirectUri: "http://kvesto.test/auth/callback", sessionSecret: "session-secret-for-tests", role: () => "viewer", fetch: provider((n) => good(n)).fetch as unknown as typeof fetch }).routes;
    const body = b64({ exp: Math.floor(Date.now() / 1000) + 600 });
    const cookie = `kvesto_oidc=${body}.${createHmac("sha256", purposeKey("session-secret-for-tests", "oidc-flow")).update(body).digest("base64url")}`;
    const back = await app.request("http://kvesto.test/auth/callback?code=good-code", { headers: { cookie } });
    expect(back.status).toBe(400);
  });

  it("gives up on a provider that doesn't answer", async () => {
    const hang = vi.fn((_url: string | URL, init?: RequestInit) => new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted")))));
    const { oidcLogin: make } = await import("../src/index.js");
    const login = make({ issuer: ISSUER, clientId: "kvesto", redirectUri: "http://kvesto.test/auth/callback", sessionSecret: "s", role: () => "viewer", fetch: hang as unknown as typeof fetch, timeoutMs: 50 });
    const app = new (await import("@hono/zod-openapi")).OpenAPIHono();
    app.route("/", login.routes);
    app.onError((_e, c) => c.json({ error: "x" }, 502));
    const started = Date.now();
    expect((await app.request("http://kvesto.test/auth/login")).status).toBe(502);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("refuses an ID token signed with another key", async () => {
    const { verifyIdToken } = await import("../src/index.js");
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    const token = idToken(good("n"), other);
    await expect(verifyIdToken(token, { jwks: { keys: [jwk] }, issuer: ISSUER, clientId: "kvesto", nonce: "n" })).rejects.toThrow("signature");
    await expect(verifyIdToken(idToken(good("n")), { jwks: { keys: [jwk] }, issuer: ISSUER, clientId: "kvesto", nonce: "n" })).resolves.toMatchObject({ sub: "u1" });
  });
});
