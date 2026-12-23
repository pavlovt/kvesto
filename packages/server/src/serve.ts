#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import type { Authorize } from "./auth.js";
import { createSqliteDb } from "./db/sqlite.js";
import { createMysqlDb } from "./mysql/db.js";
import { mysqlRepository } from "./mysql/repository.js";
import { createPostgresDb } from "./pg/db.js";
import { postgresRepository } from "./pg/repository.js";
import { encryptionFromEnv, type EncryptionOptions } from "./encryption.js";
import { s3FileStore } from "./file-store.js";
import { newSetupCode } from "./local-accounts.js";
import { oidcLogin, anyAuthorize, type OidcOptions } from "./oidc.js";
import { turnstileChallenge } from "./abuse.js";
import { drizzleRepository, type DrizzleRepository } from "./repository.js";
import { seedSurveys } from "./seed.js";
import { shutdown } from "./shutdown.js";
import { smtpMailer, smtpOptionsFromUrl } from "./smtp.js";
import { ROLES, tokenAuth, type Role } from "./tokens.js";
import { userAuth } from "./workspaces.js";

/** An optional setting that must be a positive number; a typo stops the start instead of becoming NaN. */
function positive(name: string, fallback?: number): number | undefined {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!(value > 0)) {
    console.error(`${name} must be a positive number`);
    process.exit(1);
  }
  return value;
}

/** An optional on/off setting (also true/false, 1/0); anything else stops the start. */
function onOff(name: string, fallback: boolean): boolean {
  const raw = (process.env[name] ?? "").trim().toLowerCase();
  if (!raw) return fallback;
  if (["on", "true", "1"].includes(raw)) return true;
  if (!["off", "false", "0"].includes(raw)) {
    console.error(`${name} must be on or off`);
    process.exit(1);
  }
  return false;
}

const port = positive("PORT", 3000)!;
const sessionHours = positive("KVESTO_SESSION_HOURS");
const minPasswordLength = positive("KVESTO_MIN_PASSWORD_LENGTH");
// KVESTO_TRUST_PROXY: how many proxies sit in front. A fraction or a negative number would put every client in one
// rate-limit bucket, so only a whole number, 0 or more, is accepted.
const trustProxyRaw = (process.env.KVESTO_TRUST_PROXY ?? "").trim();
const trustProxy = trustProxyRaw ? Number(trustProxyRaw) : 0;
if (!Number.isInteger(trustProxy) || trustProxy < 0) {
  console.error("KVESTO_TRUST_PROXY must be a whole number, 0 or more (the number of proxies in front of the server)");
  process.exit(1);
}
const dbFile = process.env.KVESTO_DB ?? "kvesto.db";
// KVESTO_LEGACY_KEYS=off stops accepting what was made with KVESTO_SECRET itself before each use got a key of its own
// (M93): start tokens and file links from before the upgrade, and the lookup of the "one response per person" hashes
// stored before it (earlier respondents could then answer once more).
const legacyKeys = onOff("KVESTO_LEGACY_KEYS", true);

// Comma-separated admin keys. Without them the server is open (fine on localhost, not on the internet).
const keys = (process.env.KVESTO_API_KEYS ?? "").split(",").map((k) => k.trim()).filter(Boolean);

const localAccounts = ["on", "true", "1"].includes((process.env.KVESTO_LOCAL_ACCOUNTS ?? "").toLowerCase());
const signIn = !!process.env.KVESTO_OIDC_ISSUER || localAccounts;

// Comma-separated origins allowed to call the admin routes from a browser (your editor and dashboard). Without
// API keys and sign-in (local development) the default is the apps' dev servers.
const adminOrigins = (process.env.KVESTO_ADMIN_ORIGINS ?? (keys.length || signIn ? "" : "http://localhost:5173,http://localhost:5174"))
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

