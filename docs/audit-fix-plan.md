# Audit fix plan (M89)

> **Closed.** What is still open is listed in ROADMAP.md, under "Open items from the audits".

Fixes for the findings of [audit.md](audit.md) that were checked against the code on 2026-12-13. Findings not
listed here were not checked yet (step 5.1). Every fix starts with a test that fails, gets a line under
`## Unreleased` in CHANGELOG.md with M89, and needs no version bump (RELEASING.md: all packages get one version at
release).

**Model and effort** say what the step needs: Opus where the fix depends on judging threats, concurrency or an API
contract; Sonnet where the fix is clear and the work is mechanical. A step marked "ask first" changes a public API or
behaviour in a way that is costly to undo, so it waits for a decision.

## Phase 1 · Cross-workspace access (now)

| # | Fix | Where | Model, effort | Status |
| --- | --- | --- | --- | --- |
| 1.1 | A token made in a workspace is refused on another workspace's `/workspaces/:workspaceId/…` routes (audit #1) | `server/src/tokens.ts` | Opus, high | Done |
| 1.2 | `audit:read` is a site-level action like `user:manage`: a workspace role (session or token) no longer reads the whole server's audit log (audit #9) | `server/src/tokens.ts`, `workspaces.ts` (and `pg/`, `mysql/`) | Opus, high | Done |

## Phase 2 · Crashes and broken output (small, clear fixes)

