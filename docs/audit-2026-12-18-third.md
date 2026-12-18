# Kvesto audit, 2026-12-18 (third)

A third audit, after the two that are closed ([audit.md](audit.md) and [audit-2026-12-18.md](audit-2026-12-18.md)).
It looks at the code of `b37fbb4` (0.4.0 plus the 47 unreleased changelog entries of M90) and goes where the second
audit said it had not been: the Playwright suites, the stock server as a whole product (what the editor offers
against what `kvesto-server` can do), the hosted page and embed script in a real browser, the `/app` shell, the code
written for M90 (summary route, metrics, split routes), and the small packages (`import`, `integrations`,
`intercept`).

> **Status, 2026-12-18:** fixed, each with a test (see `## Unreleased` in the changelog, M91): T1 (refused at save;
> suggestions 2 and 3 are open), T2, T5, T7, T12, and harness points 2 and 5. Harness point 5 found one more thing at
> once: Zod's test for `new Function` was reported as a Content Security Policy violation by Firefox on every hosted
> page and in `/app`; fixed in `@kvesto/schema`.
>
> **Second batch, same day:** T1 suggestion 2 (`GET /capabilities`, the editor greys out what the server cannot do), T3
> (`/docs` off by default, own CSP; the pinned script version was not tried in a browser), T6, T8 (leave confirmation,
> addresses; the language choice and the delete, search and "unpublished changes" mark of the list are not done), T9
> (bundles loaded on demand; hashed file names are not done), T10 (per-address limit, `reset-password`; no second
> factor), T11, T13 (`seen`, `dialogLabels`; the Google Sheets header race is not fixed), traces of failed browser
> tests and three new browser tests (leave confirmation and addresses, the whole path of a survey, a phone).
> **T4 is partly done:** one shared computation per report and one per summary in flight, and yielding between pages;
> a single fold over the responses and a streamed CSV (its columns depend on all responses) are not. **Not done:** T1
> suggestion 3 (SMTP and a CAPTCHA provider in the stock server), T14 (a release decision), and the rest of the
> Playwright list (every question type, keyboard and axe, real file upload, sign-in and wrong password, the dashboard
> filter and CSV download, the embed slide-in).
>
> **Fourth batch, 2026-12-19:** everything the earlier batches left open is done except two things. Small defects: the
> editor's "Live" badge now follows the stream, a viewer who is refused gets 403 (not 401) from `anyAuthorize`, `/app`'s
> preview has the survey styles. Hosted page: an `h1`, resuming a half-finished survey, a full survey says so on open. `/app`:
> version status and "changes not published", search, delete, language, Account. T1.3: `KVESTO_SMTP_URL` and
> `KVESTO_TURNSTILE_*`, with the widget tried in three browsers against Cloudflare's test keys. T3: the pinned `/docs` script
> did **not** work in a browser ("Scalar is not defined": 1.25 with a 0.12 helper); it is now 1.89.0, with a browser test.
> T4: the CSV is streamed in pages and the summary is kept for 10 seconds. T9: hashed `/app` file names, kept for ever.
> T10: a second factor (TOTP and recovery codes, `reset-two-factor`). T13: deliveries to one sheet go one at a time.
> **Still open:** one fold for the summary (it needs every value as an array for custom question types and percentiles),
> a separate rate budget for the shared report, and the browser tests that need a camera, a custom type or a service
> worker cache.
>
> **Third batch, same day:** the "first ten" below are done: 3, 4 and 10 existed (`embed.e2e.mjs`, `offline.e2e.mjs`,
> `journey.e2e.mjs`); 1, 2, 5 and 6 are in `respondent.e2e.mjs`, 7 in `signin.e2e.mjs` (not in WebKit: no Secure cookie over
> http), 8 and 9 in `results.e2e.mjs`. They found and fixed three small things (see the changelog). Left: a reload in the
> middle of test 5 is not tested, because the hosted page has no way to resume saved progress; axe runs on the survey, not on
> the whole hosted page, which has no `h1` (`page-has-heading-one`).
>
> **Fourth batch, same day:** as full coverage as the browsers allow. New files `screens`, `team`, `editor`, `integrations`
> (intercept, React, Vue, Svelte) and `docs`, and more tests in `embed`, `results` and `offline`: 69 tests, all pass in Chromium
> and Firefox, 60 in WebKit (9 skipped, see the changelog). They found three more small defects, fixed: choice sources on the
> hosted page, the Versions tab missing from `/app`, and inline code overflowing on a phone in the docs. Not covered in a
> browser: payment and booking questions (custom question types a page has to register; covered by the server tests), barcode
> scanning (needs a camera), a service worker replacing an older cache, and the editor's keyboard reordering. Seen, not changed:
> the live-editing badge keeps saying "Live" while the server is down; the hotspot preview's region buttons float over the
> editor toolbar; a viewer's API token gets 401, not 403, on a write.