// KVESTO_SEALED_FORMAT: the format encrypted values are written in, and the one `reencrypt` moves them to (M93). 2, the
// default, ties a value to its place (the survey, the response and the question; a contact's or a webhook's row; a
// file's id), so one copied elsewhere no longer opens. 1 is what versions before 0.7 read: set it and run `reencrypt`
// before going back to one, or start an upgrade with it so that nothing on disk is new.
const sealedFormatRaw = (process.env.KVESTO_SEALED_FORMAT ?? "").trim();
if (sealedFormatRaw && sealedFormatRaw !== "1" && sealedFormatRaw !== "2") {
  console.error("KVESTO_SEALED_FORMAT must be 1 or 2");
  process.exit(1);
}
const sealedFormat: 1 | 2 = sealedFormatRaw === "1" ? 1 : 2;
// KVESTO_SEALED_V1=off refuses values of the first format: reading a personal answer, a file, a contact or a secret
// that is still in it fails. Set it once `reencrypt` has moved everything, because as long as the first format is read,
// an old value can be put in place of a new one. `reencrypt` reads the first format either way.
const sealedV1 = onOff("KVESTO_SEALED_V1", true);
if (sealedFormat === 1 && !sealedV1) {
  console.error("KVESTO_SEALED_FORMAT=1 needs KVESTO_SEALED_V1 on: the first format can't be written while it is refused");
  process.exit(1);
}
// `id:base64key,id:base64key` (32-byte keys, the first one current) encrypts pii answers and files at rest.
const encryptionKeys = encryptionFromEnv(process.env.KVESTO_ENCRYPTION_KEYS);
const encryption: (EncryptionOptions & { format: 1 | 2 }) | undefined = encryptionKeys ? { ...encryptionKeys, format: sealedFormat, readV1: sealedV1 } : undefined;
// Uploaded files go to an S3-compatible bucket when KVESTO_S3_BUCKET is set (credentials from the KVESTO_S3_* variables);
// KVESTO_S3_ENDPOINT points at MinIO, R2 and the like. Otherwise they stay in the database.
const bucket = process.env.KVESTO_S3_BUCKET;
const fileStore = bucket
  ? s3FileStore({
      bucket,
      region: process.env.KVESTO_S3_REGION ?? "us-east-1",
      accessKeyId: process.env.KVESTO_S3_ACCESS_KEY_ID ?? "",
      secretAccessKey: process.env.KVESTO_S3_SECRET_ACCESS_KEY ?? "",
      ...(process.env.KVESTO_S3_ENDPOINT ? { endpoint: process.env.KVESTO_S3_ENDPOINT } : {}),
      ...(process.env.KVESTO_S3_PREFIX ? { prefix: process.env.KVESTO_S3_PREFIX } : {}),
    })
  : undefined;
