# Self-hosting

One process gives a team a working survey tool: the API, the survey pages (`/s/{id}`, `/l/{id}`), and an app at
`/app` with the survey list, the editor and the results, all on one origin. There is no code to write.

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

> The image has not been built in CI yet on a registry: `.github/workflows/docker.yml` builds it, starts it and checks
> `/health`, `/app` and the key on each change to the server or apps. Publishing, signing and scanning it are still to do.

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

## Settings

Everything is configured with environment variables.

| Variable | Default | |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on |
| `KVESTO_DB` | `kvesto.db` (`/data/kvesto.db` in the image) | The SQLite file |
| `KVESTO_API_KEYS` | none | Comma-separated admin keys. With neither this nor sign-in, **anyone can edit surveys**: only for localhost |
| `KVESTO_SECRET` | random per start | Signs sessions, start tokens and respondent ids. Set it so they survive a restart |
| `KVESTO_PUBLIC_URL` | the request's address | The address people open it at: used in emails and links, and for the sign-in callback |
| `KVESTO_APP` | on | `off` turns the app at `/app` off (API and survey pages only) |
| `KVESTO_OIDC_ISSUER`, `KVESTO_OIDC_CLIENT_ID`, `KVESTO_OIDC_CLIENT_SECRET` | none | Sign-in with OpenID Connect (needs `KVESTO_SECRET` and `KVESTO_PUBLIC_URL`) |
| `KVESTO_OIDC_ADMINS` | none | Emails that are owners everywhere |
| `KVESTO_OIDC_DEFAULT_ROLE` | `viewer` | The role of everyone else for surveys with no workspace: `owner`, `editor`, `analyst`, `viewer` or `none` (refuse them) |
| `KVESTO_OIDC_ALLOWED_DOMAINS` | any | Only these email domains may sign in |
| `KVESTO_ENCRYPTION_KEYS` | none | `id:base64key,…` encrypts `pii` answers and files at rest |
| `KVESTO_S3_BUCKET`, `KVESTO_S3_REGION`, `KVESTO_S3_ACCESS_KEY_ID`, `KVESTO_S3_SECRET_ACCESS_KEY`, `KVESTO_S3_ENDPOINT`, `KVESTO_S3_PREFIX` | none | Keep uploaded files in an S3-compatible bucket instead of the database |
| `KVESTO_ADMIN_ORIGINS` | none with keys | Other origins allowed to call the admin routes from a browser (not needed for `/app`). Sign-in doesn't work from them: they need a token |
| `KVESTO_RATE_LIMIT` | on | `off` turns the rate limits off |
| `KVESTO_TRUST_PROXY` | `0` | How many proxies sit in front, for client addresses |

Put it behind HTTPS (a reverse proxy such as Caddy or nginx): the session cookie is `Secure`. `/health` answers 200
for a load balancer, and `SIGTERM` stops it gracefully: it stops taking connections, lets requests finish, and
closes the database.

## Backups

The data is the SQLite file (and the bucket, if you use one). It runs in WAL mode, so don't copy the file with `cp`
while the server is writing. Use SQLite's own backup, which is safe on a running database:

```sh
sqlite3 /data/kvesto.db ".backup '/backups/kvesto-$(date +%F).db'"
```

Keep the `KVESTO_ENCRYPTION_KEYS` and `KVESTO_SECRET` somewhere safe too: a backup of encrypted answers is useless
without the keys.

## Not there yet

Postgres for larger installs, sign-in with an email and password when there is no identity provider, a first-run
screen, the page behind an invitation link, and a signed, scanned image on a registry.