## Verdict

No critical defect. The code the earlier audits went through is still in good shape, and the M90 work did what its
plan said. What this audit found is mostly at the seams between parts that are each correct:

1. **The editor offers settings the stock server cannot honour.** One of them (CAPTCHA) makes a survey answer every
   submission with a 500.
2. **The embed script and the hosted page fail in ways only a real browser shows**: no device access inside the
   frame, a blank page when the survey cannot be loaded.
3. **The browser tests cover very little of what respondents and admins do.** 20 tests, of which 7 check CSS
   isolation and 3 check dragging. The survey form itself is filled in a real browser only as one text field. Both
   defects in point 2 would have been caught by a browser test of an ordinary flow.

## How it was done

| Step | What |
| --- | --- |
| Run | `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm audit --prod` under Node 24.23; the three `test:e2e` suites in Chromium |
| Probed | Three scripts against the built server: one over HTTP in process (CAPTCHA, `/docs`, mail links, OpenAPI, 20,000 and 100,000 responses), one in Chromium (embed frame, failed load, `/app`) |
| Read in full | `server/src`: `app.ts` (from `createApp`), `context.ts`, `serve.ts`, `abuse.ts`, `hosted.ts`, `selfhosted.ts`, `shutdown.ts`, `routes/results.ts`, `admin.ts`, `files.ts`, `reports.ts`, `collaboration.ts`, `local-accounts.ts`; `integrations/src`; `intercept/src`; `import/src/read.ts`; all seven `*.e2e.mjs` files (two only by their test names and steps) |
| Read in part | `routes/responses.ts` (first half), `db/schema.ts` (indexes), `db/sqlite.ts`, `ci.yml`, the compose files, `docs/guide/self-hosting.md` |
| Searched | Links built from the request, browser device APIs, unsaved-change handling, accessibility checks, viewports in the browser tests |

Findings marked **run** were reproduced; the others were confirmed by reading the code they name.

**Not covered:** the three repositories line by line, `schema`, `core/src/render.ts` and `model.ts`, the editor's and
dashboard's components one by one, `export`, `payments`, `scheduling`, `create`, `ui-kits`, `mcp`, the docs app,
Firefox and WebKit runs, MySQL, and a run with more than one instance.

## Baseline

| Check | Result |
| --- | --- |
| `pnpm build`, `pnpm typecheck`, `pnpm lint` | pass |
| `pnpm test` | 1,515 tests pass, 1 skipped |
| `pnpm audit --prod` | no known vulnerabilities |
| Browser tests (Chromium) | 20 pass: editor 7, dashboard 4, server 9; about 12 seconds in all |
| Source | about 45,800 lines in 18 packages and 3 apps; about 26,200 lines of tests, 809 of them browser tests |
| `kvesto.min.js` | 775 KB, 193 KB gzipped |
| `kvesto.runner.min.js` | 300 KB, 93 KB gzipped |
| Editor standalone | 969 KB, 253 KB gzipped |
| Dashboard standalone | 624 KB, 165 KB gzipped |
| Unreleased | 47 changelog entries on top of 0.4.0 |

