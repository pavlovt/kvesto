# create-kvesto

Start a [Kvesto](https://github.com/pavlovt/kvesto) project with one command:

```sh
npm create kvesto@latest my-surveys
```

(also `pnpm create kvesto`, `yarn create kvesto`, `bun create kvesto`). It asks what you are making, writes the
project, installs it, checks the example survey, makes a first git commit and prints what to do next. It only writes
files inside the new folder, and it refuses a folder that already has files in it.

## What you can make

| `--template` | You get |
| --- | --- |
| `app` (default) | A self-hosted survey app: the Kvesto server with its editor and dashboard at `/app`, a `.env` with a generated secret and admin key, and the example survey loaded on first start. |
| `embed` | A survey inside a [Vite](https://vite.dev) site, with `--framework plain\|react\|vue\|svelte`. `--server local` (default) adds a `server/` folder with the settings of a Kvesto server that stores the answers; `--server none` leaves it out. |
| `library` | The smallest start: `kvesto`, one survey JSON file, a script that validates it and a page that shows it. Nothing runs on a server. |

Extras, with `--features a,b`:

| Feature | For | What it adds |
| --- | --- | --- |
| `docker` | app, embed with a server | `Dockerfile`, `.dockerignore`, `docker-compose.yml` with a volume for the data. |
| `postgres` | app, embed with a server | The `pg` driver, `KVESTO_DATABASE_URL` and a generated password in `.env`, and a Postgres service in the compose file. |
| `oidc` | app, embed with a server | The sign-in variables in `.env`, commented out. |
| `editor`, `dashboard` | embed, library | An `admin.html` page with the survey editor and the results dashboard. |
| `types` | embed | `src/survey.ts`: the survey as typed code, with the answers' type inferred from it. |

Other options: `--example` / `--no-example` (the customer-feedback survey, or a blank one), `--auth key|accounts` (one
admin key, or accounts kept by the server), `--pm npm|pnpm|yarn|bun`, `--no-install`, `--no-git`, and `-y` / `--yes`
to take every default and ask nothing (also what happens without a terminal). `create-kvesto --help` lists them.

```sh
npm create kvesto@latest my-surveys -- --template embed --framework react --features editor,dashboard --yes
```

## Secrets

The admin key and the signing secret are made with `node:crypto` and written only to `.env` (mode `0600` where the
system has modes), which the generated `.gitignore` excludes. The admin key is printed once at the end: store it. With
`--auth accounts` the first screen of the app creates the first owner, so open it before anyone else can.

## License

MIT