| # | Fix | Where | Model, effort | Status |
| --- | --- | --- | --- | --- |
| 2.1 | Editor: `$state.raw` for the document state, so panels never put Svelte proxies into the document (`DataCloneError`, audit #4) | `editor/src/lib/SurveyEditor.svelte` | Sonnet, medium | Done |
| 2.2 | ui-kits: `[hidden]` hides questions, panels, blocks and buttons again (audit #7); then check the honeypot, map height and hotspot claims | `ui-kits/src/index.ts` | Sonnet, medium | Done |
| 2.3 | `.other` text of a `pii` choice question is masked (audit #8) | `core/src/privacy.ts` | Sonnet, medium | Done |
| 2.4 | Markdown links: control characters before a scheme are stripped before the check, as `files.ts` does (audit #16) | `core/src/markdown.ts` | Sonnet, medium | Done |
| 2.5 | R export: `fileEncoding = "UTF-8-BOM"` (audit #15) | `export/src/stats.ts` | Sonnet, low | Done |
| 2.6 | MySQL `webhook_deliveries.payload` as `LONGTEXT`, with a `drizzle-mysql` migration (audit #12) | `server/src/mysql/schema.ts` | Sonnet, medium | Done |

## Phase 3 · Fixes that need a design decision

| # | Fix | Where | Model, effort | Status |
| --- | --- | --- | --- | --- |
| 3.1 | ReDoS: `regexRisk` counts `?` and adjacent unbounded quantifiers (audit #11) | `schema/src/regex.ts` | Opus, high | Done |
| 3.2 | Payments and bookings: `commit()` after the response is saved, or undone when saving fails; `claim()` checks `paid` (audit #3). Ask first: changes the `verifyAnswers` contract | `server/src/app.ts`, `payments`, `scheduling` | Opus, high | Done. `commit` still runs first; a new optional `release` gives back what it used when storing fails |
| 3.3 | OIDC: require `email_verified` where the email is trusted (accepting invitations). Ask first: some providers never send the claim | `server/src/oidc.ts`, `invitations` | Opus, medium | Done. Unverified emails are dropped; `requireVerifiedEmail` also drops a missing claim |
| 3.4 | Audit log chain across several server instances: tail, hash and insert in one locked transaction on each database (audit #2). Ask first: is running several instances supported? | `server/src/audit.ts`, repositories ×3 | Opus, high | Done. Checked on SQLite, PGlite, Postgres 17 and MySQL 8.4 |

## Phase 4 · Size and speed

| # | Fix | Where | Model, effort | Status |
| --- | --- | --- | --- | --- |
| 4.1 | Plan the bundle split: named Zod imports, `surveyJsonSchema` in its own entry, lazy locales, a runner-only browser entry (audit #5). Ask first: new package entry points | `schema`, `core`, `kvesto` | Opus, high (plan) | Done (plan in the 4.2 brief): a runner-only entry; `kvesto.min.js` keeps its exports |
| 4.2 | Carry out 4.1, measuring `kvesto.min.js` before and after (781 KB, 193 KB gzipped today) | same | Sonnet, medium | Done. `kvesto.runner.min.js` 304 KB / 95 KB gz; `kvesto.min.js` 785 KB / 196 KB gz |
| 4.3 | Dashboard: `$state.raw` for responses, a cached `Intl.Collator`, rows formatted only when shown (audit #6, short term) | `dashboard/src/lib` | Sonnet, medium | Done |

## Phase 5 · The rest of the audit

| # | Fix | Where | Model, effort | Status |
| --- | --- | --- | --- | --- |
| 5.1 | Check the findings not listed above, one package area at a time, and add the real ones to this plan | server; core and schema; editor and dashboard; extensions | Opus, medium | Done: 34 real findings added as 5.3–5.36 |
| 5.2 | Review each phase's diff before it is committed | the phase's files | Opus, high | Done. The review found a live-edit ordering bug, a payment check per response instead of per question and five smaller issues; all fixed with tests |
| 5.3 | OIDC: refuse a token whose `sub` is not a non-empty string. Today `String(claims.sub)` turns a missing `sub` into the shared subject `"undefined"` (audit #9) | `server/src/oidc.ts` | Sonnet, low | Done |
| 5.4 | Postgres: hold `pg_advisory_lock` on its own pool client around `migrate`, as MySQL does with `get_lock`, and add `pool.on("error")` to pools we create (audit #13) | `server/src/pg/db.ts` | Sonnet, medium | Done |
| 5.5 | Payments and bookings with `allowEdit`: editing a completed response fails with "already used". Pass the stored answers to `verify`/`commit`/`release` as an optional third argument, skip ids that haven't changed, never release them | `server/src/app.ts`, `payments`, `scheduling` | Opus, high | Done |
| 5.6 | `?answer=` on a `pii` question (and its `.other`) is refused with 403 without `response:read-pii`; today it is a guessing oracle (audit #8) | `server/src/app.ts` | Opus, medium | Done |
| 5.7 | Invitation single use: a draft started with `X-Kvesto-Invite` and completed by PATCH without the header leaves the invitation open. Mark the invitation on completion either way (audit #14) | `server/src/app.ts`, invitation stores | Opus, medium | Done |
| 5.8 | `timedOut` is accepted only when the signed start token shows the limit has passed, and never skips consent (audit #10) | `server/src/app.ts`, `abuse.ts` | Opus, medium | Done |
| 5.9 | `choiceSource`: fetch through a pinned-DNS GET like `postGuarded`, stop reading after 2 MB (audit #13) | `server/src/outbound.ts`, `app.ts` | Sonnet, high | Done |
| 5.10 | Public routes: `tooLarge(jsonBytes)` on `quota-check` and `choice-sources/:name`; a rate-limit budget for `/reports/shared` (audit #13) | `server/src/app.ts` | Sonnet, medium | Done |
| 5.11 | `reencrypt()` also re-keys `response_revisions.before/after`, and pages through rows (audit #12) | repositories ×3 | Sonnet, high | Done |
| 5.12 | Webhook deliveries claimed with a lease, so several instances don't send the same one (audit #12) | `server/src/webhooks.ts`, repositories ×3, migrations | Opus, high | Done |
| 5.13 | Read-modify-write races: `decideResponse` and `editAnswers` in a locked transaction; `createWorkspace`/`signIn` as one transaction, a unique-key clash answered instead of a 500 (audit #12) | `server/src/app.ts`, repositories ×3 | Opus, medium | Done |
| 5.14 | `deleteSurvey` also deletes `contact_lists`, `contacts` and `survey_invites` (audit #18) | repositories ×3 | Sonnet, medium | Done |
| 5.15 | SQLite `?answer=q:true` never matches; map JSON booleans to `true`/`false` as Postgres does (audit #18) | `server/src/repository.ts` | Sonnet, low | Done |
| 5.16 | Missing indexes: `webhook_deliveries(status, next_attempt_at)`, `surveys.workspace_id`, `api_tokens.workspace_id`, `quota_hits(survey_id)`, `response_revisions(survey_id)`, migrations ×3 (audit #18) | `db/schema.ts`, `pg/`, `mysql/` | Sonnet, medium | Done |
| 5.17 | `FILE_URL` matches any host; match only this server's own paths (audit #19) | `server/src/app.ts` | Sonnet, medium | Done |
| 5.18 | `SurveySchema.safeParse` throws `RangeError` on deep nesting; check depth before the recursive schemas, keeping the types (audit #11) | `schema/src/schemas.ts` | Opus, medium | Done |
| 5.19 | The expression depth counts precedence levels, so `((((1))))` is refused; count only parentheses, calls and unary operators (audit #18) | `schema/src/expression.ts` | Sonnet, medium | Done |
| 5.20 | `migrateSurvey` accepts `NaN`, 0 and negative `schemaVersion`; require a positive integer (audit #18) | `schema/src/migrate.ts` | Sonnet, low | Done |
| 5.21 | `validateAnswer` throws `TypeError` on a question whose choices are an unresolved `{ list }`; resolve it there, keeping the public types (audit #16) | `schema`, `core/src/validate.ts` | Opus, medium | Done |
| 5.22 | `resetIf` and `defaultExpr` run only for top-level questions; apply them per item in repeating panels (audit #10) | `core/src/model.ts` | Sonnet, high | Done |
| 5.23 | `renderGrid` wipes typed rows on Add/Remove; `renderMatrix.refresh` never syncs `checked`; check `renderRating` too (audit #16) | `core/src/render.ts` | Sonnet, medium | Done |
| 5.24 | `destroy` never calls the map adapter's `destroy()`, and `<kvesto-survey>` never calls `model.dispose()` (audit #16) | `core/src/render*.ts`, `element.ts` | Sonnet, medium | Done |
| 5.25 | A time limit arms a timer in the model constructor, leaking under SSR; don't arm it without a DOM (audit #17) | `core/src/model.ts` | Sonnet, medium | Done |
| 5.26 | Editor: a selection alone re-parses, re-lints and fires `onchange`; derive from the survey only (audit #17) | `editor/src/lib/SurveyEditor.svelte` | Sonnet, medium | Done |
| 5.27 | Translated text shows as `[object Object]` in the grid column label and validator message (audit #17) | `editor/src/lib/panels` | Sonnet, low | Done |
| 5.28 | Dashboard: two `text-*` utilities on one element in Analysis; `apps/dashboard` doesn't pass `api`; the reminder `<label>` holds 3 inputs (audit #20) | `dashboard/src/lib`, `apps/dashboard` | Sonnet, low | Done |
| 5.29 | The recording status is a `role=status` rewritten every 250 ms; announce only start, stop and errors (audit #20) | `core/src/render-recording.ts` | Sonnet, low | Done |
| 5.30 | `calendly()` without `token` accepts every booking id; fail closed unless opted out, and take the message origin from the validated `frame.src` (audit #17) | `scheduling` | Opus, medium | Done |
| 5.31 | Intercept: guard `localStorage` in sandboxed frames; `page()`/`identify()` cancel a pending `delaySeconds` timer (audit #17) | `intercept/src/index.ts` | Sonnet, low | Done |
| 5.32 | create-kvesto: on Windows `shell: true` breaks the `git commit -m` quoting; use the shell only for package managers (audit #17) | `create/src/cli.ts` | Sonnet, low | Done |
| 5.33 | Import: stop `inflate` at `MAX_IMPORT_BYTES` while streaming, cap the total, bound row and column indices (audit #15) | `import/src/read.ts` | Sonnet, medium | Done |
| 5.34 | Relay targets: `AbortSignal.timeout` on each `fetch` (audit #19) | `integrations/src/targets.ts` | Sonnet, low | Done |
| 5.35 | OIDC routes are plain Hono and missing from `/openapi.json`; declare them with `createRoute` (audit #19) | `server/src/oidc.ts`, `routes.ts` | Sonnet, medium | Done |
| 5.36 | Docs: README still says "early skeleton"; the CHANGELOG header lists 9 of the packages (audit #20) | `README.md`, `CHANGELOG.md` | Sonnet, low | Done |