## What is in good shape

- **The fixes of the second audit hold.** Assets have an `ETag` and are compressed once
  ([context.ts](../packages/server/src/context.ts#L166-L178)); shutdown writes the audit log first and ends the live
  streams ([shutdown.ts](../packages/server/src/shutdown.ts)); the live stream checks access again on every
  keep-alive and cuts off a slow reader ([collaboration.ts](../packages/server/src/routes/collaboration.ts#L98-L131)).
- **Local accounts.** One answer for a wrong account and a wrong password, a dummy hash for unknown accounts, limits
  per address and per account whether or not rate limits are on, other sessions ended by a new password.
- **Uploads and outbound requests.** Types from the bytes, a sandboxing CSP on downloads, no redirects followed, the
  lookup checked again at connect time.
- **The spreadsheet reader** (`@kvesto/import`) has one unpacking budget for the whole archive, and limits on rows,
  columns and cells, so a zip bomb or a sparse sheet is refused early.
- **The integrations relay** compares signatures in constant time, refuses old timestamps, masks `pii` a second
  time, and gives every outgoing request a timeout.
- **The intercept** never throws into the host app: blocked storage and an unreachable server are both handled.

## Findings

Severity is about a production install of the stock server (`kvesto-server`, the Docker image), as in the second
audit.

| # | Severity | Area | Finding |
| --- | --- | --- | --- |
| T1 | Medium | Stock server | The CAPTCHA setting makes every submission fail with a 500; notifications and the autoresponder send nothing, silently (**run**) |
| T2 | Medium | Embed | The embed frame has no `allow` attribute: location and recording questions do not work on another site (**run**) |
| T3 | Medium | Security | `/docs` runs an unpinned script from a CDN on the admin origin, with no CSP (**run**) |
| T4 | Medium | Scale | The summary, the CSV export and the shared report hold every response in memory and block the process (**run**) |
| T5 | Low | Hosted page | A survey that cannot be loaded leaves a blank page (**run**) |
| T6 | Low | Security | Links in emails follow the request's `Host` header when `KVESTO_PUBLIC_URL` is not set (**run**) |
| T7 | Low | Operations | Behind a proxy with the default `KVESTO_TRUST_PROXY=0`, all visitors share one rate-limit budget, and nothing says so |
| T8 | Low | `/app` | A new survey is dropped without a question when you leave it (**run**); no addresses, English only, `alert` and `prompt` |
| T9 | Low | Speed | `/app` downloads 2.4 MB of script on the first visit, the dashboard included when you only edit (**run**) |
| T10 | Low | Accounts | An account can be kept from signing in by anyone who knows its email; the last owner has no way back without an admin key |
| T11 | Low | Operations | Every metrics scrape is an audit-log row; no figures per route, no durations |
| T12 | Low | API | The OpenAPI document says version `0.0.1` (**run**) |
| T13 | Low | Packages | The relay sends a retry to every target again; the intercept's dialog is English only |
| T14 | Process | Release | 47 unreleased entries, made the same day as 0.4.0, are a release candidate's worth |

### T1 · The editor offers what the stock server cannot do

The editor's survey settings have a "challenge" box, a notification address and an autoresponder
([SurveyAvailability.svelte](../packages/editor/src/lib/panels/property/SurveyAvailability.svelte#L155)). Each needs a
hook that only a host's own `serve` script can pass to `createApp`: `verifyChallenge`, `sendMail`. The stock server
passes neither ([serve.ts](../packages/server/src/serve.ts#L206-L234)), and the hosted page does not pass the form's
`challenge` option either ([hosted.ts](../packages/server/src/hosted.ts#L153-L162)).

- **CAPTCHA.** Saving a survey with `antiSpam.challenge` answers 201. Every completed response to it then answers
  `500 Internal server error`, because the handler throws
  ([responses.ts](../packages/server/src/routes/responses.ts#L122-L127)). The author sees a working editor, the
  respondent sees a failure after filling in the whole survey.
- **Notifications and the autoresponder.** Nothing is sent and nothing says so
  ([responses.ts](../packages/server/src/routes/responses.ts#L37-L39)).
- Sending invitations at least answers 501 with a reason.

This is the same kind of gap as F1 of the second audit (`retentionDays`).

**Suggestions**

1. Refuse at save, as `missingFunctions` does for expression functions: a 400 that names the setting ("this server
   has no `verifyChallenge`"). The check belongs next to it in
   [context.ts](../packages/server/src/context.ts#L139-L148). Never a 500 at submission.
2. Let the server say what it can do (a `capabilities` object on `GET /auth/options` or a route of its own: mail,
   messages, challenge, choice sources, payments), and have the editor disable what is missing, with a line saying
   why.
3. Wire the stock server: `KVESTO_SMTP_URL` for `sendMail`, and `KVESTO_TURNSTILE_SECRET` (the verifiers are already
   in [abuse.ts](../packages/server/src/abuse.ts#L109-L113)) with the widget on the hosted page. The second half
   needs the provider's origin in the hosted page's CSP, so it is a design decision.

### T2 · The embed frame cannot use the location, the camera or the microphone

`embed.js` makes the frame with `src`, `title`, `loading` and a style, and no `allow`
([hosted.ts](../packages/server/src/hosted.ts#L224-L235)). The script exists to put a survey on *another* site, and
a cross-origin frame gets no device access without that attribute. Checked in Chromium, with the location permission
granted to the browser: inside the frame `navigator.geolocation` answers "disabled in this document by permissions
policy" and the policy refuses camera and microphone too; the same survey opened at `/s/{id}` gets a position. So the
`location` question (`navigator.geolocation`) and the `recording` question (`getUserMedia`) fail in every embedded
survey, in all three modes. The recording itself was not run; the policy's answer for camera and microphone was read.

**Suggestion:** `f.allow = "geolocation; camera; microphone"`, or only what the caller asks for through an option
(`data-allow`), since a host may not want to hand all three to the frame. Add the browser test that would have found
it (see below).

### T3 · `/docs` runs a CDN script on the admin origin

`createApp` serves the API reference at `/docs` unless `docs: false`, and the stock server leaves it on and prints
its address at start ([app.ts](../packages/server/src/app.ts#L703-L719)). The page it sends loads
`https://cdn.jsdelivr.net/npm/@scalar/api-reference/esm.js`: no version, no integrity hash. The security-header
middleware skips the CSP for that path on purpose
([app.ts](../packages/server/src/app.ts#L384-L385)).

`/docs` is on the same origin as `/app` and the API. A script there runs with the admin's session cookie, passes the
`Origin` check of every write, and can read the admin key that `/app` keeps in `sessionStorage` in a tab opened from
it. So whoever can change that npm package or what the CDN serves for it has the admin API of every Kvesto server
whose admin opens `/docs`. Everything else the server sends is strict about this (no inline script, `script-src
'self'`), which makes this page the one exception.

**Suggestions:** in order of how much they close: serve the reference's script from the server's own files (it is a
dependency already, so it can be read from `node_modules` like the editor bundle); or pin `cdn` to an exact version
and give `/docs` a CSP that allows only that URL; and in any case turn `/docs` off in the stock server unless
`KVESTO_DOCS=on`.

### T4 · Three routes hold every response in memory

`GET /surveys/{id}/summary`, `GET /surveys/{id}/responses.csv` and `GET /reports/shared` each read the survey's
responses 500 at a time into one array and work on that
([results.ts](../packages/server/src/routes/results.ts#L19-L26),
[results.ts](../packages/server/src/routes/results.ts#L51-L69),
[reports.ts](../packages/server/src/routes/reports.ts#L48-L54)). Measured on a 40-question survey (in-memory SQLite,
one machine, so read the numbers as proportions):

| Responses | Summary | CSV export |
| --- | --- | --- |
| 20,000 | 0.26 s, +38 MB heap | 1.1 s, +91 MB, 6 MB body |
| 100,000 | 1.6 s, +212 MB heap | 7.2 s, +332 MB, 30 MB body |

With SQLite the queries are synchronous, so nothing else is answered meanwhile: a respondent's submission waits for
an admin's export. The dashboard asks for the summary again on every filter change. The shared report is a public
route (its token is the only check), sends `cache-control: no-store`, and is limited only by the admin budget of 600
a minute per address ([app.ts](../packages/server/src/app.ts#L317-L318)).

The second audit's F5 moved this work from the browser to the server, which was right; this is what is left of it.

**Suggestions**

1. Fold instead of collect: give `summarizeResponses`, `completionStats` and `buildReport` a form that takes one
   page and a running state, so memory stays at one page.
2. Stream the CSV (`responsesToCsv` per page into the response body) instead of one string.
3. Keep the built summary and report for a short time, keyed by survey, filter and the newest response's time. A
   shared report opened by a hundred people is then one computation.
4. A budget of its own for `GET /reports/shared`, much lower than `admin`.

### T5 · A blank page when the survey cannot be loaded

`run.js` starts with `storage.loadSurvey(id).then(...)` and no `catch`
([hosted.ts](../packages/server/src/hosted.ts#L144-L148)). When the request fails (a 500, a proxy's error page,
a first visit with a bad connection), the page stays empty: no text, no way to try again. Checked in Chromium with
the survey request answered 500: empty body, one uncaught error. The same holds for `/app`: `fetch("auth/options")`
and the survey list have no `catch` either ([selfhosted.ts](../packages/server/src/selfhosted.ts#L374)), and a form
whose request fails shows nothing.

**Suggestion:** a short message and a "Try again" button, with the labels of the locale packs (the unsubscribe screen
already shows how). In `/app`, a message in the card.

### T6 · Links in emails follow the `Host` header

Without `publicUrl`, links are built from the request's own address in five places: the notification about a new
response ([responses.ts](../packages/server/src/routes/responses.ts#L40-L41)), the review mail, invitations to
respondents, workspace invitations and password reset links. The first one is sent because of a *respondent's*
request. Checked: a submission with `Host: evil.example` put
`http://evil.example/surveys/notify/responses/…` into the mail to the survey's owner. That is a ready-made phishing
mail from a sender the owner trusts. The other four are started by an admin, whose own `Host` is the right one.

The stock server sends no mail today (T1), so this reaches only hosts with their own `serve` script; it becomes a
stock-server finding the day `KVESTO_SMTP_URL` exists.

**Suggestion:** never build a link for a mail from the request. With `sendMail` or `sendMessage` set and no
`publicUrl`, refuse at start (reminders already insist on it, though only when one is sent:
[invitations.ts](../packages/server/src/routes/invitations.ts#L113-L114)).

### T7 · One rate-limit budget for everyone behind a proxy

`KVESTO_TRUST_PROXY` defaults to 0, which is the safe default: `X-Forwarded-For` is ignored. But then every request
behind a reverse proxy has the proxy's address. The budgets are per address
([abuse.ts](../packages/server/src/abuse.ts#L48-L56)): 20 new responses per survey in 10 minutes and 30 password
attempts in 15 minutes ([local-accounts.ts](../packages/server/src/routes/local-accounts.ts#L39-L44)) become limits
for the whole site. A survey sent to a few hundred people starts refusing submissions with 429. The
guide lists the variable in a table; the compose files do not mention it; the server says nothing.

**Suggestion:** warn once when a request carries `X-Forwarded-For` and `trustProxy` is 0, naming the variable. Add
the line to the compose files next to `KVESTO_PUBLIC_URL`.

### T8 · The `/app` shell

- **Work is lost without a question.** New survey, add a question, "Back to surveys": the survey is gone, no dialog
  (checked in Chromium). There is no `beforeunload` either, in the shell, the editor or the editor app. A stored
  survey with a session is safe because live editing saves it; a new one, and any survey opened with an admin key
  (no live editing there), is not.
- **No addresses.** A reload inside the editor or the results returns to the list; a survey's editor or results
  cannot be linked to; the browser's Back button leaves the app.
- **English only.** The shell's texts are in the script, and it mounts the editor and dashboard without `labels`, so
  the German texts of M90 cannot be reached from the stock app.
- **`alert` and `prompt`** for publishing, a new workspace and errors. "Publish" has no confirmation and the list does
  not show whether a survey has unpublished changes.
- **The list** has no delete, copy, search or paging (`GET /surveys` returns everything).

**Suggestions:** a "Leave without saving?" confirmation from the editor's own dirty state, plus `beforeunload`; hash
routes (`#/edit/{id}`, `#/results/{id}`) so reload and Back work; a `lang` choice that passes the locale's labels; a
"draft differs from published" mark in the list.

### T9 · What `/app` downloads

The first visit fetches `kvesto.js` (776 KB), `editor.js` (969 KB) and `dashboard.js` (625 KB): 2.4 MB, 613 KB
compressed. `app.js` imports both bundles at the top
([selfhosted.ts](../packages/server/src/selfhosted.ts#L83-L84)), so someone who only reads results parses the
editor too, and `@kvesto/core` is in all three. After the first visit the `ETag` makes it a round trip per file.

**Suggestion:** `import("./editor.js")` and `import("./dashboard.js")` when one is opened. A content hash in the file
name with `immutable` then removes the round trips.

### T10 · Sign-in limits and recovery

- The per-account limit is 10 attempts in 15 minutes whatever the address. Anyone who knows a colleague's email can
  keep them out by sending 10 wrong passwords every 15 minutes. It is the usual trade against guessing; counting per
  account *and* address, with a higher limit for the account alone, keeps most of the protection.
- A reset link is made by another administrator. A server with one owner and no `KVESTO_API_KEYS` has no way back.
  A `kvesto-server reset-password <email>` command, like `reencrypt`, would print the link.
- There is no second factor for local accounts. Worth a line in the roadmap; OIDC is the answer for now.

### T11 · Metrics

`GET /metrics` needs `audit:read`, and like every admin request each scrape is written to the audit log
([app.ts](../packages/server/src/app.ts#L637-L638)): at one scrape every 15 seconds that is 5,760 rows a day that
say nothing. The figures are totals by status class: no route, no duration, no process figures.

**Suggestion:** an action of its own (`metrics:read`) that a token can have and that is not audited when it
succeeds; a duration histogram by route pattern, which is what tells an operator that T4 is happening.

### T12 · The OpenAPI version

`info.version` is the literal `"0.0.1"` ([app.ts](../packages/server/src/app.ts#L713)). Clients generated from the
document, and the reference page, show it. Read it from the package's version; `scripts/set-version.mjs` can check it.

### T13 · Small packages

- **Relay.** When one target fails the relay answers 502 so that Kvesto retries, and the retry goes to every target
  ([integrations/src/index.ts](../packages/integrations/src/index.ts#L112-L115)). Slack down for an hour means the
  same row several times in the sheet. The `Kvesto-Delivery` id is there for this: an optional `seen` store
  (`has`, `add`) per target and delivery would do. The Google Sheets target also reads the header and then writes
  it, so two deliveries at once can both add the same new column.
- **Intercept.** "Close" and "Don't show again" are fixed English texts
  ([intercept/src/index.ts](../packages/intercept/src/index.ts#L248-L256)) around a form that has 12 languages.

### T14 · Release

The rule added to RELEASING.md by the second audit now applies to the tree as it is: 47 entries, among them a new
route, sealed contacts and webhook secrets (a data change on three databases), one repository implementation for
Postgres and MySQL, and the split of `createApp`. That is a release candidate's worth.

## Playwright: what is tested and what is not

### What exists

| File | Tests | What it checks |
| --- | --- | --- |
| `editor/test/e2e/styles.e2e.mjs` | 4 | The editor's CSS leaks nothing out; the standalone bundle has its styles; two host resets do not override it |
| `editor/test/e2e/drag.e2e.mjs` | 3 | Drag into a panel and undo; reorder and Escape; drag from the palette |
| `dashboard/test/e2e/styles.e2e.mjs` | 4 | The same four style checks for the dashboard |
| `server/test/e2e/app.e2e.mjs` | 3 | New survey and templates; two editors and comments; workspace, invitation, survey in it |
| `server/test/e2e/embed.e2e.mjs` | 2 | Inline embed resizes, completes and stores; popup opens and Escape closes |
| `server/test/e2e/invite.e2e.mjs` | 1 | A personal link works once; unsubscribe stops messages |
| `server/test/e2e/offline.e2e.mjs` | 3 | Opens and sends once after being offline; a language pack offline; kiosk mode |

Everything else is tested in happy-dom (editor, dashboard) or in Node with a DOM stand-in (core). Those tests are
many and good, but they cannot see layout, focus, pointer input, real file inputs, permissions, CSP, service workers,
downloads or printing.

### The harness

1. **A failure leaves one line.** The suites use `node:test` with the Playwright library: no trace, screenshot or
   video on failure, no retry, nothing uploaded by CI. The library has tracing without the test runner
   (`context.tracing.start` and `stop`), so a small shared helper can keep a trace per failed test and CI can upload
   the folder. Moving to `@playwright/test` gives that plus projects, `webServer` and screenshot comparison, but is
   a new dev dependency: a decision.
2. **Firefox and WebKit cannot fail the build.** The whole job is `continue-on-error` because two offline tests fail
   in WebKit ([ci.yml](../.github/workflows/ci.yml#L52-L56)). Any other regression in either browser is invisible.
   Skip those two tests by name in WebKit, with the reason, and make the job blocking.
3. **One desktop viewport.** No phone size, although respondents are mostly on phones. No dark scheme, no
   right-to-left page, no reduced motion.
4. **axe runs only in happy-dom**, where contrast and anything that depends on layout or focus cannot be checked.
   The dashboard has no axe test at all.
5. **No test fails on a console error or a CSP violation.** One listener in the shared helper (`pageerror`, and
   `console` messages of type `error`) turns every existing test into a check for both.
6. **Nothing opens the real `kvesto-server`.** Every suite builds its own app with `openAccess`; the Docker workflow
   checks with `curl`. Sign-in is exercised in one test.
7. **The helpers are copied** into each file (start a server, pick the browser, `call`). A shared `test/e2e/setup.mjs`
   per package is the place for points 1 and 5.

### Gaps, by what a user does

**Priority 1: the respondent's form.** Today: one text field and Submit.

| Gap | Why it needs a browser |
| --- | --- |
| A survey with every question type, filled in and submitted, at desktop and phone width | Layout, real inputs; a fixture with every type already exists for the axe test |
| `ranking`, `card-sort`: pointer and keyboard | Pointer events and focus |
| `signature`, `hotspot`, `slider`, `range` | Canvas and pointer positions |
| `file`: a real upload, a refused type, a file over the limit, a wide photo shrunk before upload | Real `<input type=file>`, canvas, multipart |
| `location` and `recording`, on the hosted page **and inside the embed**; `barcode` from a photo | Permissions; Chromium's fake media devices. This is the test for T2 |
| Several pages with skip logic, Back, a validation error (focus goes to the first error), progress | Focus and scrolling |
| Save and continue: reload in the middle; the resume link | Storage and navigation |
| Closed, not yet open, full, already answered, time limit, quiz result | The screens as a respondent sees them |
| A right-to-left language; `?layout=question`; `?theme=`; dark scheme | Layout and `dir` |
| The whole survey by keyboard only; axe on the hosted page per theme | Focus order, contrast |
| The survey cannot be loaded (a 500, offline on a first visit) | The test for T5 |
| A remote choice source in a dropdown | The hosted page's `connect-src` |

**Priority 1: embed.** The slide-in mode has no test. Nor has `window.KvestoEmbed`, the `kvesto-complete` event on
the host page, hidden fields and `lang` passed through, two surveys on one page, or a host page with its own strict
CSP.

**Priority 1: signing in to `/app`.** First-run setup with the code; sign in, a wrong password, sign out; a reset
link (`#reset=`); joining from an invitation with a new account; the admin-key path; an expired session; the
not-HTTPS warning; what a viewer may not do. The server tests cover the routes, nothing covers the screens.

**Priority 2: the dashboard.** It has no functional browser test at all, only the four style checks.

| Gap | Why it needs a browser |
| --- | --- |
| Results open with the summary; a filter by answer, date and hidden field changes them | The M90 summary route end to end |
| The response table: paging, opening a response | Server paging end to end |
| Review: approve, tag, edit an answer, see the revision | |
| CSV download | The download event and the file's content |
| A shared report: make one, open `#report=` in a clean context, small groups hidden | A second browser context with no session |
| Printing the results | `emulateMedia({ media: "print" })`; the `<html>` class |
| API tokens (the token is shown once), members, invitations, audit log and its CSV | |
| Test responses: make and delete | |

**Priority 2: the editor** beyond dragging. Add each type from the palette and see it in the preview; the condition
builder; translations; theme; versions (publish, compare, roll back); import of an `.xlsx`; library and templates;
the share panel; the issues panel's actions; undo and redo from the keyboard; the JSON tab both ways; reordering by
keyboard; live editing when the connection drops and returns, and when the server says "reload"; leaving with
unsaved work (the test for T8); the German labels.

**Priority 3**

- The React, Vue and Svelte wrappers mounted in a real page (a smoke test each).
- The intercept's dialog: shown on a page or event rule, "Don't show again", the frequency cap across a reload.
- The payment and booking question types with a fake provider.
- The docs app: navigation and its live examples.
- Screenshots of each question type per theme and UI kit, compared between runs (needs `@playwright/test` or a
  comparison of your own).
- Offline beyond the three tests: several queued responses, an upload while offline, a new service worker replacing
  the old cache.

### A first ten

If only ten tests are written, these cover the most for their size:

1. Every question type on the hosted page, desktop and phone, with the console-error check on.
2. The same survey by keyboard only, then axe.
3. `location` and `recording` inside the embed on another origin (T2).
4. The hosted page when the survey request fails (T5).
5. A three-page survey with skip logic, a validation error and a reload in the middle.
6. A real file upload, and a refused one.
7. First-run setup, sign out, sign in, wrong password.
8. Dashboard: results, one filter, open a response, download the CSV.
9. A shared report opened without a session.
10. Editor: add a question, publish, answer it on the hosted page, see it in the results (the whole product in one
    test).

## Suggested order

**Small, and worth a 0.4.1 or the next release candidate**

1. T1: refuse `antiSpam.challenge` at save when the server has no verifier.
2. T2: `allow` on the embed frame, with its browser test.
3. T5: a message and "Try again" on the hosted page and in `/app`.
4. T12: the OpenAPI version.
5. T7: the warning about `X-Forwarded-For`.
6. Harness points 2 and 5: Firefox and WebKit blocking, console errors fail a test.

**Next**

7. T3: `/docs` from the server's own files, or off by default.
8. T6: no mail link from the request.
9. T8: the leave confirmation, then hash routes.
10. T4.1 and T4.2: fold the summary, stream the CSV.
11. The first ten browser tests, with traces kept on failure.

**Later**

12. T1.2 and T1.3: capabilities, and mail in the stock server.
13. T4.3: kept summaries and reports.
14. T9, T10, T11, T13.
15. The rest of the Playwright gaps, by priority.
