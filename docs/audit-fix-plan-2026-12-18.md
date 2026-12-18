# Audit fix plan, second audit (M90)

Fixes for the findings of [audit-2026-12-18.md](audit-2026-12-18.md) that are still open after the commits
`d4ad00b` and `99b74b7` (F1 to F4, F6 to F10, and parts of F11, F16 and F19 are done). Every fix starts with a test
that fails, gets a line under `## Unreleased` in CHANGELOG.md with M90, and needs no version bump (RELEASING.md: all
packages get one version at release). Run `pnpm build`, `pnpm typecheck`, `pnpm lint` and `pnpm test` before a step
is called done, and the browser tests of a package whose pages changed.

**Model and effort** say what the step needs: Opus where the fix depends on judging threats, an API contract or a
design that is costly to undo; Sonnet where the fix is clear and the work is mechanical; Haiku for edits with no
reasoning in them. A step marked "ask first" changes a public API, a file format or behaviour in a way that is
costly to undo, so it waits for a decision. A step marked "plan first" gets a written plan (Opus) that is approved
before any code, and the plan's own steps then name their model.

## Phase 1 · Small, clear fixes

| # | Fix | Where | Model, effort | Status |
| --- | --- | --- | --- | --- |
| 1.1 | `clientAddress`: with `trustProxy` higher than the number of `X-Forwarded-For` entries, use the socket address, never the first (client-written) entry (F15) | `server/src/abuse.ts` | Opus, medium | Done (exactly as many entries as trusted proxies still takes the first one: the outermost trusted proxy added it) |
| 1.2 | `KVESTO_SESSION_HOURS`, `KVESTO_MIN_PASSWORD_LENGTH` and `PORT`: refuse a value that is not a positive number at start, with a message, as `KVESTO_PURGE_HOURS` does (F15) | `server/src/serve.ts` | Sonnet, low | Done |
| 1.3 | MCP: `AbortSignal.timeout` on `api()`, with an option for the number of seconds (F13) | `mcp/src/index.ts` | Sonnet, low | Done |
| 1.4 | MCP: respondent data in tool output goes inside a marked block with a line saying it is respondent data and not instructions (F13) | `mcp/src/index.ts` | Opus, medium | Done (`list_responses` and `summarize_responses`; a random UUID boundary per call, `<respondent-data-…>` … `</respondent-data-…>`; the output is no longer bare JSON) |
| 1.5 | MCP: a read-only option that leaves out the tools that create, update, publish or delete (F13) | `mcp/src/index.ts`, its README | Sonnet, medium | Done |
| 1.6 | The embed's popup becomes a `<dialog>` opened with `showModal()`: focus stays inside and returns to the button that opened it; a browser test for both (F14) | `server/src/hosted.ts`, `server/test/e2e/` | Sonnet, medium | Done: `<dialog>` + `showModal()`, browser test (Chromium, Firefox, WebKit); no vm unit test, hosted.test.ts does not inspect the script |
| 1.7 | The unsubscribe screen of the hosted page uses the survey's language, with the labels of the locale packs (F14) | `server/src/hosted.ts`, `core/src/locales/` | Sonnet, medium | Done |
| 1.8 | A single edit of more than 1,000 operations is sent as several changes instead of one the server refuses (the rest of F7.1) | `editor/src/lib/doc/collab.ts` | Sonnet, medium | Done |

## Phase 2 · Documents

