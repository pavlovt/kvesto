# {{name}}

A self-hosted [Kvesto](https://pavlovt.github.io/kvesto/) survey app: build surveys, share them, and read the results.

```sh
{{run}} dev      # restarts when files change
{{run}} start    # for real use
```

Open <http://localhost:3000/app>.

{{#if accounts}}
**Open it before anyone else can.** The first screen creates the first owner and asks for the setup code that was
printed in the terminal where the server started. Until you do, anyone who can reach the address can do it.
{{/if}}
{{#unless accounts}}
Sign in with the admin key from `.env` (`KVESTO_API_KEYS`). It is the password to the app: keep it safe, and keep
`.env` out of git (the generated `.gitignore` already does).
{{/unless}}

- `.env` holds your settings and secrets. `.env.example` lists every setting.
- `data/` holds the database (and uploads). Back it up; it is not in git.
{{#if example}}
- `surveys/` holds the example survey. It is added to the database the first time the server starts; after that the
  database is the source of truth, and the app's editor changes it.
{{/if}}
{{#if example}}
- `{{run}} validate` checks the survey file against the format.
{{/if}}

Settings and deployment: <https://pavlovt.github.io/kvesto/guide/self-hosting>.
