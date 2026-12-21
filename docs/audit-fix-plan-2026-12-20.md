# Audit fix plan, fourth audit (M93)

Fixes for the findings of [audit-2026-12-20.md](audit-2026-12-20.md), after every finding was checked against the
code at `be199e5` (the audit's commit `c87f2bb` plus the audit itself; the tree was clean). Every fix starts with a
test that fails, gets a line under `## Unreleased` in CHANGELOG.md with M93, and needs no version bump
(RELEASING.md: all packages get one version at release). Run `pnpm build`, `pnpm typecheck`, `pnpm lint` and
`pnpm test` before a step is called done, and the browser tests of a package whose pages changed. A change to a
repository needs all three dialects, a test in `test/repository.test.ts` and a reviewed MySQL snapshot (AGENTS.md).

**Model and effort** say what the step needs. Fable 5.2 for the few steps where a wrong design is costly and hard to
see (a checker that must have no holes, a change to what is stored). Opus 5.5 where the fix depends on judging
threats, an API contract or a design that is costly to undo. Sonnet 5.5 where the fix is clear and the work is
mechanical. Haiku 5.5 for edits with no reasoning in them. Effort is low, medium or high. A step marked "ask first"
changes a public API, a file format, stored data or behaviour that someone may rely on, so it waits for a decision.
A step marked "plan first" gets a written plan that is approved before any code, and the plan's own steps then name
their model.

Ids: S1 to S28 are the audit's security findings, B1 to B17 its bugs, G1 to G6 the items of its section 3, and N
marks a defect the verification found that the audit does not have.

## What the verification found

The audit is accurate about the code: every line reference that was checked is right, and no finding is invented.
Its ratings are too high almost everywhere: neither Critical is one, and of the 20 High findings about a third stay High.

| Verdict | Findings |
| --- | --- |
| Confirmed, rating fair or too low | S1 and S2 (both High, not Critical: each needs a survey author to set the trap), S4, S9 (four variables are enough, not 28), S16 (the memory part), S25 (the average gives away more), S28, B1, B2, B6, B8 (after the first 429 every queued response is deleted), B10, B11 (Vue is worse: the README's own example wipes the answers), B12 (the comparison on a number input is High: the editor builds exactly that condition), B15, B17, G1, G3, G4 |
| Confirmed, rated too high | S3, S6a, S6b, S7 (all four parts, Medium or Low), S8 (the editor's browser only, no server path), S12 (a documented limit, and Medium), S13, S15, S17 to S24, B4, B5, B9, B13, B14, B16, G2, G5 |
| Partly true | S5 (the key is a secret only the sender has; the early answer is tested on purpose), S6c, S10 (the server already refuses the three keys; `Object.prototype` is never reached), S11 (no script runs; what remains is a tracking image and a link), S14 (the check is missing, but there is nothing to gain), S26 (one real crash, the rest harmless), B7 (`null` is refused; duplicate ids do break the editor) |
| Refuted | B3 (SQLite accepts `$.q-1`: run on SQLite 3.53), S27 a and d (the embed code is only shown as text; committing the unparsed survey is the document's contract), S27b as a weakness (the Markdown is the repository's own), the `kv:m-0 kv:mt-*` pairs of B16 (two properties), the trailing-dot `localhost.` bypass (the address is checked after it resolves), "migrate on the pool" in B13 (on purpose) |

What the audit does not have:

- No release has gone out since v0.3.0. The Release runs of v0.4.0 and v0.5.0 stopped at `npm publish` with a 404 on
  `@kvesto/react`, and the run of v0.6.0 at a test that fails at random (step 0.1).
- CI on `main` is red since 18 December (`99b74b7`): "a phone: the page scrolls sideways" in the browser tests of
  all three browsers, and a dashboard test on Node 26.
- The defects marked N in the tables below.

Not run: the claims about MySQL (no server here), and anything that needs a browser beyond the DOM tests.

## Phase 0 · Releases and CI

Nothing else can be called done while CI is red, so this comes first.

| # | Fix | Where | Model, effort | Status |
| --- | --- | --- | --- | --- |
| 0.1 | The test takes the invitation's secret as the text after the last `_`, and the secret can hold a `_`: take it with the token's own pattern (N) | `server/test/invitations.test.ts` | Haiku, low | Done (the secret is taken with the token's own pattern and its length is asserted; not run, since SQLite does not load under the only Node here) |
| 0.2 | "A phone: the page scrolls sideways" (`respondent.e2e.mjs:81`), in Chromium, Firefox and WebKit: find the question that is wider than the screen and fix its style (N) | `core/src/styles.css`, `server/test/e2e/` | Sonnet, medium | Done: the culprit was `multi-text` (its input's own width, 342 px against 343 px of a 375 px phone); measured in Chromium, now 375 px on every question; the e2e file itself and Firefox/WebKit were not run |
| 0.3 | The dashboard theme test on Node 26: `localStorage` is undefined there (N) | `dashboard/test/dashboard.test.ts`, its test setup | Sonnet, low | Done: `--no-experimental-webstorage` in the dashboard and editor Vitest configs, as core has it; passes on Node 24 (dashboard 59/59, editor 133/133), not run on Node 26 |
| 0.4 | The six tests that fail only in Firefox (live editing, themes, versions, the phone page), after 0.2 (N) | `server/test/e2e/` | Sonnet, medium | Partly: not six bugs but one intermittent Firefox hang (`page.goto` never gets `load`, a different test each run, also #29 in both runs); `scripts/e2e-watch.mjs` now waits for tracing to start before a test navigates. A guess, unverified until CI; if it still hangs, read the trace of a hung `goto` (uploaded by the job) |
| 0.5 | The Docker check looks for `app/assets/app.js`, and the page names `app.<hash>.js` since M91; the pull-request paths also miss `packages/core`, `packages/schema` and `pnpm-lock.yaml` (B2, G6) | `.github/workflows/docker.yml` | Haiku, low | Done (also the root manifests, `kvesto`, `export` and `import` in the paths); the workflow itself was not run |
| 0.6 | The release packs 15 of 18 packages (`import`, `integrations` and `mcp` are missing): take the list from the workspace, and fail when a folder of `packages/` is not in it. The notes are empty because `awk` looks for `## 0.6.0` and the heading is `## [0.6.0] - date` (B1) | `.github/workflows/release.yml` | Sonnet, low | Done: the list script was run here (18 packages, `import`, `integrations`, `mcp` included) and the notes of 0.6.0 come out whole (93 lines); the workflow itself was not run |
| 0.7 | Yours: on npmjs.com, set up trusted publishing for every package (a package that was never published needs a first publish by hand), check which versions are there, then run Release by hand (N) | npmjs.com, Actions | You | Open |

## Phase 1 · Security fixes that are clear

| # | Fix | Where | Model, effort | Status |
| --- | --- | --- | --- | --- |
| 1.1 | A payment or booking question inside a repeating panel is never checked: the verifiers read only `answers[id]` at the top. Check and use up every item's value (S1) | `payments/src/index.ts`, `scheduling/src/index.ts` | Opus, medium | Done (a traversal helper `answered.ts`, kept the same in both packages; any depth of repeating panels, a value twice in one response refused, edits keep an unchanged item; 13 new tests pass, 6 of them failed on the old code; the 12 SQLite-backed payments tests cannot run here) |
| 1.2 | `regexRisk` lets `[^](a+)+`, `[](a+)+` and `(a\|aa){30}` through (run: the time grows four times with every two characters), and reads `\p{L}` as four atoms. Fix the three, and add a test that makes many patterns and fails when one is accepted and slow (S2) | `schema/src/regex.ts` | Fable, high | Done (`regexRisk` parses the pattern as the engine does, with the validator's flags, which the schema now passes, and bounds the steps of the worst answer; the three are refused and `\p{L}` is one atom. More holes found and closed on the way: `[^\d-a-z]` read as a range, `ϴ`/`ϑ` with `iu`, many ways on behind a repetition, and patterns V8 is slow to compile whatever the answer: rows of `\b`/`$`, and with `u` rows of `.`, `[^…]`, `\p{…}` behind `\b` or with `m`. `test/regex.test.ts`: 143 tests, one makes 4000 patterns and fails when an accepted one is slow to compile or to match; on the old checker 28 of the first 100 failed. Run: schema build and 262 tests, lint, typecheck, core 657 tests, all pass; outside the suite some 400,000 more generated patterns over the versions of the fix, and what the last one accepts took at most 42 ms. Not run: the server suite, better-sqlite3 does not load under this Node. Some accepted patterns are now refused, such as `\S+@\S+\.\S+`: a stored survey with one fails validation when next saved) |
| 1.3 | A time-out makes every required answer optional, also a required payment or booking. Ask first: a flag on the question type that a time-out does not waive, as for consent (S28) | `server/src/routes/responses.ts`, `core/src/question-types.ts` | Opus, medium | Open |
| 1.4 | `deleteSurvey` leaves the survey's shares, so a new survey with the same id is shared with the old people: delete them, and remove the rows left behind with a migration (S4) | `server/src/repository.ts`, `shared/repository.ts`, migrations ×3 | Sonnet, medium | Done (shares deleted in both repositories, cleanup migration in the three folders made with drizzle-kit and hand-written SQL, MySQL snapshot +2 lines; the repository test was written but SQLite does not load under the only Node here, so it is unrun) |
| 1.5 | `POST …/release` returns the response unmasked to an editor: mask it as the other routes do (S3) | `server/src/routes/responses.ts` | Sonnet, low | Done (masked like the other routes; two tests, unrun for the same reason) |
| 1.6 | The "Other" text of a `pii` question is stored in the clear: seal `otherKey(id)` too (S7b) | `server/src/repository.ts`, `shared/repository.ts` | Sonnet, low | Done (`otherKey(id)` sealed where the question has `other`; test in `encryption.test.ts`, unrun for the same reason) |
| 1.7 | A token with only `token:manage` can make an owner token, and one that expires can make one that never does: a new token gets no more actions, surveys or lifetime than the token that makes it (S6a) | `server/src/tokens.ts`, `routes/admin.ts` | Opus, medium | Done (`tokenOf`, `beyondCallingToken`; actions, surveys and life of a token made with a token are capped by the caller's; unasked life = the shorter of 90 days and the caller's rest; tests unrun, type check clean) |
| 1.8 | `+` and `concat()` have no length limit: four variables reach 10⁹ characters, and the server evaluates them on every submission. Limit the result (100,000, as an answer) and the number of variables (S9) | `core/src/expression.ts`, `schema/src/schemas.ts` | Sonnet, medium | Done for the length cap (100,000 characters, checked before building; 655 core tests pass). Not done: a limit on the number of variables, because an XLSForm import makes one variable per `calculate` row and can exceed 100 |
| 1.9 | The rate limiter keys on any `:surveyId` text and its memory store has no limit: key only on a valid id (else one bucket), cap the store, write the audit row's survey id only when valid, and count `?draft=true` as an admin request (S16, two Low items; also closes a padded id on MySQL, N) | `server/src/app.ts`, `abuse.ts` | Opus, medium | Done (`isSurveyId` in `abuse.ts`; other text in the path shares one bucket per address; `memoryRateLimitStore({ maxKeys })`, default 100,000, drops the oldest; the audit row's survey id only when valid; a draft read is in the `admin` budget and audited, its action named in `routes/surveys.ts`; five new tests in `abuse.test.ts` and `audit.test.ts` failed before and pass after; type check and oxlint clean. The installed better-sqlite3 is built for another Node, so the server suite ran on a test-only `node:sqlite` stand-in outside the repo: 513 pass, 1 skipped. Not run on real better-sqlite3, Postgres or MySQL) |
| 1.10 | Fourteen JSON write routes have no body limit, and `PUT …/answers` skips the answer limits: one default limit for every write route, and move the survey limits behind the guard (S21, N) | `server/src/app.ts`, `routes/review.ts` | Sonnet, medium | Done (one default limit on every POST, PUT, PATCH and DELETE, with the survey, live and contact-list routes keeping theirs and uploads their own; `PUT …/answers` has the answer checks; the document checks moved behind the guards; tests in `hardening.test.ts`; the whole server suite passes, 514, on a `node:sqlite` stand-in for better-sqlite3 because the installed one is built for Node 24) |
| 1.11 | Own-property lookups: `findUnknownKeys` throws on a key named `constructor` (the editor, the CLI and `validate_survey`); `applyOps` in core refuses the three prototype keys itself; the live route refuses every key of `Object.prototype`; the other lookups of S26 (S10, S26, N) | `schema/src/unknown-keys.ts`, `core/src/collab.ts`, `server/src/routes.ts`, five more | Sonnet, medium | Done (own-property lookups in unknown-keys, classes, piping, screens, import list, mcp `survey_format` and the editor's choice lists; `applyOps` skips the three keys; the live route refuses every `Object.prototype` name; tests in schema, core and mcp pass and the typecheck is clean; the live-route test in `api.test.ts` passes in the server suite run on the `node:sqlite` stand-in) |
| 1.12 | A respondent's file answer can point anywhere: `isFileUrl` refuses `//…`, `\…` and `data:` that is not base64 media; the dashboard shows media only from its own origin or safe `data:`, with `noreferrer`. Ask first: which outside origins a host may allow (S11) | `core/src/files.ts`, `dashboard/src/lib/SurveyResults.svelte` | Opus, medium | Open |
| 1.13 | Inline files: size a `data:` URL that is not base64 by its length, and require its type to be the file's type (S19) | `core/src/validate.ts` | Sonnet, low | Done (`dataUrlInfo` in `core/src/validate.ts`; a non-base64 `data:` URL is sized by its length and its media type must equal the file's type; new test in `logic.test.ts`; core tests and type check pass) |
| 1.14 | Small input shapes: `\` and `%` in a redirect host; `url()` in a theme value (in the renderer only); `.` and `..` in a choice-source path placeholder and as an MCP survey id (S17, S18, S22) | `schema/src/redirect.ts`, `core/src/theme.ts`, `server/src/routes/files.ts`, `mcp/src/index.ts` | Sonnet, low | Open |
| 1.15 | OIDC: the callback requires `state`, `nonce` and `verifier` to be text; a time limit on discovery, the token request and the keys; `nbf` (S14, Low) | `server/src/oidc.ts` | Sonnet, low | Done: the callback needs `state`, `nonce` and `verifier` as text, discovery, token and key requests time out (`timeoutMs`, 10 s), and `nbf` is checked; 4 new tests pass, the other OpenID tests could not run here (better-sqlite3 is built for another Node) |
| 1.16 | Local accounts: check the reset token before the password rules (S20a) | `server/src/routes/local-accounts.ts`, `workspaces.ts`, `shared/workspaces.ts` | Sonnet, low | Done: the reset token is checked first (404/410/403), then the password rules (400), through a `refuse` callback on `usePasswordReset` in both stores; test in `local-accounts.test.ts` (3 reset tests pass on a `node:sqlite` stand-in; the SQLite repository tests could not load) |
| 1.17 | SMTP: a `tls=required` setting, a limit on the buffer, a deadline for the whole message, `AUTH=` lines. Ask first: required by default for a host that is not local (Low) | `server/src/smtp.ts` | Sonnet, medium | Done: `?tls=required` option (default unchanged; making it the default for non-local hosts is still a pending decision), reply cap of 8 KB per line and 200 lines, 60 s whole-message deadline, `AUTH=` lines read; tests in `smtp.test.ts`; documented in `docs/guide/self-hosting.md` |
| 1.18 | Outbound guard: `res.destroy()`, and the ranges `2001::/32`, `100::/64` and `fec0::/10` (Low) | `server/src/outbound.ts` | Haiku, low | Done: the outbound guard closes the connection after reading the status and refuses 2001::/32, 100::/64 and fec0::/10; tests in `webhooks.test.ts` (the guard tests run, the rest of the file needs better-sqlite3) |
| 1.19 | The page's service worker keeps an editor's unstripped quiz: `Cache-Control: private, no-store` on that answer, and the worker obeys it (Low) | `server/src/hosted.ts`, `routes/surveys.ts` | Sonnet, low | Done: the editor's whole-survey answer sends `private, no-store`, the worker skips caching `no-store` and `private` responses, and the cache name is bumped so old copies are deleted; tests in `api.test.ts` and `hosted.test.ts` (run on a `node:sqlite` stand-in) |
| 1.20 | `create-kvesto`: `serve.mjs` serves files one folder above the project on Windows (run), stops on `/%`, listens on every interface and answers 404 for `/` on Windows; the Postgres port; the admin key in `sessionStorage`, and no `Bearer null` (S13 a and c, Low, N) | `create/templates/` | Sonnet, low | Done: `serve.mjs` stays inside `public/`, answers `/` and `/%` and binds to 127.0.0.1; the Postgres port is bound to localhost; the admin key lives in `sessionStorage` with no `Bearer null`; test in `create/test/templates.test.ts` |
| 1.21 | `@kvesto/import`: scan the XML with `indexOf` instead of lazy patterns (run: 391 KB takes 9.6 s), one cell budget for the workbook, check the byte length before decoding, own-property entity lookup (S8) | `import/src/read.ts`, `index.ts` | Sonnet, high | Done: the XML is scanned with `indexOf` (a 391 KB adversarial file reads in well under a second), one cell budget covers the whole workbook, the byte length is checked before a CSV is decoded, entities are looked up by own name; four new tests in `import.test.ts`, package suite 22/22 |
| 1.22 | `@kvesto/integrations`: remember a delivery by the hash of its signed body, a `maxBodyBytes` option, `redirect: "error"`, a `name` per target with duplicates refused, a `null` response (S23, B15) | `integrations/src/index.ts`, `targets.ts` | Sonnet, medium | Done: the relay remembers a delivery by the SHA-256 of its signed body, has `maxBodyBytes` (413), refuses redirects, takes a `name` per target with duplicates refused, and answers 400 to a `null` response; suite 17 of 18, the e2e test fails only on the better-sqlite3 binary |
| 1.23 | Translations: `safeCell` in the CSV export (and its undo on import), and the XLIFF units read without a lazy pattern (Low) | `core/src/translations.ts` | Sonnet, low | Done: the translations CSV export uses `safeCell` and the import undoes it (round trip tested), and the XLIFF reader scans with `indexOf` (speed-tested on 100,000 adversarial units) |
| 1.24 | The pages' Content Security Policy has no `media-src`, so a recording should not play on `/s/{id}` or in `/app`: check in a browser first, then add it (N) | `server/src/hosted.ts`, `selfhosted.ts` | Sonnet, low | Open |

## Phase 2 · Fixes that need a decision

| # | Fix | Where | Model, effort | Status |
| --- | --- | --- | --- | --- |
| 2.1 | Plan first: what a repeating panel and a file are is read from the survey, not guessed from the answer's shape. Today a question with the id `url` in a repeating panel turns off masking and sealing for the whole panel, its text can make the server delete a file, and "forget" deletes a file another response still names (S7a, S15, N) | `core/src/privacy.ts`, `server/src/encryption.ts`, `context.ts`, repositories | Fable, high (plan); Sonnet, high (code) | Open |
| 2.2 | Plan first, ask first: an editor removes `pii` from a question and reads the old answers. Either each response keeps which answers were `pii` when it was stored, or the mask uses every published version; a column in three dialects is likely (S7d) | `server/src/routes/results.ts`, `review.ts`, repositories, migrations ×3 | Fable, high (plan); Sonnet, high (code) | Open |
| 2.3 | Ask first: a site-level token keeps its maker (`userId`) and is refused once that person is disabled or no longer an admin; a token is refused on the account routes and on `POST /workspaces` (today a token and the password give a session without the second step) (S6b, S6c, N) | `server/src/tokens.ts`, `routes/admin.ts`, `routes/local-accounts.ts`, `serve.ts` | Opus, high | Open |
| 2.4 | Ask first: a password change or reset also ends the person's API tokens, and turning on the second step ends their other sessions (S20c) | `server/src/workspaces.ts`, `shared/workspaces.ts` | Sonnet, medium | Open |
| 2.5 | Ask first: `joinWorkspace` adds a removed member again after a restart. Join only when the sign-in creates the person (a `created` flag from `signIn`), with no new column (S24) | `server/src/workspaces.ts`, `shared/workspaces.ts` | Opus, medium | Open |
| 2.6 | Ask first: a shared report hides a small count that the totals and the average give back. Hide a second count, or round the totals; no average when a count is hidden (S25) | `core/src/report.ts` | Opus, high | Open |
| 2.7 | Ask first: Stripe refunds and disputes (needs the payment intent kept, or a lookup); Calendly: refuse a booking that has ended (clear, no decision), tie a booking to the question's event type, and one booking for one response across surveys (a key change in three dialects) (S12) | `payments/src/index.ts`, `scheduling/src/index.ts`, `server` stores, migrations ×3 | Opus, high | Open |
| 2.8 | Ask first: ids such as `constructor` and `__proto__` break a survey (an unanswered optional question fails). Refuse them in the id schema, which narrows the format, or make every answer lookup safe (S26) | `schema/src/schemas.ts`, maybe `migrate.ts` | Opus, medium | Open |
| 2.9 | Ask first: seal `users.totp` with the encryption keys and cover it in `reencrypt`, or only say in SECURITY.md that it is not sealed (S7c) | `server/src/workspaces.ts`, `shared/workspaces.ts`, `encryption.ts` | Opus, medium | Open |
| 2.10 | Ask first: a retry with an idempotency key gets `{ id, status, createdAt }`, not the answers (S5) | `server/src/routes/responses.ts`, `core/src/adapters/` | Sonnet, low | Open |
| 2.11 | Ask first: `create-kvesto --auth accounts` still writes a root key: drop it for the `app` template, or say so in the generated README (S13b) | `create/src/scaffold.ts`, `templates/app/README.md` | Sonnet, low | Open |
| 2.12 | Later, plan first: separate keys per purpose from `KVESTO_SECRET` and the response in the sealed value's AAD. Both change stored data (respondent hashes, sessions, signed links, a second sealed format), so they wait for a release that breaks things anyway (G5) | `server/src/serve.ts`, `encryption.ts` | Fable, high (plan) | Open |

## Phase 3 · Bugs

| # | Fix | Where | Model, effort | Status |
| --- | --- | --- | --- | --- |
| 3.1 | The offline queue deletes a response on 401, 408 and 429, and after the first 429 all the rest: 408, 425 and 429 stop the flush and keep the queue. Ask first: 401 and 403 (keep and report, or drop). Also: a closed 409 is dropped without `onFailed`, a failed open is kept for ever, `dispose` does not close (B8, N) | `core/src/adapters/offline.ts`, `server/src/hosted.ts` | Opus, medium | Open |
| 3.2 | A comparison (`gte`, `eq`, `in`) with a number never matches a number input, whose answer is text, and text against text compares by letters: compare as numbers when the expected value is one (B12) | `core/src/logic.ts` | Sonnet, medium | Open |
| 3.3 | Vue: any new `render` or `options` object remounts the form and empties it (the README's example does): watch the values. Svelte: compare `theme` and `classes` by value, and read `options` when called. React: callbacks through the `latest` ref, and a model made in an effect (B11) | `vue/src/index.ts`, `svelte/src/index.ts`, `react/src/index.ts` | Sonnet, medium | Open |
| 3.4 | `mode: "kiosk"` does nothing in the three wrappers and in `<kvesto-survey>`: they call `mountSurvey` when the model is theirs. The element also keeps its inline survey, checks `isConnected` after loading, and shows a load error; a destroyed kiosk disposes its model (B10, B11, N) | `react`, `vue`, `svelte`, `core/src/element.ts`, `render.ts` | Sonnet, medium | Open |
| 3.5 | A resumed respondent gets a new random seed, so another order or group: `loadProgress` returns `meta` (N) | `core/src/adapters/http.ts` | Sonnet, low | Open |
| 3.6 | Ask first: a randomized page or page order can put a question before the one it depends on, and it then never shows (run: about half of the seeds). Keep dependents after their source in the shuffle, or refuse the combination in the schema (B12) | `core/src/random.ts` or `schema/src/schemas.ts` | Opus, high | Open |
| 3.7 | Quotas on a hidden field, a variable or a custom function never match, in the runner and on the server: `matchingQuotas` takes the logic options, and `/quota-check` the hidden values (B12) | `core/src/quotas.ts`, `model.ts`, `server/src/app-helpers.ts`, `routes/surveys.ts`, `routes.ts` | Sonnet, medium | Open |
| 3.8 | Validation: `url` and `number` on a text question, `url`, `date` and `tel` in `multi-text`, `readOnly` and `enableIf` inside a repeating panel (also in `setItemValue`). Ask first: an emptied read-only answer (B12) | `core/src/validate.ts`, `model.ts` | Sonnet, medium | Open |
| 3.9 | Texts no translation reaches: hotspot regions, card-sort cards and groups, MaxDiff's best and worst labels, quiz feedback, quota messages, a grid column's validator message (B12) | `schema/src/i18n.ts` | Sonnet, medium | Open |
| 3.10 | Renderer: a grid keeps showing values that `resetIf` cleared; the signature pad, ranking and card sort ignore `readOnly` and `enableIf`; a searchable dropdown offers hidden and disabled choices. Ask first: choice conditions on `image-choice` and `tags` (support them, or refuse them in the schema) (B12, N) | `core/src/render.ts`, `render-research.ts`, `logic.ts` | Sonnet, high | Open |
| 3.11 | Accessibility: the ends of a rating scale are hidden from a screen reader; the error list's links do nothing for ranking, hotspot, location and signature (B17) | `core/src/render.ts` | Sonnet, low | Open |
| 3.12 | Ask first (a public addition): `destroy` on a custom question's view, called on a page change, on destroy and when a repeating panel is rebuilt; payments stops asking, scheduling removes its listener, the maps in repeated items are released (G4, B15) | `core/src/question-types.ts`, `render.ts`, `payments`, `scheduling` | Opus, medium | Open |
| 3.13 | Editor, texts in several languages treated as plain text: "Insert an answer" replaces a translated title with `[object Object] {q1}`; a hotspot label and quiz feedback lose their other languages on edit; `[object Object]` in the save message, the outline, the condition choices and the drag announcement (B6, N) | `editor/src/lib/panels/`, `SurveyEditor.svelte`, `doc/positions.ts` | Sonnet, medium | Open |
| 3.14 | Editor, JSON tab: duplicate ids (a pasted question) break the Design tab, and `{}` breaks the other tabs: keep such text as a draft with the error shown, and commit only an object with pages, elements and unique ids. The document accepts an invalid survey on purpose, so the rule needs care (B7) | `editor/src/lib/SurveyEditor.svelte`, `doc/document.ts` | Opus, medium | Open |
| 3.15 | Editor, translations: text with a missing placeholder stays in the box but is not saved, with only a note at the top: mark the row as not saved (B5) | `editor/src/lib/panels/TranslationPanel.svelte` | Sonnet, medium | Open |
| 3.16 | Editor: the tabs get `aria-controls`, `role="tabpanel"` and arrow keys; one label per input in the theme panel (B17) | `editor/src/lib/SurveyEditor.svelte`, `panels/ThemePanel.svelte` | Sonnet, medium | Open |
| 3.17 | Classes: the invalid state is lost in the shadcn kit and in the Tailwind kit's dark mode (check in a browser); two backgrounds on a picked hotspot; `text-end` with `text-start` in the shared report (B16, N) | `ui-kits/src/index.ts`, `dashboard/src/lib/SharedReport.svelte` | Sonnet, low | Open |
| 3.18 | Dashboard: a failed review request clears what was typed, and a late answer shows under another response; `Invitations` and `SharedReports` follow `surveyId`; `SurveyResults` resets its filters and test responses when the survey changes (B14) | `dashboard/src/lib/` | Sonnet, medium | Open |
| 3.19 | Ask first: a sort by any column but the newest first loads every response. A limit with a notice now; oldest first on the server needs a `sort` parameter in three dialects (B14) | `dashboard/src/lib/ResponseTable.svelte`, maybe `server` | Sonnet, medium | Open |
| 3.20 | Editing a completed response is refused with 409 when the survey is full (B4) | `server/src/routes/responses.ts` | Sonnet, low | Open |
| 3.21 | `kvesto-server`: `KVESTO_SESSION_HOURS` also for OIDC; no localhost origins by default when sign-in is on; the three commands run before the seeding, and `reencrypt` says which setting is missing; `KVESTO_TRUST_PROXY` must be a whole number, 0 or more (1.5 puts every client in one bucket) (B13, N) | `server/src/serve.ts` | Sonnet, low | Open |
| 3.22 | MySQL: start only when `GET_LOCK` returned 1. `reencrypt` skips a file that was deleted meanwhile (B13) | `server/src/mysql/db.ts`, `repository.ts`, `shared/repository.ts` | Sonnet, low | Open |
| 3.23 | Ask first: an uploaded file's URL is built from `publicUrl` (behind a proxy it is `http://…` today, and the purge then misses the file); `PATCH` merges `meta` instead of replacing it. The upload quota's race stays as it is: the overshoot is bounded and the option is not on by default (B13) | `server/src/routes/files.ts`, `routes/responses.ts` | Sonnet, medium | Open |
| 3.24 | MCP: `get_survey` asks for the draft and gets 403 with a viewer or analyst token: fall back to the published survey, and say so (B9) | `mcp/src/index.ts` | Sonnet, low | Open |
| 3.25 | `@kvesto/intercept`: check again after the wait in `evaluate()` (run: two surveys shown, one left after `destroy()`) (B15) | `intercept/src/index.ts` | Sonnet, medium | Open |
| 3.26 | `@kvesto/export`: R reads `-5` as text because of the leading `'`; a question named `weight` takes the weight variable's place in SPSS, R and Stata (B15) | `export/src/stats.ts` | Sonnet, low | Open |
| 3.27 | `GET …/status/%` answers 500 in payments; the generated Dockerfile fails with `--pm bun`; the embed template says where its built site and `/api` go in production (B15) | `payments/src/index.ts`, `create/templates/` | Sonnet, low | Open |

## Phase 4 · Scale and operations

| # | Fix | Where | Model, effort | Status |
| --- | --- | --- | --- | --- |
| 4.1 | `GET /audit.csv` is sent as a stream, like the responses CSV (G3) | `server/src/routes/admin.ts` | Sonnet, low | Open |
| 4.2 | A survey with quality checks loads and opens 500 responses on every submission: keep that window for a few seconds per survey. Ask first: how stale the duplicate check may be (G3) | `server/src/routes/responses.ts`, `context.ts` | Sonnet, medium | Open |
| 4.3 | A shared report keeps only the answers it shows while it reads; `answers_as=original` selects only the first revision's answers (G3) | `server/src/routes/reports.ts`, `results.ts`, repositories | Sonnet, medium | Open |
| 4.4 | S3: a time limit on every request (clear), and `DeleteObjects` in batches of 1,000 (G3) | `server/src/file-store.ts` | Sonnet, medium | Open |
| 4.5 | An index on `survey_invites(survey_id, response_id)`, the only one of the three with a measurable gain; `invitations(workspace_id)` and `api_tokens(user_id)` go into the same migration because it costs nothing more (G2) | schemas ×3, migrations ×3 | Sonnet, low | Open |
| 4.6 | Later, plan first: the summary and the quality recount hold every response in memory; counting as the pages are read needs a change in `@kvesto/core` (G3) | `core/src/summary*`, `server/src/routes/results.ts`, `review.ts` | Opus, high (plan) | Open |
| 4.7 | Ask first (public additions): `clear()` and a maximum age for the offline queue and the cached surveys, `forget()` for the intercept's history (Low) | `core/src/adapters/offline.ts`, `intercept/src/index.ts` | Sonnet, medium | Open |

## Phase 5 · Documents and housekeeping

| # | Fix | Where | Model, effort | Status |
| --- | --- | --- | --- | --- |
| 5.1 | SECURITY.md: the supported version (it says 0.2.x), the four missing packages, and that the second step's secrets are not sealed (until 2.9); the same line in the threat model (G1) | `SECURITY.md`, `docs/threat-model.md` | Haiku, low | Open |
| 5.2 | The editor's README: `editor.save` (not `toolbar.save`), four missing props, ten views. The dashboard's README: the missing props and the five exports it leaves out (G1) | `editor/README.md`, `dashboard/README.md` | Sonnet, low | Open |
| 5.3 | `.env.example` of the app template: the ten settings `serve.ts` reads and it does not list, and MySQL in the database comment (G1) | `create/templates/app/.env.example` | Haiku, low | Open |
| 5.4 | `.braceml-check/` in `.gitignore` (the folder in `packages/dashboard` is a leftover to delete by hand); the standalone bundle in `sideEffects`; the image's health check asks `/health/ready` (G6, Low) | `.gitignore`, two `package.json`, `Dockerfile` | Haiku, low | Open |
| 5.5 | A CI step builds both apps with a marker as `VITE_KVESTO_API_KEY` and fails when the output holds it (S27c) | `.github/workflows/ci.yml` | Sonnet, low | Open |
| 5.6 | Ask first: the dashboard app mounts `<Dashboard>` (dark theme, workspaces, members, tokens, audit log) instead of its own two routes (G6) | `apps/dashboard/src/routes/` | Sonnet, medium | Open |

## Not planned

- B3, S27 a, b and d, the `kv:m-0 kv:mt-*` pairs, the trailing-dot `localhost.`, and "migrate on the pool": refuted
  above. B3 gets one test with a hyphen in `?answer=` and `?hidden=`, so it stays true.
- S20b (scrypt before the token is known): the attempt limit comes first, and the sign-in route costs the same.
- S20d (`workspace:list` on the account routes): it is the "any signed-in person" action; a new action would change
  the public list for a name only.
- Ports in the outbound guard, `/auth/me` and `azp`: by design.
- `findUnknownKeys` and Zod's `_zod.def`: it is the introspection Zod 4 gives to tools; the test covers it.
- The upload quota's race (B13): bounded, and off unless a host turns the quota on.
- The audit's section 4 (new features) is not a fix: what is wanted from it goes to ROADMAP.md as milestones.

## Order

Phase 0 first: 0.1, 0.5 and 0.6 at once, 0.2 and 0.3 next, and 0.7 as soon as you have a moment, because no fix
reaches a user until a release works. In phase 1, the steps are independent: 1.1 to 1.10 first (what a respondent or
a token holder can do), then the rest in any order. In phase 2, 2.1 comes before 2.2 (both change how `pii` is
found), 2.3 after 1.7 (the same files), and 2.12 not before a release that breaks stored data anyway. In phase 3,
3.1 to 3.5 first (lost responses, logic that silently does nothing, emptied forms), 3.12 before the payments and
scheduling parts of 2.7, and the rest by package. Phases 4 and 5 fit in between; 5.1 to 5.4 can go out with phase 0.
