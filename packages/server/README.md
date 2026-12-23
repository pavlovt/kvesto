# @kvesto/server

Optional REST backend for [Kvesto](https://github.com/pavlovt/kvesto) surveys: [Hono](https://hono.dev) +
[Drizzle ORM](https://orm.drizzle.team), SQLite by default, with an OpenAPI 3.1 document and interactive docs.

```sh
npm install @kvesto/server
```

## Run it standalone

```sh
npx kvesto-server                              # http://localhost:3000 (KVESTO_DOCS=on adds the API reference at /docs)
KVESTO_DB=./data/kvesto.db PORT=8080 npx kvesto-server
KVESTO_API_KEYS=key1,key2 npx kvesto-server     # require a key for admin actions
KVESTO_ADMIN_ORIGINS=https://admin.example.com npx kvesto-server  # sites that may call the admin API
```

## Safe defaults

- Secure headers on every response (`nosniff`, a `default-src 'none'` CSP on the API, `X-Frame-Options: DENY`
  except for the hosted survey page, HSTS over HTTPS), and a request id (`X-Request-Id`). Errors are logged under
  that id; the reply has only the id, never the error.
- CORS by route: the respondent routes (load a survey, submit, resume, upload, the hosted page) allow any origin
  (`cors`, default `"*"`); the admin routes allow only `adminCors` (default none, so only the server's own origin).
- Size limits: request bodies (5 MB for surveys, 1 MB for other JSON), and `SURVEY_LIMITS` / `ANSWER_LIMITS` from
  `@kvesto/schema` (pages, elements, panel depth, choices, string length, condition depth, list and repeat sizes),
  checked on the raw JSON before it is parsed. Lower them with `createApp({ limits })`.
- Outbound requests (webhooks) go only to public HTTPS addresses, checked again after DNS resolution, with no
  redirects followed.

## Roles, API tokens and sign-in

Bringing your own `authorize` stays the main path. For teams that don't have one, the server comes with roles
(`ROLE_ACTIONS`: owner, editor, analyst, viewer), scoped API tokens and an OpenID Connect sign-in:

```ts
const repository = drizzleRepository(createSqliteDb("kvesto.db"));
const login = oidcLogin({
  issuer: "https://accounts.example.com",
  clientId: process.env.OIDC_CLIENT_ID!,
  clientSecret: process.env.OIDC_CLIENT_SECRET,
  redirectUri: "https://surveys.example.com/auth/callback",
  sessionSecret: process.env.KVESTO_SECRET!,
  role: (claims) => (claims.email === "me@example.com" ? "owner" : null), // or read a groups claim
  // `redirectUri`'s origin is trusted too. With `userAuth` behind a proxy that ends HTTPS, name your public origin
  // in its `trustedOrigins`.
  trustedOrigins: ["https://admin.example.com"],
});
const app = createApp({
  repository,
  authorize: anyAuthorize(login.authorize, tokenAuth({ store: repository, adminKeys: [process.env.KVESTO_ADMIN_KEY!] })),
});
app.route("/", login.routes); // /auth/login, /auth/callback, /auth/me, /auth/logout
```

- **Tokens:** `POST /tokens` with a `name`, a `role` (or a list of `actions`), optional `surveyIds` and
  `expiresInDays` (default 90) returns `kvt_…` once; only its hash is stored. `GET /tokens` lists them and
  `DELETE /tokens/{id}` revokes one. Managing tokens needs `token:manage` (owners and admin keys). `kvesto-server`
  accepts tokens whenever it has `KVESTO_API_KEYS` or sign-in (`KVESTO_LOCAL_ACCOUNTS` or OIDC); with neither it is
  open and needs no token.
- **Sign-in:** the authorization code flow with PKCE, state and nonce; the ID token's signature (RS256 or ES256,
  from the provider's JWKS), issuer, audience and expiry are checked. The session is a signed `HttpOnly`, `Secure`,
  `SameSite=Lax` cookie; there is no user table.
- **Role changes:** the role comes from `role` at sign-in and holds for the session (8 hours by default). When `role`
  reads only `sub`, `email` and `name` (an admin list, say), set `recheckRole: true`: it is asked again on each request,
  so taking someone off the list applies at once and a null ends their access. A role from other claims (groups) can't
  be checked again without the provider: shorten `sessionSeconds` instead.
- **Verified email:** an email the provider marks `email_verified: false` (or `"false"`) is left out of the claims
  `role` sees and of the session, so it can't match an admin list or accept an invitation sent to that address.
  Some providers never send the claim, so its absence is accepted; `requireVerifiedEmail: true` refuses that too.
- **CSRF:** a write with the session cookie is refused unless its `Origin` is the server's own or in
  `trustedOrigins` (or, without `Origin`, `Sec-Fetch-Site` is `same-origin`). Token requests don't send cookies and
  aren't affected.
- **Another origin:** an editor or dashboard served from a different origin can't use the session. The server's
  `adminCors` doesn't allow credentials, so the browser doesn't send the cookie, whatever `trustedOrigins` says.
  Serve it from the server's origin (as `/app` is), or have it send a token.

### Users and workspaces

For a team, swap `login.authorize` for `userAuth`: people get a user record on first sign-in, workspaces hold
surveys, and the role for a request is the person's membership in the survey's workspace (not a claim).

```ts
const authorize = anyAuthorize(
  userAuth({ store: repository, sessionSecret: process.env.KVESTO_SECRET! }),
  tokenAuth({ store: repository, workspaces: repository, adminKeys: [process.env.KVESTO_ADMIN_KEY!] }),
);
```

- `POST /workspaces` creates a workspace (its creator is the owner); `GET /me` shows you and your workspaces.
  Name the workspace of a request with the `X-Kvesto-Workspace` header (or `?workspace=`): `POST /surveys` then
  puts the new survey in it, and `GET /surveys` lists only its surveys. Without it, you see the surveys of all your
  workspaces and those that belong to none.
- A survey with no workspace keeps today's behaviour: the role from the sign-in (`oidcLogin`'s `role` hook) decides.
  Pass the same hook as `userAuth({ role })` to have it asked again on each request instead (see "Role changes").
  For a survey in a workspace, a member's workspace role decides; someone outside it has no access, unless the
  survey is shared with them: `PUT /surveys/{id}/shares/{userId}` with `{ "role": "viewer" }`.
- Invitations: `POST /workspaces/{id}/invitations` with an email and role returns a single-use token and link
  (`/accept-invitation#token=…`, which your page passes to `POST /invitations/accept`). With `sendMail` set, the
  link is mailed. It works for the invited email only, once, for 7 days by default.
- Removing a member (`DELETE /workspaces/{id}/members/{userId}`) or disabling a user (`PUT /users/{id}/disabled`,
  for site administrators: the global `owner` role) takes effect on their next request and revokes the tokens they
  created. Removing a member also deletes their shares of that workspace's surveys (share one with them again if they
  should keep it). A workspace always keeps one owner.
- Tokens made inside a workspace belong to their creator and that workspace: they are refused once the creator
  leaves or is disabled, never do more than the creator's current role, and reach only that workspace's surveys.
  A token a site administrator makes outside any workspace belongs to them too: it is refused once they are disabled,
  and never does more than their site role now allows (a local account's is in the database; for a provider's
  sign-in pass `userAuth`'s `role` hook to `tokenAuth({ role })` as well, or the role the token was made with holds).
  Like their session, it reaches a workspace's surveys, members and invitations only when they are a member of that
  workspace (or the survey is shared with them), and does no more there than that role allows. Only a token made with
  an admin key has no maker.
- A token is never a sign-in: the account routes (`/auth/local/password`, `/auth/local/two-factor…`) and
  `POST /workspaces` refuse it (403), so a token and the password can't get a session past the second step.
- The audit log records `user:<id>`. `joinWorkspace` makes new users members of a workspace with their sign-in role, on the sign-in that creates them only (a member removed later stays removed).

## Audit log

Every admin request (refused ones too) adds an entry: who (`token:<id>`, `user:<sub>`, `admin-key`, `api-key`, or
what your own `authorize` sets with `setActor(c, "…")`), the action, method, path, survey, the reply's status, the
client address and the request id. `GET /audit` lists them oldest first (filters `actor`, `action`, `surveyId`,
`from`, `to`; page with `after` and `limit`) and `GET /audit.csv` exports them; both need `audit:read`.
`createApp({ audit: { onAudit: (entry) => siem.send(entry) } })` forwards each entry, and `audit: false` turns the
log off.

Live co-editing sends a change per keystroke, so its accepted changes (`POST /surveys/{id}/live`) are recorded as a
session: the first per person and survey, then at most one every 10 minutes for that pair (counted in the server's
memory, so a restart records the next one again). Refused live changes are always recorded, and so is every opening
of the live event stream (`GET /surveys/{id}/live`).

Each entry's `hash` covers the entry and the previous hash, so changing or deleting one breaks the chain from there
on: `await app.audit.verify()` returns `{ ok: true }` or the `seq` where it breaks. Keep a copy of the latest hash
elsewhere (`onAudit` is a good place) if you need to detect the end of the log being cut off too.

Several servers can share one database and still write one chain: each entry is chained to the tail and stored in a
transaction that keeps other writers out (an immediate transaction on SQLite, an advisory lock on Postgres, a row
lock on MySQL). A store of your own that implements `AuditStore` does the same with `appendNextAudit`; without it,
entries are only kept in order within one process.

## Encryption at rest

```ts
const repository = drizzleRepository(createSqliteDb("kvesto.db"), {
  encryption: { keys: { "2026-06": process.env.KEY_JUNE!, "2026-01": process.env.KEY_JAN! }, current: "2026-06" },
});
```

Answers to `pii` questions, every uploaded file, webhook secrets and contacts (their email addresses, phone numbers
and names) are stored encrypted (AES-256-GCM, 32-byte keys in base64). Each
value records its key's id, so to rotate: add a new key and make it `current` (new values use it, old ones still
read), run `repository.reencrypt()` (or `kvesto-server reencrypt`), then drop the old key. `reencrypt` also encrypts
what was stored before encryption was on, or before a question was marked `pii`, moves values to the configured format
(below), and returns how many `responses`, `files`, `webhooks`, `contacts` and `users` (second factors) it changed,
plus, when not 0, `skippedFiles`, `skippedResponses` (written during the run and left alone: run it again) and
`otherFormat` (sealed answers it could not open, still in the other format). `kvesto-server` reads the keys from
`KVESTO_ENCRYPTION_KEYS=id:base64,id:base64` (the first one is current); make a key with
`node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`.

The API reads and checks answers in the clear, so this protects the database file and its backups, not a server
whose keys are taken. Users' emails, other answers, survey definitions, comments, the audit log and the secret kept in
the `settings` table are stored in the clear. File answers (name, type, URL) stay readable; the files themselves are encrypted. Encrypted
answers can't be used in the `answer=` list filter, and an answer can't start with `kv:enc:`.

### Sealed formats

Format 2 (`kv:enc:2:…`, files `KVE2`, the default since 0.7) authenticates where a value lives: the survey, the
response and the path of an answer (with the repeat item's index, and for the edit history the revision and its side),
the table, row and column of a contact, webhook secret or second factor, and the survey and id of a file (not its
response). A value copied elsewhere no longer opens. It uses keys derived from yours, one per kind of value. Whoever
has a key can still make values for any place.

Format 1 (`kv:enc:1:…`, `KVE1`) authenticates only the key id. Both are read. The `encryption` option takes:

- `format: 1 | 2` (default 2): what new values and `reencrypt` write. Use 1, and run `reencrypt`, before going back to a
  version before 0.7. With 1 the second factors (`users.totp`) are stored as plain text: those versions take an
  encrypted one for none, and would ask for the password only.
- `readV1` (default `true`): set `false` once `reencrypt` has run, so an old value can't be put in place of a new one.
  `reencrypt` reads format 1 either way. `false` with `format: 1` throws.

`kvesto-server` sets them from `KVESTO_SEALED_FORMAT` and `KVESTO_SEALED_V1`; the upgrade steps are in
[Upgrading to 0.7](../../docs/guide/self-hosting.md#upgrading-to-07).

**Changed in 0.7, if you call `createEncryption` yourself:** `sealValue`, `openValue`, `sealBytes` and `openBytes` take
the value's place as a second argument, and `Encryption` has `format` and `formatOf(data)`.

```ts
const enc = createEncryption({ keys, current: "2026-06" });
const place = textPlace("contacts", contactId, "email");
const sealed = enc.sealValue("ada@example.com", place);
enc.openValue(sealed, place); // the same place, or it throws
```

The places are `textPlace(table, id, column)`, `filePlace(surveyId, fileId)`, `answersPlace(surveyId, responseId)` and
`revisionPlace(surveyId, responseId, revisionId, "before" | "after")`; for an answer add its path with
`placeAt(base, ["kids", 1, "name"])`.

## Secrets and keys

`sessionSecret`, `signingSecret` and `respondentSecret` are not used as keys themselves: each use (sessions, the sign-in
flow, two-step setup, start tokens, file links, respondent hashes) gets its own key derived with HKDF-SHA256, so you can
pass one long random string to all of them. HKDF does not strengthen a weak secret.

`createApp({ legacyKeys })` (default `true`, `KVESTO_LEGACY_KEYS` for `kvesto-server`) still accepts start tokens and
signed file links made with the secret itself before 0.7 (for this release only), and looks up the "one response per
person" hashes stored then next to the new `r2:` ones (until 1.0). Sessions from before 0.7 are refused either way.

## Uploads

By default the bytes of uploaded files are rows in the database. To keep them in an S3-compatible bucket (AWS S3,
MinIO, Cloudflare R2, Backblaze…) pass `drizzleRepository(db, { fileStore: s3FileStore({ bucket, region,
accessKeyId, secretAccessKey, endpoint? }) })`, or set `KVESTO_S3_BUCKET`, `KVESTO_S3_REGION`,
`KVESTO_S3_ACCESS_KEY_ID`, `KVESTO_S3_SECRET_ACCESS_KEY` (and `KVESTO_S3_ENDPOINT`, `KVESTO_S3_PREFIX`) for
`kvesto-server`. The database then holds each file's details only; encryption at rest still applies (the bucket gets
sealed bytes); deleting a survey, a file or an orphan upload deletes the object. Files saved before the store was set
are still served from the database. A `FileStore` is three functions (`put`, `get`, `delete`), so another storage
is a few lines.

Every upload's real type is read from its first bytes. A file whose content doesn't match its declared type (HTML
sent as a PNG, a program as a JPEG) is refused, and so is an image or PDF with markup near its start (a polyglot).
File names lose path parts, control characters and bidi overrides. SVG, HTML and XML are always served as downloads.

```ts
createApp({
  repository,
  uploads: {
    surveyQuota: 500 * 1024 * 1024, // bytes for all of a survey's files (413 when full)
    responseQuota: 50 * 1024 * 1024, // bytes for the files of one response
    orphanAfterSeconds: 86_400, // app.uploads.sweep() deletes older files that no response refers to
    sweepEverySeconds: 3600, // run the sweep on its own
    scanFile: async (file, bytes) => (await clamav.scan(bytes)).clean || "Refused by the virus scanner",
    signedUrls: { ttlSeconds: 3600 }, // links stop working after an hour
  },
});
```

Files that a partial response refers to are kept too, so a respondent can come back to them. With `signedUrls`, the
upload returns a link with `expires` and `signature`, an expired or unsigned link answers 403, and the response list
and the CSV export sign every file link again, so admins always get working ones.

A ClamAV `scanFile` with the `clamscan` package:

```ts
import NodeClam from "clamscan";
const clam = await new NodeClam().init({ clamdscan: { host: "127.0.0.1", port: 3310 } });
const scanFile = async (_file, bytes) => {
  const { isInfected, viruses } = await clam.scanStream(Readable.from(Buffer.from(bytes)));
  return isInfected ? `Infected: ${viruses.join(", ")}` : true;
};
```

## Rate limits and spam

```ts
createApp({
  repository,
  rateLimit: { budgets: { "response:create": { limit: 10, windowSeconds: 600 } } }, // or `true` for the defaults
  clientAddress: { trustProxy: 1 }, // one load balancer in front sets X-Forwarded-For
  verifyChallenge: turnstileChallenge(process.env.TURNSTILE_SECRET!), // or hcaptchaChallenge, recaptchaChallenge
  captcha: { provider: "turnstile", siteKey: process.env.TURNSTILE_SITE_KEY! }, // the widget on the hosted page (/s/<id>)
  signingSecret: process.env.KVESTO_SECRET, // shared by all servers
});
```

With `captcha`, the hosted page of a survey with `settings.antiSpam.challenge` shows Turnstile's widget when the
answers are sent and opens its content security policy to `challenges.cloudflare.com` for that survey only; a page of
your own passes `challenge` to `mountSurvey` instead. `kvesto-server` does both from `KVESTO_TURNSTILE_SECRET` and
`KVESTO_TURNSTILE_SITE_KEY`. The same command sends mail with `KVESTO_SMTP_URL` (`smtpMailer`, which you can also use
yourself: `createApp({ sendMail: smtpMailer(smtpOptionsFromUrl(url)) })`).

Budgets (`DEFAULT_BUDGETS`) are per client address and survey for `response:create`, `response:update` (progress
saves) and `file:upload`, and per address for all admin routes. Over a budget the server answers 429 with
`Retry-After`. `X-Forwarded-For` is ignored unless `trustProxy` says how many proxies to trust, so nobody can pick
their own address. The `kvesto-server` command turns rate limits on (`KVESTO_RATE_LIMIT=off` to disable,
`KVESTO_TRUST_PROXY=1` behind a proxy, `KVESTO_SECRET` for the signing and respondent secrets).

The default store keeps counts in memory. With several servers, share them, for example in Redis:

```ts
import { Redis } from "ioredis";
const redis = new Redis();
const store: RateLimitStore = {
  async hit(key, windowMs) {
    const [[, count], [, ttl]] = (await redis.multi().incr(key).pttl(key).exec()) as [[null, number], [null, number]];
    if (ttl < 0) await redis.pexpire(key, windowMs);
    return { count, resetAt: Date.now() + (ttl < 0 ? windowMs : ttl) };
  },
};
createApp({ repository, rateLimit: { store } });
```

Surveys can add bot friction with `settings.antiSpam`, enforced by the server:

- `honeypot: true`: the runner adds a field people can't see or reach; a response that fills it in is refused.
- `minSeconds`: `GET /surveys/{id}` returns a signed `X-Kvesto-Start` time, `httpStorage` sends it back, and a
  response sooner than this is refused (a resumed partial response counts from when it was created).
- `challenge: true`: the runner's `challenge` option returns a CAPTCHA token, sent as `meta.challenge` and checked
  by `verifyChallenge`.
- `duplicateWindow`: the same answers from the same address and browser within this many seconds are refused (409).

Refusals carry `reason: "spam"` or `"duplicate"`; the fields used for the checks aren't stored.

## Databases

SQLite is the default (`createSqliteDb`, the `KVESTO_DB` file). Postgres and MySQL are the other choices, with the
same tables, the same behaviour and the same tests:

```ts
import { createApp, createPostgresDb, postgresRepository } from "@kvesto/server";

const db = await createPostgresDb("postgres://user:password@host:5432/kvesto"); // applies the migrations
const app = createApp({ repository: postgresRepository(db, { encryption, fileStore }), authorize });
```

```ts
import { createMysqlDb, mysqlRepository } from "@kvesto/server";

const db = await createMysqlDb("mysql://user:password@host:3306/kvesto"); // applies the migrations
const app = createApp({ repository: mysqlRepository(db, { encryption, fileStore }), authorize });
```

Postgres needs the `pg` package and MySQL (8.0.13 or newer, not MariaDB) needs `mysql2`; the server does not install
them for you. `kvesto-server` picks the database from `KVESTO_DATABASE_URL` (`postgres://` or `mysql://`). The
migrations are in `drizzle-pg` and `drizzle-mysql`. On Postgres, JSON is stored as `jsonb` and files as `bytea`; on
MySQL, as `json` (which keeps object keys sorted, so a survey read back may list its keys in another order) and
`longblob` (or in the bucket); MySQL tables are `utf8mb4_bin`, so ids are case-sensitive as elsewhere. `createPostgresDb`
and `createMysqlDb` also take a `pg` or `mysql2` pool, and the repositories work on any Drizzle database made with the
tables in `postgresTables` or `mysqlTables`, such as PGlite. Moving data from a SQLite install is not automatic: export
the responses (CSV or the API) and import them, or start a new database.

The repository tests (`test/repository.test.ts`) run on SQLite, on Postgres in PGlite and through the `pg` driver, and,
with `KVESTO_TEST_POSTGRES_URL` or `KVESTO_TEST_MYSQL_URL` set, on a Postgres or MySQL server (CI starts each in a
container). There is no in-process MySQL, so without those variables they do not run on MySQL. Run the two files with `--no-file-parallelism` when a server is set: they share its database.

Every repository also keeps what the add-on packages must not forget: `repository.payments` is the `store` of
`createPayments` (`@kvesto/payments`) and `repository.bookings` the `store` of `bookingVerifier`
(`@kvesto/scheduling`). Payments are kept when their survey is deleted; they hold no personal data.

## Health and logs

`GET /health` says the process is up. `GET /health/ready` also runs one small query and answers 503 while the
database does not answer: use it as the readiness probe. Warnings and errors go to `console`, or to
`createApp({ logger })`: any object with `error(...args)` and `warn(...args)`, which pino, winston and the like have.

`await app.metrics()` returns counters for monitoring, with no metrics library:

```ts
{ requests: { total, byStatus: { "2xx", "3xx", "4xx", "5xx" } }, rateLimited, webhooks: { waiting, failed }, uptimeSeconds }
```

`rateLimited` counts the requests refused with 429; `webhooks.waiting` is read from the database (deliveries not yet
sent or given up on, up to 1,000), `webhooks.failed` counts the deliveries given up on. Everything but `waiting` is
counted in this process since it started: with several instances, add theirs up. `GET /metrics` shows the same in the
Prometheus text format, for whoever may read the audit log (`audit:read`: an admin key or a site owner); each scrape
is an admin request, so it is in the audit log too.

## Mount it in your own Hono app

```ts
import { createApp, createSqliteDb, drizzleRepository } from "@kvesto/server";

parent.route("/api/kvesto", createApp({ repository: drizzleRepository(createSqliteDb("kvesto.db")) }));
```

`createApp` takes any `SurveyRepository`, so another database can be
plugged in without touching the routes. A repository of your own should return `piiKeys` on a response (the paths of
its answers that were personal when it was stored, such as `email` or `kids/kidName`) and honour `ResponseFilter.piiHidden`;
one that does neither is masked by the survey as it is now only, so answers stay visible after the survey drops a `pii` mark. Migrations run automatically when `createSqliteDb` opens the database.

| Method | Path | |
| --- | --- | --- |
| GET | `/health` | Health check |
| GET | `/health/ready` | Readiness check: 503 while the database does not answer |
| GET | `/metrics` | Counters in the Prometheus text format (`audit:read`) |
| GET, POST | `/surveys` | List / create surveys |
| GET, PUT, DELETE | `/surveys/{id}` | Read / create-or-replace / delete a survey |
| GET, POST | `/surveys/{id}/responses` | List (paginated) / submit responses |
| POST | `/surveys/{id}/files` | Upload a file for a file question |
| GET | `/surveys/{id}/files/{fileId}` | Download an uploaded file |
| GET | `/openapi.json`, `/docs` | OpenAPI document and API reference (`kvesto-server` serves them only with `KVESTO_DOCS=on`; the page loads a pinned script from jsdelivr under a Content Security Policy that allows only that) |

## Hosted page offline

`/s/{id}` registers a service worker (`/s/sw.js`, scope `/s/`) that keeps the page, its files and the survey for
offline use after the first visit, and queues responses until the connection returns (see `offlineQueue` in
`@kvesto/core`). Add `?mode=kiosk` for a shared device. A response sent twice with the same `meta.idempotencyKey`
is stored once.

## Invitations and reminders

`POST /surveys/{id}/contact-lists` stores people (an email address or an international phone number, and a name);
`POST /surveys/{id}/contact-lists/{listId}/send` sends each one a personal link
(`/s/{id}#invite=kvi_…`) with `{link}`, `{name}` and `{unsubscribe}` available in the message. The link counts for
that person and works until they have finished once; only a hash of it is stored. Pass `sendMessage` (or `sendMail`,
for email) to `createApp`, and `publicUrl` so the links in reminders are absolute:

```ts
createApp({
  repository,
  publicUrl: "https://surveys.example.com",
  sendMessage: async ({ channel, to, subject, text }) => {
    if (channel === "email") await smtp.sendMail({ from: "surveys@example.com", to, subject, text }); // nodemailer
    else await twilio.messages.create({ from: "+15550001111", to, body: text }); // Twilio
  },
});
```

A send can ask for reminders (`remind: { afterDays, max }`). Kvesto has no timer: call
`POST /surveys/{id}/reminders` or `await app.invitations.remind()` from your cron job. Someone who opens the
unsubscribe link gets nothing more for that survey, also from later lists. Not done: lists shared across a workspace,
CSV upload, a template per language, bounce handling, and translated unsubscribe pages.

## Exposing the server

Without an `authorize` option the API is open: anyone who can reach it can edit or delete surveys and read every
response. That is fine on localhost, and `createApp` logs a warning so it is never an accident. Before putting the
server on a network, choose who may do what.

**API keys.** `apiKeyAuth` keeps what respondents need public (read a survey, submit a response, upload a file,
fetch an uploaded file by its unguessable URL) and asks for `Authorization: Bearer <key>` for everything else:

```ts
import { apiKeyAuth, createApp } from "@kvesto/server";

createApp({ repository, authorize: apiKeyAuth({ keys: [process.env.KVESTO_ADMIN_KEY!] }) });
// Lock down respondents too (e.g. internal surveys): apiKeyAuth({ keys, publicActions: [] })
```

On the browser side, pass the key with `httpStorage({ baseUrl, headers: { authorization: "Bearer …" } })`. A key in
a browser app is visible to its users, so only do that in an admin tool you host privately.

**Your own check.** `authorize(c, { action, surveyId })` runs before every API action, with the Hono context, so it
can read your session cookie or verify a JWT. Return `true` to allow, `false` for a 403, or your own `Response`:

```ts
createApp({
  repository,
  authorize: async (c, { action, surveyId }) => {
    if (action === "survey:read" || action === "response:create") return true;
    const user = await getUser(c.req.header("cookie"));
    return user?.canManage(surveyId) ?? false;
  },
});
```

The actions are `survey:list`, `survey:read`, `survey:write` (create, replace, delete), `response:create`,
`response:read`, `file:upload` and `file:read`. `/health`, `/openapi.json` and `/docs` are always public. Pass
`authorize: openAccess` to allow everything without the warning, for example in tests.

Point the browser side at it with `httpStorage({ baseUrl })` from [`@kvesto/core`](https://www.npmjs.com/package/@kvesto/core).

## Webhooks

`POST /surveys/{id}/webhooks` with `{ "url": "https://…", "events": ["response.completed", "response.updated"] }`
returns the webhook with a `secret`, shown only that once. Each event is POSTed as JSON:

```json
{ "event": "response.completed", "surveyId": "feedback", "sentAt": "…", "response": { "id": "…", "answers": { } } }
```

with `Kvesto-Event`, `Kvesto-Delivery` (an id, the same on retries) and `Kvesto-Signature: t=<unix seconds>,v1=<hex>`,
an HMAC-SHA256 of `t.body` with the secret. Check it on the receiving side against the raw body:

```ts
import { verifyWebhook } from "@kvesto/server"; // or the same few lines in any language:
// hmac = HMAC_SHA256(secret, `${t}.${rawBody}`); compare in constant time; refuse an old t (replays)
if (!verifyWebhook(secret, req.headers["kvesto-signature"], rawBody)) return res.status(401).end();
```

A delivery that doesn't get a 2xx is retried after 10 s, 1 min, 5 min, 30 min and 2 h, then marked failed;
`GET /surveys/{id}/webhooks/{webhookId}/deliveries` shows the log. A restart loses the retry timers: waiting
deliveries then go out on the next request, or on a timer with `webhooks: { pollEverySeconds: 60 }` (on in
`kvesto-server`). Several servers on one database share the work: a delivery being sent is claimed for the attempt's
timeout plus a minute, so only one server sends it, and if that server stops, another sends it once the claim runs
out. Managing webhooks is the `webhook:manage` action
(admin-only with `apiKeyAuth`). For in-process integrations, `createApp({ onResponse: (event, response, survey) => … })`.
[`@kvesto/integrations`](../integrations) is a ready-made receiver that passes responses on to Google Sheets, Slack
and automation tools.

**Outbound requests are guarded.** The server only calls public https URLs: private, loopback, link-local and cloud
metadata addresses are refused after DNS resolution, checked again before every delivery (so a name that starts
pointing inside your network is caught), the connection itself checks the address it uses (DNS rebinding), and
redirects are never followed. A `webhooks: { fetch }` of your own, say for a proxy, resolves names itself without
that last check. For local development pass
`webhooks: { outbound: { allowHttp: true, allowPrivate: true } }`. The same check is exported as `guardOutboundUrl`.

## Comments and live co-editing

Editors can comment on a survey's elements: `GET` and `POST /surveys/{id}/comments`,
`PATCH /surveys/{id}/comments/{commentId}` (text, or `resolved: true | false`) and `DELETE`, all with `survey:write`
like the draft they are about (`survey:read` is public, for respondents).
The signed-in user is the author; only the author or a workspace owner may change a comment's text or delete it
(deleting takes its replies along). `httpStorage` in `@kvesto/core` has the matching methods.

For live co-editing, `liveSync({ baseUrl, surveyId })` from `@kvesto/core` connects the editor (`collaborate` in
`@kvesto/editor`) to `POST /surveys/{id}/live` (send a change, needs `survey:write`) and the server-sent events of
`GET /surveys/{id}/live?since=<epoch>:<seq>` (also `survey:write`; a browser's `EventSource` sends the session cookie, other
clients an `Authorization` header). The server applies each change to the draft and saves it, one at a time per
survey, numbers it, and sends it to every editor of that survey. A change that would leave the survey invalid is
refused (422) and reaches nobody; a retried change (same `clientId` and `changeId`) is applied once. Saving the whole
survey (`PUT /surveys/{id}`) and a rollback take their turn between the live changes too, and reach the editors as one
change of `clientId` `kvesto-server` with what they changed in the draft, so every editor ends with what was saved
and later live changes apply to it.
`GET /surveys/{id}?draft=true` answers with `X-Kvesto-Live-Seq`, `<epoch>:<seq>`: the survey's live channel and the
number of the last change the draft it returns holds (read between changes, so it is exact; seq `0` before the
first). A client that loads the draft and then listens should pass it as `?since=`, so it gets every change made in
between and none twice (`liveSync` does, after `httpStorage(...).loadDraft(id)`). Event ids are `<epoch>:<seq>` too,
so a reconnecting `EventSource` sends where it is in `Last-Event-ID` (which wins over `since`); the `seq` inside each
change stays a number.

**The order of changes is kept in the server's memory**, with the last 500 changes per survey for editors that
reconnect (an editor further behind gets `event: reset`, data `{ "seq": n, "epoch": "…" }`). A restart starts it
again with a new random epoch, as does a survey nobody edited for an hour, so an editor that comes back with a
position from another epoch (or a bare seq above 0) gets a reset instead of silently missing changes. After a reset
the editor stops sharing its edits and shows "Out of sync": reload the draft and mount the editor again with a fresh
`liveSync`. Several instances don't share it: behind a load balancer, send all `/surveys/{id}/live` requests for one survey to
the same instance (sticky sessions, for example by hashing the path), or run one instance for editing. Proxies
must not buffer the event stream (it carries `X-Accel-Buffering: no` for nginx).

## License

MIT