const repositoryOptions = { ...(encryption ? { encryption } : {}), ...(fileStore ? { fileStore } : {}) };
// KVESTO_DATABASE_URL keeps everything in Postgres (postgres://user:password@host/db, needing the `pg` package) or in
// MySQL 8 (mysql://user:password@host/db, needing `mysql2`); without it the data is a SQLite file, KVESTO_DB.
const databaseUrl = process.env.KVESTO_DATABASE_URL;
let repository: DrizzleRepository;
let closeDatabase: () => void | Promise<void>;
if (databaseUrl) {
  const mysql = /^mysql:\/\//i.test(databaseUrl);
  if (!mysql && !/^postgres(ql)?:\/\//i.test(databaseUrl)) {
    console.error("KVESTO_DATABASE_URL must be a postgres:// or mysql:// address");
    process.exit(1);
  }
  try {
    if (mysql) {
      const db = await createMysqlDb(databaseUrl);
      repository = mysqlRepository(db, repositoryOptions);
      closeDatabase = () => db.$client.end();
    } else {
      const db = await createPostgresDb(databaseUrl);
      repository = postgresRepository(db, repositoryOptions);
      closeDatabase = () => db.$client.end();
    }
  } catch (e) {
    console.error(`Could not open the ${mysql ? "MySQL (is the mysql2 package installed?)" : "Postgres (is the pg package installed?)"} database: ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  }
} else {
  mkdirSync(dirname(dbFile), { recursive: true }); // a fresh checkout has no data/ folder yet
  const db = createSqliteDb(dbFile);
  repository = drizzleRepository(db, repositoryOptions);
  closeDatabase = () => void db.$client.close();
}

// `kvesto-server reencrypt`: encrypt everything with the current key, in the format of KVESTO_SEALED_FORMAT, then exit.
if (process.argv[2] === "reencrypt") {
  if (!encryption) {
    console.error("reencrypt needs KVESTO_ENCRYPTION_KEYS (id:base64key, the first one current)");
    process.exit(1);
  } else {
    const done = await repository.reencrypt();
    const other = encryption.format === 1 ? 2 : 1;
    // What is left in the other format: answers that could not be opened (text that only looks encrypted), and
    // whatever is in the responses that were written during the run.
    const left = done.otherFormat
      ? `${done.otherFormat} values that could not be opened are left in format ${other}`
      : done.skippedResponses
        ? ""
        : `nothing is left in format ${other}`;
    console.log(
      `Re-encrypted ${done.responses} responses, ${done.files} files, ${done.webhooks} webhook secrets, ${done.contacts} contacts and ${done.users} second factors with key "${encryption.current}" in format ${encryption.format}` +
        (done.skippedFiles ? `; ${done.skippedFiles} files were skipped: their bytes are gone${bucket ? "" : ", or in a bucket this run was not given (KVESTO_S3_BUCKET)"}` : "") +
        (done.skippedResponses ? `; ${done.skippedResponses} responses were written meanwhile and left as they are: run it again` : "") +
        (left ? `; ${left}` : "") +
        // Versions before 0.7 take a sealed second factor for none, so format 1 keeps it in the clear.
        (encryption.format === 1 && done.users ? "; the second factors are now plain text, which is all that versions before 0.7 read" : ""),
    );
    process.exit(0);
  }
}

// `kvesto-server reset-password <email>`: print a one-time link that sets a new password for a local account, then
// exit. For when nobody who can make one in the app is left (audit T10). Run it where the database is.
if (process.argv[2] === "reset-password") {
  const email = process.argv[3];
  const found = email ? await repository.localCredentials(email) : null;
  const reset = found ? await repository.createPasswordReset(found.user.id, new Date().toISOString()) : null;
  if (reset) {
    const origin = (process.env.KVESTO_PUBLIC_URL ?? `http://localhost:${process.env.PORT ?? 3000}`).replace(/\/$/, "");
    console.log(`${origin}/app#reset=${encodeURIComponent(reset.token)}\nThe link works once and expires on ${reset.expiresAt.slice(0, 16).replace("T", " ")} UTC.`);
    process.exit(0);
  } else {
    console.error(email ? `There is no local account for ${email}` : "Usage: kvesto-server reset-password <email>");
    process.exit(1);
  }
}

// `kvesto-server reset-two-factor <email>`: take the second factor of a local account away (a lost phone and recovery
// codes), then exit. The account signs in with its password alone and can set the second factor up again.
if (process.argv[2] === "reset-two-factor") {
  const email = process.argv[3];
  const found = email ? await repository.localCredentials(email) : null;
  if (found) {
    await repository.setTwoFactor(found.user.id, null);
    console.log(`The second factor of ${found.user.email} is off.`);
    process.exit(0);
  } else {
    console.error(email ? `There is no local account for ${email}` : "Usage: kvesto-server reset-two-factor <email>");
    process.exit(1);
  }
}

// KVESTO_SURVEYS_DIR: the surveys in this folder (*.json) are added when they aren't in the database yet, and never
// changed after that, so a new project starts with its example survey and keeps what you edit in the app.
const surveysDir = process.env.KVESTO_SURVEYS_DIR;
if (surveysDir) {
  try {
    const seeded = await seedSurveys(repository, surveysDir);
    for (const id of seeded.created) console.log(`Added the survey "${id}" from ${surveysDir}`);
    for (const bad of seeded.invalid) console.error(`Skipped ${bad.file} in ${surveysDir}: ${bad.problem}`);
  } catch (e) {
    console.error(`Could not read KVESTO_SURVEYS_DIR (${surveysDir}): ${e instanceof Error ? e.message : e}`);
  }
}

// Sign-in with OpenID Connect (needs KVESTO_SECRET to sign the session). The people in KVESTO_OIDC_ADMINS (emails) are
// owners everywhere; everyone else gets KVESTO_OIDC_DEFAULT_ROLE (default "viewer", or "none" to refuse them) for surveys
// with no workspace, and the role of their membership in a workspace's surveys. KVESTO_OIDC_ALLOWED_DOMAINS limits
// who may sign in by email domain. An email the provider says is unverified is ignored; KVESTO_OIDC_REQUIRE_VERIFIED_EMAIL
// ignores one it doesn't say is verified, too.
const oidcIssuer = process.env.KVESTO_OIDC_ISSUER;
const list = (v: string | undefined) => (v ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
const secret = process.env.KVESTO_SECRET;
// Every key is derived from it, and the derivation doesn't make a weak secret stronger (M93).
if (secret && secret.length < 32) console.warn("[kvesto] KVESTO_SECRET is shorter than 32 characters: use a long random string (openssl rand -base64 32)");
const publicUrl = process.env.KVESTO_PUBLIC_URL;
// Sign-in with an email and password kept by this server, for a team with no identity provider. The first owner is
// created on the app's first-run screen with a setup code, which is KVESTO_SETUP_CODE or one made at each start
// (and printed) while there are no accounts.
let login: ReturnType<typeof oidcLogin> | undefined;
let oidcRole: OidcOptions["role"] | undefined;
// The admin keys allow everything; the tokens they make with `POST /tokens` are accepted next to them.
let authorize: Authorize | undefined = keys.length ? tokenAuth({ store: repository, workspaces: repository, adminKeys: keys }) : undefined;
if (oidcIssuer || localAccounts) {
  if (!secret || (oidcIssuer && (!process.env.KVESTO_OIDC_CLIENT_ID || !publicUrl))) {
    console.error(
      oidcIssuer
        ? "Sign-in needs KVESTO_SECRET, KVESTO_OIDC_CLIENT_ID and KVESTO_PUBLIC_URL as well as KVESTO_OIDC_ISSUER"
        : "Sign-in with accounts needs KVESTO_SECRET (a long random string that signs the session)",
    );
    process.exit(1);
  }
  if (oidcIssuer) {
    const admins = list(process.env.KVESTO_OIDC_ADMINS);
    const domains = list(process.env.KVESTO_OIDC_ALLOWED_DOMAINS);
    const fallback = process.env.KVESTO_OIDC_DEFAULT_ROLE ?? "viewer";
    if (fallback !== "none" && !ROLES.includes(fallback as Role)) {
      console.error(`KVESTO_OIDC_DEFAULT_ROLE must be none, ${ROLES.join(", ")}`);
      process.exit(1);
    }
    // Asked again on every request (it reads only the email, which the session keeps): someone taken off
    // KVESTO_OIDC_ADMINS loses the role at once, not at their next sign-in.
    oidcRole = (claims) => {
      const email = typeof claims.email === "string" ? claims.email.toLowerCase() : "";
      if (domains.length && !domains.includes(email.split("@")[1] ?? "")) return null;
      if (admins.includes(email)) return "owner";
      return fallback === "none" ? null : (fallback as Role);
    };
    login = oidcLogin({
      issuer: oidcIssuer,
      clientId: process.env.KVESTO_OIDC_CLIENT_ID!,
      ...(process.env.KVESTO_OIDC_CLIENT_SECRET ? { clientSecret: process.env.KVESTO_OIDC_CLIENT_SECRET } : {}),
      redirectUri: `${publicUrl!.replace(/\/$/, "")}/auth/callback`,
      sessionSecret: secret,
      afterLogin: "/app",
      ...(sessionHours ? { sessionSeconds: sessionHours * 3600 } : {}),
      requireVerifiedEmail: ["on", "true", "1"].includes((process.env.KVESTO_OIDC_REQUIRE_VERIFIED_EMAIL ?? "").toLowerCase()),
      role: oidcRole,
      recheckRole: true,
    });
  }
  authorize = anyAuthorize(
    // Behind a proxy that ends HTTPS the server sees http, so the public origin is named.
    userAuth({
      store: repository,
      sessionSecret: secret,
      ...(publicUrl ? { trustedOrigins: [new URL(publicUrl).origin] } : {}),
      ...(oidcRole ? { role: oidcRole } : {}),
    }),
    // The same hook: a site-level token of someone taken off KVESTO_OIDC_ADMINS loses the role at once too (audit S6b).
    tokenAuth({ store: repository, workspaces: repository, adminKeys: keys, ...(oidcRole ? { role: oidcRole } : {}) }),
  );
}
let setupCode: string | undefined;
if (localAccounts && (await repository.countUsers()) === 0) {
  setupCode = process.env.KVESTO_SETUP_CODE || newSetupCode();
  console.log(`First run: open /app and create the first account with the setup code ${setupCode}`);
}

// Responses older than their survey's `retentionDays` are deleted at start and then every KVESTO_PURGE_HOURS (default
// 24; "off" leaves it to you to call the purge). More than about 596 hours, the longest a timer waits, is taken as that.
const purgeSetting = (process.env.KVESTO_PURGE_HOURS ?? "24").trim().toLowerCase();
const purgeHours = purgeSetting === "off" ? 0 : Number(purgeSetting);
if (!(purgeHours >= 0)) {
  console.error('KVESTO_PURGE_HOURS must be a number of hours or "off"');
  process.exit(1);
}

// Start tokens, signed file links and the "one response per person" hashes need a secret that outlives a restart and
// is the same on every instance. Without KVESTO_SECRET one is made once and kept in the database. (Sign-in still
// needs KVESTO_SECRET: a session must not be signed with a key that lies next to the data.)
let tokenSecret = secret;
if (!tokenSecret) {
  tokenSecret = await repository.setting("secret", randomBytes(32).toString("base64url"));
  console.log("KVESTO_SECRET is not set: using a secret kept in the database (made at the first start)");
}

// KVESTO_SMTP_URL (smtp://user:password@host:587?from=Kvesto%20%3Ckvesto@example.com%3E, or smtps:// for TLS from the
// start) lets the server send the response emails, invitations and password resets itself.
let sendMail: ReturnType<typeof smtpMailer> | undefined;
if (process.env.KVESTO_SMTP_URL) {
  try {
    sendMail = smtpMailer(smtpOptionsFromUrl(process.env.KVESTO_SMTP_URL));
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
// KVESTO_TURNSTILE_SECRET and KVESTO_TURNSTILE_SITE_KEY (both) turn on Cloudflare Turnstile for surveys with
// `settings.antiSpam.challenge`: the hosted page shows the widget, and the server checks the token.
const turnstileSecret = process.env.KVESTO_TURNSTILE_SECRET;
const turnstileSiteKey = process.env.KVESTO_TURNSTILE_SITE_KEY;
if (!!turnstileSecret !== !!turnstileSiteKey) {
  console.error("Turnstile needs both KVESTO_TURNSTILE_SECRET and KVESTO_TURNSTILE_SITE_KEY");
  process.exit(1);
}

const app = createApp({
  repository,
  ...(sendMail ? { sendMail } : {}),
  ...(turnstileSecret && turnstileSiteKey ? { verifyChallenge: turnstileChallenge(turnstileSecret), captcha: { provider: "turnstile" as const, siteKey: turnstileSiteKey } } : {}),
  ...(authorize ? { authorize } : {}),
  // The editor, dashboard and survey list in one page at /app, on this origin. KVESTO_APP=off turns it off.
  app: process.env.KVESTO_APP !== "off",
  // The API reference (/docs) loads a script from a CDN: off unless KVESTO_DOCS=on. /openapi.json goes with it.
  docs: ["on", "true", "1"].includes((process.env.KVESTO_DOCS ?? "").toLowerCase()),
  ...(publicUrl ? { publicUrl } : {}),
  ...(localAccounts
    ? {
        localAccounts: {
          sessionSecret: secret!,
          ...(setupCode ? { setupCode } : {}),
          externalSignIn: !!login,
          ...(minPasswordLength ? { minPasswordLength } : {}),
          ...(sessionHours ? { sessionSeconds: sessionHours * 3600 } : {}),
        },
      }
    : {}),
  adminCors: adminOrigins.length ? adminOrigins : false,
  // Rate limits are on unless KVESTO_RATE_LIMIT=off. Behind a proxy, set KVESTO_TRUST_PROXY to the number of proxies.
  rateLimit: process.env.KVESTO_RATE_LIMIT !== "off",
  clientAddress: { trustProxy },
  // Uploads no response refers to are deleted after a day, checked every hour.
  uploads: { sweepEverySeconds: 3600 },
  ...(purgeHours ? { purgeEverySeconds: purgeHours * 3600 } : {}),
  // Webhook retries left waiting by a restart go out even when nobody calls the server.
  webhooks: { pollEverySeconds: 60 },
  signingSecret: tokenSecret,
  respondentSecret: tokenSecret,
  legacyKeys,
});

if (purgeHours) void app.privacy.purge().catch((e) => console.error("[kvesto] purging old responses failed", e));

if (login) app.route("/", login.routes); // /auth/login, /auth/callback, /auth/me, /auth/logout

const server = serve({ fetch: app.fetch, port }, (info) => {
  console.log(`Kvesto on http://localhost:${info.port} (app at /app, database ${databaseUrl ? (/^mysql:/i.test(databaseUrl) ? "MySQL" : "Postgres") : dbFile})`);
});

// Graceful shutdown (see `shutdown`); after 10 seconds the process exits anyway.
let stopping = false;
const stop = (signal: string) => {
  if (stopping) return;
  stopping = true;
  console.log(`${signal}: shutting down`);
  const force = setTimeout(() => process.exit(1), 10_000);
  force.unref();
  void shutdown(server, app, closeDatabase).finally(() => clearTimeout(force)).then(
    () => process.exit(0),
    (e) => {
      console.error("[kvesto] shutting down failed", e);
      process.exit(1);
    },
  );
};
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));
