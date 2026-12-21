# Self-hosting

One process gives a team a working survey tool: the API, the survey pages (`/s/{id}`, `/l/{id}`), and an app at
`/app` with the survey list, the editor and the results, all on one origin. There is no code to write. To start a project that has this set up, with the settings and secrets written for you, run
`npm create kvesto@latest` (see [`create-kvesto`](https://github.com/pavlovt/kvesto/tree/main/packages/create)).

```powershell
docker compose up
```

The `docker-compose.yml` in the repository builds the image, keeps the SQLite database in a volume and needs one
setting, an admin key, in a `.env` file next to it:

```
KVESTO_API_KEYS=<a long random string>
```

Open `http://localhost:3000/app`, paste the key, and you can create a survey, edit it, **Publish** it, send people the
link shown in the list, and open **Results**. Without Docker: `pnpm install && pnpm build`, then
`node packages/server/dist/serve.js` (the app needs `@kvesto/editor` and `@kvesto/dashboard` built next to the server,
which a checkout has).

> `.github/workflows/docker.yml` builds the image, starts it, checks `/health`, `/app` and the key, and scans it with
> Trivy on each change to the server or apps. A version tag (`v0.6.0`) also pushes it to
> `ghcr.io/pavlovt/kvesto` with provenance and an SBOM, and signs it with cosign (keyless). Check a signature with
> `cosign verify ghcr.io/pavlovt/kvesto:0.6.0 --certificate-identity-regexp "https://github.com/pavlovt/kvesto/" --certificate-oidc-issuer https://token.actions.githubusercontent.com`.
> The workflow has only run on the main branch's checks so far: the first tag is its first real run.

## Signing in your team

The admin key is one shared secret, fine for trying it out. For a team, sign in with any OpenID Connect provider
(Google, Microsoft, Okta, Keycloak…). Register `https://surveys.example.com/auth/callback` with the provider, then:

```
KVESTO_SECRET=<a long random string>          # signs the session cookie
KVESTO_PUBLIC_URL=https://surveys.example.com
KVESTO_OIDC_ISSUER=https://accounts.example.com
KVESTO_OIDC_CLIENT_ID=kvesto
KVESTO_OIDC_CLIENT_SECRET=...
KVESTO_OIDC_ADMINS=you@example.com            # owners of everything
```

People are created on their first sign-in. Create a **workspace** in the app (the creator is its owner), and surveys
made inside it are visible and editable only to its members, with the role they were given. **Team** opens the
Workspaces and Members screens, where an owner changes roles, removes people and invites colleagues by email. The
app does not serve the page behind the invitation link yet: until it does, the invited person's token (after
`#token=` in the link) has to be sent to
[`POST /invitations/accept`](../../packages/server/README.md#users-and-workspaces) by your own page or script.

## Signing in with email and password

With no identity provider, the server can keep the accounts itself:

```
KVESTO_SECRET=<a long random string>
KVESTO_LOCAL_ACCOUNTS=on
```

On first start with no accounts, the log prints a **setup code** (or set `KVESTO_SETUP_CODE`). Open `/app`: the
first-run screen asks for the code, an email address, a name and a password, and makes the first owner. After that
there is no setup screen and the code stops working. Owners invite colleagues from **Team**; the link in the
invitation email opens `/accept-invitation`, where the person chooses a password and joins the workspace, or, when
they already have an account, signs in and accepts. Passwords are stored as scrypt hashes, are at least 12 characters
(`KVESTO_MIN_PASSWORD_LENGTH`), guessing is rate limited per address and per account, and changing or resetting a
password ends the account's other sessions. A lost password is reset by an owner, who sends a reset link from
**Team**. Local accounts and OpenID Connect can be used together; the sign-in screen then offers both. Invitation and
reset links are sent through the server's `sendMail` hook, so set it up in your own `serve` script, or pass them on
yourself: the owner sees the link when no mail hook is set; with `KVESTO_SMTP_URL` (below) the server sends them itself.

### Two-step sign-in

A local account can ask for a code from an authenticator app (any TOTP app: 6 digits, 30 seconds) as well as the
password. Each person turns it on for themselves: **Account** in the app's bar, the password, a key to put in the app (or
the `otpauth://` address, for a QR code of your own), and a code from the app. The ten recovery codes it then shows are
shown once and each signs in once, for a lost phone. A code is good once, and a password reset link does not sign in an
account that has the second factor: the code is asked for after it, too. When someone loses both the phone and the codes,
a site administrator takes the second factor away with `DELETE /users/{userId}/two-factor`, or on the server's machine:

```
kvesto-server reset-two-factor ana@example.com
```

With `KVESTO_ENCRYPTION_KEYS` set, the app's secret is kept encrypted with those keys (run `kvesto-server reencrypt`
once to encrypt the secrets stored before); without them it is kept as it is, so protect the database as you do the
password hashes. Accounts from an
identity provider use that provider's own second factor.

