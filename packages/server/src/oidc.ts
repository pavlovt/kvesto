/**
 * Sign-in with OpenID Connect, kept in a signed session cookie (no user
 * table), and an `authorize` for those sessions with CSRF protection on
 * writes. Mount the routes next to the API: `app.route("/", login.routes)`.
 */
import { createHash, createHmac, createPublicKey, randomBytes, timingSafeEqual, verify, type JsonWebKey } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { RESPONDENT_ACTIONS, type Authorize } from "./auth.js";
import { ROLE_ACTIONS, type Role } from "./tokens.js";
import { setActor } from "./audit.js";
import { purposeKey } from "./keys.js";
import * as api from "./routes.js";

export interface OidcOptions {
  /** The provider's issuer URL; its `/.well-known/openid-configuration` is read. */
  issuer: string;
  clientId: string;
  clientSecret?: string;
  /** This server's callback URL, registered with the provider (ends in `/auth/callback`). */
  redirectUri: string;
  scopes?: string[];
  /**
   * The role for a signed-in person, from the ID token's claims (email, groups…); null refuses them. An email the
   * provider hasn't verified is left out of the claims (see `requireVerifiedEmail`).
   */
  role: (claims: Record<string, unknown>) => Role | null | Promise<Role | null>;
  /**
   * A long random string: the session cookie and the sign-in flow cookie are signed with keys derived from it, one for
   * each (M93).
   */
  sessionSecret: string;
  /** How long a session lasts. Default 8 hours. */
  sessionSeconds?: number;
  /** Where to go after signing in. Default "/". */
  afterLogin?: string;
  /**
   * Origins (besides the server's own and `redirectUri`'s) whose pages may write with the session, such as the
   * editor's.
   */
  trustedOrigins?: string[];
  /**
   * The email is trusted (for `role`, the session, and so accepting invitations) unless the provider says
   * `email_verified: false`. With this set, it must also say `email_verified: true`: for providers that always
   * send the claim. Default false, since some providers never send it.
   */
  requireVerifiedEmail?: boolean;
  /**
   * Call `role` again on each request (`authorize` and `/auth/me`) with the claims the session keeps: `sub`, `email`
   * and `name`. Then a change to who is an admin applies at once, not at the next sign-in, and null ends the session.
   * Leave it off when `role` reads other claims (groups…), which the session doesn't keep: the role from sign-in then
   * holds for `sessionSeconds`. Default false.
   */
  recheckRole?: boolean;
  fetch?: typeof fetch;
  /** How long discovery, the token request and the key request may each take, in ms. Default 10000. */
  timeoutMs?: number;
}

export interface Session {
  sub: string;
  email?: string;
  name?: string;
  role: Role;
  exp: number;
  /** When it was issued, in ms: `userAuth` refuses sessions older than the account's last password change. */
  iat?: number;
}

const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64url");
const SESSION = "kvesto_session";
const FLOW = "kvesto_oidc";
const COOKIE = { httpOnly: true, secure: true, sameSite: "Lax" as const, path: "/" };
/** A session subject starting with this is a local account of this server (M85), never a provider's. */
export const LOCAL_SUBJECT = "local:";

/** `key`: the session's or the sign-in flow's (`purposeKey`), never the secret itself, so neither passes for the other. */
function signed(key: Buffer, value: object): string {
  const body = b64(JSON.stringify(value));
  return `${body}.${createHmac("sha256", key).update(body).digest("base64url")}`;
}
function unsigned<T>(key: Buffer, cookie: string | undefined): T | null {
  if (!cookie) return null;
  const [body = "", sig = ""] = cookie.split(".");
  const expected = Buffer.from(createHmac("sha256", key).update(body).digest("base64url"));
  // Compared as bytes: a signature with a character of several bytes would make `timingSafeEqual` throw.
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const value = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as T & { exp?: number };
    return typeof value.exp === "number" && value.exp * 1000 > Date.now() ? value : null;
  } catch {
    return null;
  }
}

/** Checks an ID token's signature against the provider's keys, and its issuer, audience, expiry and nonce. */
export async function verifyIdToken(
  token: string,
  { jwks, issuer, clientId, nonce, now = Date.now() }: { jwks: { keys: (JsonWebKey & { kid?: string })[] }; issuer: string; clientId: string; nonce: string; now?: number },
): Promise<Record<string, unknown>> {
  const [h = "", p = "", s = ""] = token.split(".");
  const header = JSON.parse(Buffer.from(h, "base64url").toString()) as { alg?: string; kid?: string };
  const algs: Record<string, string> = { RS256: "RSA-SHA256", ES256: "SHA256" };
  if (!header.alg || !algs[header.alg]) throw new Error(`ID token algorithm ${header.alg} is not allowed`);
  const jwk = jwks.keys.find((k) => !header.kid || k.kid === header.kid);
  if (!jwk) throw new Error("No provider key for the ID token");
  const key = createPublicKey({ key: jwk, format: "jwk" });
  const ok = verify(algs[header.alg]!, Buffer.from(`${h}.${p}`), header.alg === "ES256" ? { key, dsaEncoding: "ieee-p1363" } : key, Buffer.from(s, "base64url"));
  if (!ok) throw new Error("The ID token's signature is wrong");
  const claims = JSON.parse(Buffer.from(p, "base64url").toString()) as Record<string, unknown>;
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== issuer) throw new Error("The ID token is from another issuer");
  if (!aud.includes(clientId)) throw new Error("The ID token is for another client");
  if (typeof claims.exp !== "number" || claims.exp * 1000 <= now) throw new Error("The ID token has expired");
  if (claims.nbf !== undefined && (typeof claims.nbf !== "number" || claims.nbf * 1000 > now)) throw new Error("The ID token is not valid yet");
  if (claims.nonce !== nonce) throw new Error("The ID token's nonce doesn't match");
  return claims;
}

