<p align="center"><img src="docs/assets/kvesto-banner.svg" alt="Kvesto: open source surveys, anywhere. Surveys from JSON." width="100%"></p>

# Kvesto

[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/pavlovt/kvesto/badge)](https://scorecard.dev/viewer/?uri=github.com/pavlovt/kvesto)

Kvesto is a fully open source survey library. Define surveys as JSON and render them anywhere with a
lightweight JavaScript core. Build surveys visually in the editor and explore responses in the dashboard.

Storage is just a setting. Keep responses in the browser, plug in your own backend, or use the included Hono server
with SQLite and documented OpenAPI endpoints. Everything is MIT, including the editor and the dashboard.

> **Status:** under active development, before 1.0. The survey format, the renderer, the editor, the dashboard and
> the server (SQLite, Postgres and MySQL) all work and are tested, and minor releases can still change the API. See
> [CHANGELOG.md](CHANGELOG.md) for what changed and [ROADMAP.md](ROADMAP.md) for what comes next.

**Documentation: https://pavlovt.github.io/kvesto/** (sources in [`docs/guide`](docs/guide)). Try the
[editor demo](https://pavlovt.github.io/kvesto/demo/).

## Quick start

```sh
npm install kvesto
```

```ts
import { mountSurvey } from "kvesto";
import "kvesto/styles.css"; // optional default theme

mountSurvey(document.getElementById("survey")!, {
  survey: {
    schemaVersion: 1, id: "hello", title: "Hello",
    pages: [{ id: "p1", elements: [{ id: "name", type: "text", title: "Your name", required: true }] }],
  },
  onComplete: ({ response }) => console.log(response.answers),
});
```

Next: [Getting started](docs/guide/getting-started.md) (embedding, React and Vue, storage),
[Survey JSON](docs/guide/survey-json.md) (question types, logic, languages, quizzes), [Results](docs/guide/results.md)
and the [Server](docs/guide/server.md).

## Packages

| Package | What it is |
| --- | --- |
| [`packages/kvesto`](packages/kvesto) | The `kvesto` npm package: one install that re-exports the core, plus a `<script>` bundle (`window.Kvesto`). |
| [`packages/schema`](packages/schema) | The survey JSON format (`schemaVersion: 1`) as Zod schemas, plus `migrateSurvey` for future format upgrades. |
| [`packages/core`](packages/core) | `createSurvey`, validation, paging, a plain-DOM renderer, `summarizeResponses`, and the `SurveyStorage` interface with three adapters. |
| [`packages/server`](packages/server) | REST API built with Hono, `@hono/zod-openapi` and Drizzle ORM on SQLite. Interactive docs at `/docs`. |
| [`packages/editor`](packages/editor) | `@kvesto/editor`: the embeddable survey editor (JSON editor, question palette, live preview) as a Svelte 5 component and a standalone bundle. |
| [`packages/dashboard`](packages/dashboard) | `@kvesto/dashboard`: the embeddable results dashboard as Svelte 5 components and a standalone bundle. |
| [`packages/export`](packages/export) | `@kvesto/export`: Excel export of responses, with no dependencies. |
| [`packages/react`](packages/react) | `@kvesto/react`: a `useSurvey` hook and a `<Survey>` component. |
| [`packages/import`](packages/import) | `@kvesto/import`: turn an XLSForm or a spreadsheet list of questions (`.xlsx`, `.csv`) into a survey, with a report of what couldn't be taken over. |
| [`packages/integrations`](packages/integrations) | `@kvesto/integrations`: send responses from webhooks to Google Sheets, Slack and automation tools (Zapier, Make, n8n), with personal data kept masked. |
| [`packages/mcp`](packages/mcp) | `@kvesto/mcp`: a Model Context Protocol server, so AI agents can edit surveys and read results through a scoped token. |
| [`packages/intercept`](packages/intercept) | `@kvesto/intercept`: show a survey in your app on an event, a URL or a segment, with sampling and frequency caps. |
| [`packages/vue`](packages/vue) | `@kvesto/vue`: a `useSurvey` composable and a `<Survey>` component. |
| [`packages/svelte`](packages/svelte) | `@kvesto/svelte`: a `survey` action and a `surveyStore` store. |
| [`packages/ui-kits`](packages/ui-kits) | `@kvesto/ui-kits`: class maps that style the survey form with Tailwind CSS or shadcn/ui. |
| [`packages/payments`](packages/payments) | `@kvesto/payments`: a payment question whose checkout the server creates and whose status comes only from the provider's signed webhook (Stripe built in). |
| [`packages/create`](packages/create) | `create-kvesto`: `npm create kvesto@latest` writes a working project (a self-hosted app, a survey in a Vite site, or a plain page), with the settings and secrets filled in. |
| [`packages/scheduling`](packages/scheduling) | `@kvesto/scheduling`: a booking question that embeds Calendly and stores the booking id, checked on the server. |
| [`apps/editor`](apps/editor) | SvelteKit demo app around `@kvesto/editor`. |
| [`apps/dashboard`](apps/dashboard) | SvelteKit demo app around `@kvesto/dashboard`. |
| [`apps/docs`](apps/docs) | The documentation site. It renders [`docs/guide`](docs/guide) and the package READMEs, and is deployed to GitHub Pages with the editor demo. |

## Development

Requires Node 22.12+ (the server needs it) and pnpm 10.

```sh
pnpm install
pnpm build        # all packages and apps
pnpm typecheck
pnpm lint
pnpm test         # schema, core (incl. DOM rendering) and API tests
pnpm dev:server   # API on :3000
pnpm dev:editor   # editor on :5173
pnpm dev:dashboard
pnpm dev:docs     # documentation site on :5175
```

The apps use `localStorage` by default. Set `VITE_KVESTO_API=http://localhost:3000` (see `.env.example` in each
app) to point them at the server. `VITE_KVESTO_API_KEY` works in `vite dev` only; a built app leaves it out.

Svelte markup is written in [BraceML](https://github.com/pavlovt/braceml) (`<template lang="braceml">`), compiled by
the `@braceml/svelte` preprocessor. `pnpm typecheck` compiles the templates first so svelte-check sees real markup.

## Security

Report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md). What Kvesto treats as untrusted and
how it defends against it is in the [threat model](docs/threat-model.md).

## License

[MIT](LICENSE)