## Settings

Everything is configured with environment variables.

| Variable | Default | |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on |
| `KVESTO_DB` | `kvesto.db` (`/data/kvesto.db` in the image) | The SQLite file |
| `KVESTO_DATABASE_URL` | none | `postgres://user:password@host/db` or `mysql://user:password@host/db` keeps the data in Postgres or MySQL instead (the `KVESTO_DB` file is not used). See [Postgres](#postgres) and [MySQL](#mysql) |
| `KVESTO_SURVEYS_DIR` | none | A folder of survey JSON files. Each one the database doesn't have yet is added at start, and none is ever changed after that |
| `KVESTO_API_KEYS` | none | Comma-separated admin keys. With neither this nor sign-in, **anyone can edit surveys**: only for localhost |
| `KVESTO_SECRET` | made once, kept in the database | Signs sessions, start tokens, file links and respondent ids. Sign-in needs it set; without it the server makes one at the first start, keeps it in the database and uses it for everything but sessions |
| `KVESTO_PUBLIC_URL` | the request's address | The address people open it at: used in emails and links, and for the sign-in callback |
| `KVESTO_APP` | on | `off` turns the app at `/app` off (API and survey pages only) |
| `KVESTO_OIDC_ISSUER`, `KVESTO_OIDC_CLIENT_ID`, `KVESTO_OIDC_CLIENT_SECRET` | none | Sign-in with OpenID Connect (needs `KVESTO_SECRET` and `KVESTO_PUBLIC_URL`) |
| `KVESTO_OIDC_ADMINS` | none | Emails that are owners everywhere. Checked on every request, as is the default role: a change applies to signed-in people at once |
| `KVESTO_OIDC_DEFAULT_ROLE` | `viewer` | The role of everyone else for surveys with no workspace: `owner`, `editor`, `analyst`, `viewer` or `none` (refuse them) |
| `KVESTO_OIDC_ALLOWED_DOMAINS` | any | Only these email domains may sign in |
| `KVESTO_OIDC_REQUIRE_VERIFIED_EMAIL` | off | An email the provider marks `email_verified: false` is never trusted (for admins, allowed domains or invitations); `on` also ignores one it doesn't mark as verified, for providers that always send the claim |
| `KVESTO_LOCAL_ACCOUNTS` | off | `on` keeps accounts (email and password) in this server's database (needs `KVESTO_SECRET`) |
| `KVESTO_SETUP_CODE` | made at each start while there are no accounts | The code for the first-run screen |
| `KVESTO_MIN_PASSWORD_LENGTH`, `KVESTO_SESSION_HOURS` | `12`, `8` | Shortest password, and how long a sign-in lasts (accounts and OIDC alike) |
| `KVESTO_SMTP_URL` | none | Lets the server send mail itself (response emails, invitations, reset links): `smtp://user:password@host:587?from=Kvesto%20%3Ckvesto@example.com%3E` upgrades with STARTTLS, `smtps://…:465?…` is TLS from the start. A password is not sent over an unencrypted connection (except to the same machine) unless `?insecure=1`. `&tls=required` sends nothing unless the connection is encrypted (`smtps://` or STARTTLS); without it, mail goes in clear when the server has no STARTTLS. A message is dropped after 60 s in all. One connection per message, plain text; for a high volume pass your own `sendMail` |
| `KVESTO_TURNSTILE_SECRET`, `KVESTO_TURNSTILE_SITE_KEY` | none | Both: [Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/) for surveys with `settings.antiSpam.challenge`. The survey's page shows the widget when the answers are sent, and the server checks the token |
| `KVESTO_ENCRYPTION_KEYS` | none | `id:base64key,…` encrypts `pii` answers, files, webhook secrets, contacts and two-step sign-in secrets at rest |
| `KVESTO_S3_BUCKET`, `KVESTO_S3_REGION`, `KVESTO_S3_ACCESS_KEY_ID`, `KVESTO_S3_SECRET_ACCESS_KEY`, `KVESTO_S3_ENDPOINT`, `KVESTO_S3_PREFIX` | none | Keep uploaded files in an S3-compatible bucket instead of the database |
| `KVESTO_ADMIN_ORIGINS` | none with keys or sign-in | Other origins allowed to call the admin routes from a browser (not needed for `/app`). Sign-in doesn't work from them: they need a token |
| `KVESTO_RATE_LIMIT` | on | `off` turns the rate limits off |
| `KVESTO_TRUST_PROXY` | `0` | How many proxies sit in front, for client addresses (a whole number, 0 or more; anything else stops the start) |
| `KVESTO_DOCS` | off | `on` serves `/openapi.json` and the API reference at `/docs` (its script comes from a CDN) |
| `KVESTO_PURGE_HOURS` | `24` | How often responses older than their survey's `retentionDays` are deleted (also at start); `off` never deletes them |

Put it behind HTTPS (a reverse proxy such as Caddy or nginx): the session cookie is `Secure`. `/health` answers 200
while the process is up, `/health/ready` answers 200 only while the database answers too (503 otherwise: point a
load balancer or a readiness probe at it), and `SIGTERM` stops it gracefully: it stops taking connections, lets requests finish, and
closes the database. `/metrics` gives Prometheus the counts of responses by status, refusals with 429 and webhook
deliveries waiting or given up on, counted per instance; it needs what the audit log needs (an admin key or a signed-in site owner), and each
scrape is written to the audit log.

## Backups

The data is the SQLite file (and the bucket, if you use one). It runs in WAL mode, so don't copy the file with `cp`
while the server is writing. Use SQLite's own backup, which is safe on a running database:

```sh
sqlite3 /data/kvesto.db ".backup '/backups/kvesto-$(date +%F).db'"
```

Keep the `KVESTO_ENCRYPTION_KEYS` and `KVESTO_SECRET` somewhere safe too: a backup of encrypted answers is useless
without the keys.

The keys cover `pii` answers, uploaded files, webhook secrets, contacts (addresses and names) and the secrets of
two-step sign-in only. Users' emails,
other answers, survey definitions, comments, the audit log and the secret kept in the `settings` table are stored in
the clear, so encrypt the disk and protect the database and its backups. After turning encryption on, run
`kvesto-server reencrypt` once to encrypt what was stored before. On SQLite the old plain text stays in free pages of the database file until the file is vacuumed
(`VACUUM`) and in older backups, so vacuum it after `reencrypt` and replace the old backups.

## Postgres

SQLite is enough for most teams. For a larger install, a managed database or a server with several copies of Kvesto,
use Postgres: `docker compose -f docker-compose.postgres.yml up` starts Kvesto with a Postgres container (set
`POSTGRES_PASSWORD` and `KVESTO_API_KEYS` in `.env`), or set `KVESTO_DATABASE_URL` yourself. The tables are created on
the first start. Back it up with `pg_dump`. Data is not moved between SQLite and Postgres for you. Details are in
[Databases](../../packages/server/README.md#databases).

## MySQL

MySQL 8.0.13 or newer works the same way: `docker compose -f docker-compose.mysql.yml up` starts Kvesto with a MySQL
container (set `MYSQL_PASSWORD` and `KVESTO_API_KEYS` in `.env`), or set `KVESTO_DATABASE_URL=mysql://user:password@host/db`
yourself. The tables are created on the first start, with a case-sensitive collation (`utf8mb4_bin`), so ids behave as
they do in SQLite. Back it up with `mysqldump --single-transaction`. MariaDB is not supported (the migrations use a
generated column and `JSON` functions written for MySQL 8). MySQL stores JSON with its keys sorted, so a survey read back
has the same content, but its object keys may be in another order.

## Not there yet

Moving an existing SQLite database to Postgres or MySQL.