/**
 * Sets the session cookie, for `oidcLogin` and local accounts alike. `endedAt` is when the request just ended the
 * user's other sessions: the new one is dated after it, since ending covers every session issued up to that
 * millisecond, also this one if it were dated the same.
 */
export function issueSession(c: Context, secret: string, session: Omit<Session, "exp" | "iat">, seconds: number, endedAt?: number): void {
  const now = Date.now();
  const iat = endedAt === undefined ? now : Math.max(now, endedAt + 1);
  setCookie(c, SESSION, signed(purposeKey(secret, "session"), { ...session, iat, exp: Math.floor(now / 1000) + seconds }), { ...COOKIE, maxAge: seconds });
}
export function clearSession(c: Context): void {
  deleteCookie(c, SESSION, { path: "/" });
}

/**
 * The session in the request's cookie, if it is valid. `secret` is the `sessionSecret`: the cookie is signed with the
 * session key derived from it, so one signed with the secret itself (before M93) is refused, and the person signs in again.
 */
export function sessionOf(c: Context, secret: string): Session | null {
  const session = unsigned<Session>(purposeKey(secret, "session"), getCookie(c, SESSION));
  // The sign-in flow cookie has a key of its own; only a value with a user and a known role is a session all the same.
  return session && typeof session.sub === "string" && Object.hasOwn(ROLE_ACTIONS, session.role) ? session : null;
}

/**
 * Whether a write with cookies comes from a page that may make it: the `Origin` (or, without one,
 * `Sec-Fetch-Site: same-origin`) must be this server's or a trusted origin.
 */
export function sameOriginWrite(c: Context, trusted: readonly string[] = []): boolean {
  if (["GET", "HEAD", "OPTIONS"].includes(c.req.method)) return true;
  const origin = c.req.header("origin");
  if (origin) return origin === new URL(c.req.url).origin || trusted.includes(origin);
  return c.req.header("sec-fetch-site") === "same-origin";
}