| # | Fix | Where | Model, effort | Status |
| --- | --- | --- | --- | --- |
| 2.1 | Say exactly what `KVESTO_ENCRYPTION_KEYS` covers (`pii` answers and files) and what it does not (contact lists, users' emails, webhook secrets, the kept secret) (F12) | `SECURITY.md`, `docs/threat-model.md`, `docs/guide/self-hosting.md` | Sonnet, low | Done |
| 2.2 | Fold the open items of the three audit documents into ROADMAP.md, and mark the audits as closed there (F19) | `ROADMAP.md`, `docs/audit*.md` | Sonnet, low | Done |
| 2.3 | RELEASING.md: a release with more than a few milestones goes out first as `x.y.0-rc.1` on the `next` tag, with a week of real use (F19) | `RELEASING.md` | Haiku, low | Done |

## Phase 3 · Operations

| # | Fix | Where | Model, effort | Status |
| --- | --- | --- | --- | --- |
| 3.1 | Docker: the final stage holds only `pnpm deploy --prod` of `@kvesto/server`; the image still passes the checks of `.github/workflows/docker.yml` (F17) | `Dockerfile`, `.dockerignore` | Sonnet, medium | Done: image built and the docker.yml checks run locally (health, /app, key, 401, exit 0); the Trivy scan was not run |
| 3.2 | Docker: base images pinned by digest, and Dependabot set to move them (F17) | `Dockerfile`, `.github/dependabot.yml` | Haiku, low | Done |
| 3.3 | Metrics: counters for requests, webhook deliveries waiting and rate-limit refusals, read through `app.metrics()` or an `onMetric` hook; no metrics dependency (F11). Ask first: the shape of the hook is public API | `server/src/app.ts`, `abuse.ts`, `webhooks.ts` | Opus, medium | Done: `app.metrics()` (a snapshot, no push hook) and `GET /metrics` in the Prometheus text format behind `audit:read`; counted per instance, every 429 is a refusal, waiting deliveries read from the database (capped at 1,000) |
| 3.4 | Coverage: `vitest --coverage` in CI for the packages, the numbers printed in the job summary, no threshold yet (F16). Needs `@vitest/coverage-v8` as a dev dependency | `.github/workflows/ci.yml`, package `vitest.config.ts` files | Sonnet, low | Done |
| 3.5 | The browser tests also run in Firefox and WebKit in CI (F16) | `*/test/e2e/`, `.github/workflows/ci.yml` | Sonnet, medium | Done: `KVESTO_E2E_BROWSER` and a non-blocking CI job; locally Firefox passes (one flaky timeout once), WebKit fails the 2 offline tests |
| 3.6 | A smoke test for each of the three apps: it builds, opens and shows its first screen (F16) | `apps/*` | Sonnet, medium | Done: vitest SSR render for the editor and dashboard apps (happy-dom is not installed there), static build check for docs; mounting in a DOM and `vite build` inside the tests were not done |

## Phase 4 · Fixes that need a design decision

| # | Fix | Where | Model, effort | Status |
| --- | --- | --- | --- | --- |
| 4.1 | Until 4.2: `httpStorage.listResponses` pages by the server's cursor instead of by offset, so a response arriving during the load is neither skipped nor read twice (F5) | `core/src/adapters/http.ts` | Sonnet, medium | Done |
| 4.2 | Plan first: `GET /surveys/{id}/summary` (counts per question and completion, with the filters of the list route, `pii` rules kept), run with the summary code of `@kvesto/core` on the server, on all three databases (F5) | plan: `server/src/routes.ts`, `app.ts`, repositories ×3, `core/src/summary*` | Opus, high (plan); Sonnet, high (code) | Done (M90). Decisions: `?answer=` also matches inside a list answer on all three databases; samples are now the latest answers (the route summarizes oldest first); completion follows the filters except the status |
| 4.3 | The dashboard reads the summary route and pages its table on the server; `@kvesto/mcp` reads the summary instead of up to 10,000 responses (F5). After 4.2 | `dashboard/src/lib/`, `core/src/adapters/http.ts`, `mcp/src/index.ts` | Sonnet, high | Done (M90). Same decisions as 4.2 (`?answer=` matches inside lists, samples are the latest answers, completion follows the filters); the MCP option `maxSummaryResponses` is now ignored |
| 4.4 | Ask first: an OIDC role is checked again during the session (a shorter role lifetime in the cookie, or a re-check against `KVESTO_OIDC_ADMINS` on each request), so removing an admin takes effect before the next sign-in (F15) | `server/src/oidc.ts`, `serve.ts` | Opus, high | Done: re-check on each request. `userAuth({ role })` and `oidcLogin({ recheckRole })` ask the `role` hook again with the session's sub, email and name; `kvesto-server` passes its admin-list rule. A role from other claims (groups) keeps the session length (shorten `sessionSeconds`) |
| 4.5 | Ask first: sign-in with the kept secret when `KVESTO_SECRET` is not set, or leave it required as now (F9) | `server/src/serve.ts` | Opus, medium | Decided: sign-in keeps requiring `KVESTO_SECRET`. A session signed with a key that lies in the same database as the data would give nothing a database copy does not already give; the stock server says so at start and in the docs. No code change |
| 4.6 | Ask first: seal webhook secrets and contact lists with the encryption keys, with `reencrypt` covering them, on all three databases (F12) | repositories ×3, `invitations.ts` ×3, `encryption.ts` | Opus, high | Done (sealed like `pii` answers: the webhook `secret` and the contact's `email`, `phone` and `name`, opened in the repository so callers get plain text; unsubscribing matches addresses in memory instead of a keyed-hash column, so no new column; MySQL `contacts.email` becomes `text`, as a sealed value outgrows 255; `reencrypt` adds `webhooks` and `contacts` counts) |
| 4.7 | Plan first: the editor and the dashboard take their interface texts from a labels object, with English as the default and one more language as proof (F14) | `editor/src/lib/`, `dashboard/src/lib/` | Opus, medium (plan); Sonnet, medium (code) | Done: flat typed key objects (`en.ts`, `labels.ts`), an optional `labels` prop on every exported component, German (`locales/de`) as proof; editor 671 keys, dashboard 316 keys |

## Phase 5 · Structure (no behaviour change)

Each step is a refactor: one move at a time, the existing tests pass unchanged after each, and one area per commit.

| # | Fix | Where | Model, effort | Status |
| --- | --- | --- | --- | --- |
| 5.1 | Plan first: split `createApp` by area (responses, files, review, collaboration, hosted, app), each a function that takes the shared context (F18) | `server/src/app.ts` | Opus, high (plan); Sonnet, medium (each area) | Done |
| 5.2 | Plan first: one implementation for the Postgres and MySQL repositories, with the dialect differences as arguments; then the same for `invitations.ts` and `workspaces.ts` (F18) | `server/src/pg/`, `server/src/mysql/` | Opus, high (plan); Sonnet, high (code) | Done |
| 5.3 | Split `schemas.ts`, `render.ts` and `PropertyPanel.svelte` by question type or panel, only where a file is being changed anyway (F18) | `schema/src/schemas.ts`, `core/src/render.ts`, `editor/src/lib/panels/PropertyPanel.svelte` | Sonnet, medium | Done (only `PropertyPanel.svelte` was split: 1,567 to 718 lines, with 12 section components and `shared.ts` in `panels/property/`, same DOM checked against the old panel for every palette kind; `schemas.ts` and `render.ts` stay as they are, since nothing else changed them) |

## Order

Phase 1 and 2 first: each step is independent and small. Phase 3 next, with 3.3 after its question is answered.
In phase 4, 4.1 can go at once and 4.2 before 4.3; 4.4 to 4.6 wait for their answers. Phase 5 last, and 5.1 before
any larger new work in `app.ts`, since every route added there makes the split bigger.
