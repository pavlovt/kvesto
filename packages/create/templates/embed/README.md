# {{name}}

A [Kvesto](https://pavlovt.github.io/kvesto/) survey inside a site, with {{frameworkName}}.

```sh
{{run}} dev        # http://localhost:5173
{{run}} build      # a static site in dist/
{{run}} validate   # checks surveys/{{surveyFile}} against the format
```

- `surveys/{{surveyFile}}` is the survey. Edit it, or build it visually in the editor.
- `src/` shows it on the page; answers are logged to the console until you send them somewhere.
{{#if server}}
- `server/` holds the settings for the Kvesto server that stores the answers: `{{run}} server` starts it on port 3000, and
  the page sends answers to it through `/api`. The first time it starts it adds the survey to its database. Open
  <http://localhost:3000/app> to edit surveys and read the results{{#if accounts}}; open it before anyone else can, as the first
  screen makes the first owner{{/if}}{{#unless accounts}}; sign in with the admin key in `server/.env`{{/unless}}.

  In production, `{{run}} build` makes only the static site in `dist/`. Serve it from any static host and route `/api` on
  the same host to the Kvesto server (a reverse proxy that strips the `/api` prefix, as the dev proxy in `vite.config.js`
  does), or change `baseUrl` in `src/` to the server's address.
{{/if}}
{{#if adminPage}}
- `admin.html` has the {{adminWhat}}: <http://localhost:5173/admin.html>.
{{/if}}