export function oidcLogin(options: OidcOptions): { routes: OpenAPIHono; authorize: Authorize } {
  const rawFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  // A provider that never answers must not hold a request open for ever.
  const doFetch: typeof fetch = (input, init) => rawFetch(input, { ...init, signal: AbortSignal.timeout(options.timeoutMs ?? 10_000) });
  // Without the trailing slash to build URLs; ID tokens are checked against the issuer exactly as configured.
  const issuer = options.issuer.replace(/\/+$/, "");
  let discovery: Promise<{ authorization_endpoint: string; token_endpoint: string; jwks_uri: string; end_session_endpoint?: string }> | null = null;
  const discover = () =>
    (discovery ??= doFetch(`${issuer}/.well-known/openid-configuration`).then(async (r) => {
      if (!r.ok) throw new Error(`OpenID discovery failed: HTTP ${r.status}`);
      return r.json();
    })).catch((e) => {
      discovery = null;
      throw e;
    });
  // `redirectUri` is the address browsers use. Behind a proxy that ends HTTPS, the server's own request URL says http.
  const trusted = [new URL(options.redirectUri).origin, ...(options.trustedOrigins ?? [])];
  const routes = new OpenAPIHono();
  const flowKey = purposeKey(options.sessionSecret, "oidc-flow");
  /** The session with its role now (see `recheckRole`); null when the person has no access any more. */
  const current = async (session: Session): Promise<Session | null> => {
    if (!options.recheckRole || session.sub.startsWith(LOCAL_SUBJECT)) return session;
    const role = await options.role({ sub: session.sub, email: session.email, name: session.name });
    return role ? { ...session, role } : null;
  };

  routes.openapi(api.oidcLoginStart, async (c) => {
    const config = await discover();
    const state = b64(randomBytes(16));
    const nonce = b64(randomBytes(16));
    const verifier = b64(randomBytes(32));
    setCookie(c, FLOW, signed(flowKey, { state, nonce, verifier, exp: Math.floor(Date.now() / 1000) + 600 }), { ...COOKIE, maxAge: 600 });
    const url = new URL(config.authorization_endpoint);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: options.clientId,
      redirect_uri: options.redirectUri,
      scope: (options.scopes ?? ["openid", "email", "profile"]).join(" "),
      state,
      nonce,
      code_challenge: b64(createHash("sha256").update(verifier).digest()),
      code_challenge_method: "S256",
    }).toString();
    return c.redirect(url.toString(), 302);
  });

  routes.openapi(api.oidcCallback, async (c) => {
    const flow = unsigned<{ state?: unknown; nonce?: unknown; verifier?: unknown }>(flowKey, getCookie(c, FLOW));
    deleteCookie(c, FLOW, { path: "/" });
    const code = c.req.query("code");
    if (!flow || typeof flow.state !== "string" || typeof flow.nonce !== "string" || typeof flow.verifier !== "string") return c.json({ error: "The sign-in expired or was tampered with; try again" }, 400);
    if (!code || c.req.query("state") !== flow.state) return c.json({ error: "The sign-in expired or was tampered with; try again" }, 400);
    const config = await discover();
    const tokenRes = await doFetch(config.token_endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: options.redirectUri,
        client_id: options.clientId,
        ...(options.clientSecret ? { client_secret: options.clientSecret } : {}),
        code_verifier: flow.verifier,
      }),
    });
    if (!tokenRes.ok) return c.json({ error: "The provider refused the sign-in" }, 401);
    const { id_token } = (await tokenRes.json()) as { id_token?: string };
    if (!id_token) return c.json({ error: "The provider sent no ID token" }, 401);
    let claims: Record<string, unknown>;
    try {
      const jwks = (await (await doFetch(config.jwks_uri)).json()) as { keys: JsonWebKey[] };
      claims = await verifyIdToken(id_token, { jwks, issuer: options.issuer, clientId: options.clientId, nonce: flow.nonce });
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : "Invalid ID token" }, 401);
    }
    // Anyone can type any address at some providers: an unverified email must not name the person (an invitation to
    // that address, an admin list). Some send the claim as a string.
    const verified = String(claims.email_verified);
    if (verified === "false" || (options.requireVerifiedEmail && verified !== "true")) {
      claims = { ...claims };
      delete claims.email;
    }
    // Without a subject every such person would share one account.
    if (typeof claims.sub !== "string" || !claims.sub) return c.json({ error: "The ID token has no subject" }, 401);
    const sub = claims.sub;
    const role = await options.role(claims);
    // A provider must not name someone after a local account.
    if (!role || sub.startsWith(LOCAL_SUBJECT)) return c.json({ error: "This account has no access" }, 403);
    const session = {
      sub,
      ...(typeof claims.email === "string" ? { email: claims.email } : {}),
      ...(typeof claims.name === "string" ? { name: claims.name } : {}),
      role,
    };
    issueSession(c, options.sessionSecret, session, options.sessionSeconds ?? 8 * 3600);
    return c.redirect(options.afterLogin ?? "/", 302);
  });

  routes.openapi(api.oidcMe, async (c) => {
    const found = sessionOf(c, options.sessionSecret);
    const session = found && (await current(found));
    return session ? c.json(session, 200) : c.json({ error: "Not signed in" }, 401);
  });

  routes.openapi(api.oidcLogout, (c) => {
    if (!sameOriginWrite(c, trusted)) return c.json({ error: "Cross-site request refused" }, 403);
    clearSession(c);
    return c.body(null, 204);
  });

  const authorize: Authorize = async (c, { action }) => {
    if (RESPONDENT_ACTIONS.includes(action)) return true;
    const session = sessionOf(c, options.sessionSecret);
    // A local account's role is kept in the database, which only `userAuth` reads.
    if (!session || session.sub.startsWith(LOCAL_SUBJECT)) return c.json({ error: "Please sign in" }, 401);
    // The cookie goes along with any request to this server, so writes must come from a page allowed to make them.
    setActor(c, `user:${session.sub}`);
    if (!sameOriginWrite(c, trusted)) return c.json({ error: "Cross-site request refused" }, 403);
    const now = await current(session);
    if (!now) return c.json({ error: "This account has no access" }, 403);
    return ROLE_ACTIONS[now.role].includes(action);
  };
  return { routes, authorize };
}

/**
 * Tries each `authorize` in turn: the first that allows the request wins. Otherwise a 403 from any of them is sent (that
 * check knew who asked, and said they may not), else the first refusal: another check's "please sign in" must not hide it.
 */
export function anyAuthorize(...checks: Authorize[]): Authorize {
  return async (c, request) => {
    let first: boolean | Response | undefined;
    let forbidden: Response | undefined;
    for (const check of checks) {
      const verdict = await check(c, request);
      if (verdict === true) return true;
      first ??= verdict;
      if (verdict instanceof Response && verdict.status === 403) forbidden ??= verdict;
    }
    return forbidden ?? first ?? false;
  };
}
