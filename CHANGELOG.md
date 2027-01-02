# Changelog

All notable changes to Kvesto. Dates are release dates.

All packages (`kvesto`, `create-kvesto`, and `@kvesto/` `core`, `dashboard`, `editor`, `export`, `import`, `integrations`,
`intercept`, `mcp`, `payments`, `react`, `scheduling`, `schema`, `server`, `svelte`, `ui-kits`, `vue`) share one version.
Milestone numbers (M1, M2, …) refer to [ROADMAP.md](ROADMAP.md).

## Unreleased

### Fixed

- The results say "1 response", not "1 responses"; the same for the texts about one answer, one table cell and one imported
  question. Labels of your own keep working without the new `_one` texts.
- The review status of a response, and the filter on it, show a name in the language of the dashboard ("In review") instead of
  the id `in-review` (new texts `review.status.*`).

### Docs

- Each page of the documentation website links to its Markdown copy and to `llms.txt`, and `llms.txt` links
  `llms-full.txt` with its size.
- The documentation on the website has the layout that the documentation of every project has: the navigation with a search (and advanced search) on the left, the theme button at the top right.
- Each page of the documentation website has Open Graph and Twitter tags and Schema.org data, so a shared link shows a
  title, a description and a picture, and the first page's title says what Kvesto is.
- The code blocks of the documentation site are highlighted

## [0.7.0-rc.1] - 2026-12-23

### Added

- `@kvesto/mcp` has a `survey_examples` tool (M92): a valid survey to start from for a use case (`feedback`, `nps`, `quiz` or
  `registration`; without `useCase`, the list). The surveys are the starter templates of `@kvesto/core` and a quiz, and a
  test checks each against the schema. The server's instructions now say to call `survey_examples` for a starting point,
  `survey_format` with a `type` for one part of the schema, and `validate_survey` before saving.
- `create-kvesto` writes a short `AGENTS.md` into every project (M92): how to check a survey (`npx kvesto validate`, `lint`), a
  link to the format reference, and the five mistakes models make, the same ones as the reference lists.
- The docs site serves itself to models (M92): `/llms.txt` (an index in the llmstxt.org shape, the format reference first),
  `/llms-full.txt` (every page in one file) and every page as raw Markdown at its URL plus `.md` (`/format.md`,
  `/survey-json.md`; the home page is `/index.md`). They are prerendered with the site.
- A one-page format reference for people and models, `docs/guide/format.md` (M92), on the docs site as "Format reference": every
  question type with its required fields, a table of its fields from the schema's descriptions and a minimal example,
  panels, content and images, the condition shapes, the survey and page fields, and the five mistakes models make
  (SurveyJS names, `isRequired`, text where `{ "label" }` goes, a condition as a string, an id with spaces), each with its
  wrong and right form. It is generated from the schema (`packages/schema/scripts/write-format-doc.mjs`, run by the
  schema build) and a small examples file; a test validates every example and every wrong form and fails when the
  committed page differs from what the generator writes.
- `survey_format` of `@kvesto/mcp` takes an optional `type` (M92): one question type, `panel`, `content`, `image`,
  `condition` or `settings`. It returns only that part as a self-contained JSON Schema, with the definitions it refers to
  (6 KB for a rating, 1 KB for a condition, instead of the whole 46 KB), so a model can ask for the one thing it is
  writing. An unknown type is an error that lists the valid ones. Without `type` the tool works as before, now minified.
- A warning for a property the format drops (M92). Zod ignores a key it doesn't know, so `"isRequired": true` was accepted
  and did nothing. `findUnknownKeys(raw)` in `@kvesto/schema` (and `@kvesto/core`) walks the document alongside the schema and
  lists each such key with its path and a did-you-mean (`isRequired` → `required`, `choices[].text` → `label`,
  `questions` → `elements`). `kvesto validate` prints them as warnings (the exit code stays 0), `validate_survey` of
  `@kvesto/mcp` returns them as `warnings`, and the editor's Issues tab lists them, also while the survey is invalid.
  Parsing, the server and the JSON Schema are unchanged. A misspelled key directly inside `settings` or on a custom
  question type is not reported: those accept any key by design.
- Offline queue: `clear()` and a `maxAgeMs` option (queued responses and cached surveys older than that are dropped; the default is no maximum); `@kvesto/intercept`: `forget()` erases the stored history of the user (M93).
- Custom question types: the view `render` returns may have a `destroy()`, called when the page changes away from the question, when the rendered survey is destroyed and when the items of a repeating panel are drawn again; `@kvesto/payments` stops asking for the payment status in it, `@kvesto/scheduling` removes its `message` listener, and the maps of a repeating panel's items are released when the items are rebuilt (M93).
- `piiKeys` on every returned response and webhook payload (left out when empty); `piiPaths` and `mapAnswerPaths` in `@kvesto/core`; `ResponseFilter.piiHidden` in the server (M93).
- `@kvesto/core`: accumulators that take responses one at a time and keep only counts and a few samples: `summaryAccumulator`, `completionAccumulator`, `quizAccumulator`, `resultsAccumulator` (what `GET /summary` returns), `crossTabAccumulator`, `timingAccumulator`, `funnelAccumulator`, `trendAccumulator` and `reportAccumulator`, plus `ratingMetricOfCounts` and `responseMatches`/`responseMatcher`; `summarizeResponses`, `completionStats`, `quizScores`, `crossTab`, `timingSummary`, `funnel`, `metricTrend` and `buildReport` are now thin wrappers with the same output (M93).
- `qualityRecount(survey, { order })` in `@kvesto/core`: the quality check in two passes, which keeps only the responses of one duplicate window instead of comparing every response with every other one; `qualityReport` and `medianSeconds` use it with the same output, and `QualityContext` gets an optional `duplicate` (M93).
- `KVESTO_SEALED_FORMAT` (1 or 2, default 2) and `KVESTO_SEALED_V1` (on or off, default on), and the `format` and `readV1` options of `encryption` (M93).

### Fixed

- Security: a shared report can no longer filter on personal answers or anything worked out from them (M94). An `editor`,
  who may not read such answers, could rebuild one from the report's counts. Creating such a report answers 400, and a
  stored one is refused with 403.
- A suppressed shared report no longer says how many responses matched (M94).
- Security: editors can no longer learn personal answers through attention checks, workflow conditions, edit rules, quiz
  scores or the reply address of a decision (M94).
- Changing the answers of an approved response reopens the approval when a step that now applies has not approved it,
  whether staff or the respondent made the change (M94). A decision's reply can only be mailed to an address of that
  response.
- A quality recompute and a quiz correction no longer overwrite response meta written meanwhile (M94).
- Removing a member from a workspace also deletes their shares of its surveys, and a site administrator's API token
  reaches a workspace only as their own session does (M94).
- Sending a list or its reminders twice at once mails each person once and no longer answers 500 (M94).
- A purge, sweep or poll interval over 24.8 days no longer runs every millisecond; it is capped there (M94).
- A failing `onComplete` no longer reopens a survey whose response is saved, so it can't be submitted twice (M94).
- Pressing Record twice, leaving during the permission prompt or a recorder that fails to start no longer leaves the
  microphone or camera on (M94).
- Submitting with an old resume token no longer deletes a newer local draft (M94).
- Conditions compare two numeric texts as numbers (`10` is greater than `9`), and `eq` no longer treats a repeated pick
  as a different value (M94).
- A pattern validator with the `m` flag must match the whole answer, not just one line (M94).
- JSON Schema import handles patterns ending in an escaped `$` and keeps a single `^` or `$` anchor (M94).
- SPSS and Stata export no longer crash on very large result sets, and SPSS, Stata and R export keep picks whose value
  contains a comma (M94).
- XLSForm import keeps references to questions named `div` or `mod` (M94).
- Slack and automation targets send answers to questions with id `status`, `submitted` or `id` (M94).
- An edited response can switch back to a payment or booking it held before; it still can't be used by another response
  (M94).
- The MCP server refuses tool arguments that don't fit the tool's input schema (M94).
- The audit log no longer shows an earlier, unfiltered result under a newer filter (M94).
- `regexRisk` refuses the slow patterns it let through (M93): `[^](a+)+` and `[](a+)+` (it read `[]` and `[^]` as the start
  of a longer class and skipped what followed), `(a|aa){30}` (a fixed count of a group with alternatives), and patterns
  with `\p{L}` or `\u{…}`, which it read as four atoms. It now parses the pattern as the engine does, with the validator's
  `flags` (thirty `(?:a|A)` in a row are slow only with `i`, `[^]*a[^]*` only with `m`), and bounds the steps the worst
  answer can take, so `a?a?a?…`, `(a|aa)(a|aa)…` and `.*a.*b.*c` are refused too. Some patterns that were accepted are
  slow and are now refused when the survey is checked, such as `\S+@\S+\.\S+` (0.6 s on one hostile answer; write
  `[^@\s]+@[^@\s]+\.[^@\s]+`); some that were refused are accepted, such as `\s*\d+\s*`. It also refuses what the
  engine is slow to compile, whatever the answer: more than ten anchors and word boundaries on one way through the
  pattern (twenty `(?:\b)` in a row take 3 s, and with `m` end the process), and with `u` more than a few `.`, `[^…]`
  and `\p{…}` in a pattern that has `\b` or the `m` flag (`\b` and eight `[^\p{L}\p{N}]` take 1.5 s). A test makes a
  few thousand patterns and fails when one is accepted and slow to compile or slow on a hostile answer.
- Every JSON write route of the server now has a body size limit (M93): `jsonBytes` for all of them (fourteen had none, such
  as `PUT …/shares/:userId`, `POST …/webhooks`, `POST /library` and `POST …/reports`), `surveyBytes` for the survey and its
  live changes, and the upload's own for files. `PUT …/responses/:responseId/answers` now gets the same answer limits
  (length, size, the sealed prefix) as a new response. The survey and answer limits read the body only after the
  permission check, so a refused request is not parsed.
- A key named like something every object has (`constructor`, `toString`, `hasOwnProperty`) no longer breaks lookups (M93):
  `findUnknownKeys` (so `kvesto validate`, `validate_survey` and the editor) threw `TypeError` on such a property;
  `survey_format` took `constructor` for a question type; a class, a piped answer path, a redirect field, an XLSForm
  type and a choice-list name were read through the prototype. `applyOps` in `@kvesto/core` now skips `__proto__`,
  `constructor` and `prototype` itself, and the live-editing route refuses every name `Object.prototype` has as an
  operation key.
- The "reached" count per question (`completion.reached` of the results, `summarize_responses`, the dashboard) no longer
  counts a response that never saw the question: an `email` shown only when `rating < 3` was reached by 3 of 3 responses
  when only 1 of 3 could see it. It is by design a drop-off count (answered it or anything after it), now limited to the
  responses the question was shown to (M92).
- Tokens made with `POST /tokens` now work on a `kvesto-server` started with only `KVESTO_API_KEYS` (M92). Before, every
  route refused them with `401 Invalid API key`, because tokens were accepted only with sign-in on. They are limited by
  their actions and `surveyIds` as with sign-in; the admin keys work as before (the audit log names them `admin-key`).
- A choice written as a plain string (`choices: ["Espresso", "Latte"]`) is reported as `pages.0.elements.1.choices.0: a choice
  is an object: { "value": "espresso", "label": "Espresso" }, not the text "Espresso"` instead of `Invalid input` at
  `choices` (M92). The same for a matrix row, column or card, and a choice without a `value` now says what it needs.
- The inputs of a `multi-text` question no longer make the survey page scroll sideways on a narrow phone (M93, audit
  fourth). The second column of an item was a plain `1fr`, whose minimum is the input's own width (about 200 px), so the
  question was 342 px wide at least and a 375 px screen, with its padding, had 343 px.
- Deleting a survey now deletes its shares (M93, audit fourth S4). They stayed behind, so a survey created later under the same
  id was shared with the people of the old one, with their old role (up to owner). A migration in all three databases
  removes the shares left by earlier deletes.
- The "Other" text of a `pii` choice question is sealed with `KVESTO_ENCRYPTION_KEYS` like the other `pii` answers, and
  `reencrypt` seals the old ones (M93, audit fourth S7b). It was stored in the clear.
- `POST /surveys/{id}/responses/{responseId}/release` masks the `pii` answers in what it returns, unless the caller has
  `response:read-pii` (M93, audit fourth S3). An `editor` got them in the clear.
- A token made with a token has no more actions, no more surveys and no longer life than the token that makes it (M93,
  audit fourth S6a): a token with only `token:manage` could make an `owner` token that never expires. It is refused with
  `403`; without `expiresInDays`, the new token gets the shorter of 90 days and the rest of the caller's life.
- An expression can't build a string of more than 100,000 characters (M93, audit fourth S9): `+` and `concat()` refuse
  it (the variable is `null`, as for any failed expression), checking the length before building the string. A chain of
  24 variables that each doubled the one before made 16 MB, more with `concat`, on the server for every submission.
- A payment (`@kvesto/payments`) or a booking (`@kvesto/scheduling`) inside a repeating panel is checked, used up and given
  back like one at the top (M93, audit fourth S1). The verifiers looked only at `answers[id]`, so a made-up id in an item
  passed without a check and without being used up. The same payment or booking twice in one response is refused as used.
  A refusal inside an item names it by the validator's key (`guests.0.ticket`).
- The rate limits keep a survey's own budget only for a valid survey id (M93, audit fourth S16): any other text in the
  path, such as a made-up or padded id (which MySQL matches with the real one), shares one budget per address, so new
  texts no longer get fresh budgets. `memoryRateLimitStore` keeps at most `maxKeys` windows (default 100,000), dropping
  the oldest. An audit row names the survey only for a valid id, and `GET /surveys/{id}?draft=true` is written to the
  audit log and counted in the `admin` budget, like the other requests for editors.
- Inline files: a `data:` URL that is not base64 is sized by its length, and its type must be the file's type (M93).
- OIDC sign-in: the callback requires the flow cookie's `state`, `nonce` and `verifier` to be text; discovery, the token request and the key request time out (`timeoutMs`, default 10 s); an ID token with `nbf` in the future is refused (M93).
- Outbound guard: the webhook POST drops the connection once it has the status (`res.destroy()`), and refuses the IPv6 ranges `2001::/32`, `100::/64` and `fec0::/10` (M93).
- create-kvesto: the library template's `serve.mjs` no longer serves files above `public/` on Windows, survives a malformed URL such as `/%`, answers `/` on Windows and listens on 127.0.0.1 only; the Postgres compose file publishes its port on 127.0.0.1 only; the embed admin page keeps the admin key in `sessionStorage` and no longer sends "Bearer null" (M93).
- `@kvesto/integrations`: the relay remembers a delivery by the hash of its signed body instead of the unsigned `Kvesto-Delivery` header; a `null` `response` gets 400 instead of a crash; outgoing requests use `redirect: "error"`. New options: `maxBodyBytes` (default 1 MiB, 413 above it) and a `name` per target; two targets with the same name are refused (M93).
- Translations: the CSV export neutralises cells that start with `=`, `+`, `-`, `@` (the same `safeCell` as the responses export) and the import undoes it, so a round trip returns the original text; XLIFF import reads units by scanning instead of a lazy pattern, so a large malformed file is no longer slow (M93).
- SMTP client (`KVESTO_SMTP_URL`): the new `?tls=required` refuses to send unless the connection is encrypted; a server's reply is capped (8 KB a line, 200 lines); a whole message has a 60 s deadline, not only an idle time-out; `AUTH=PLAIN LOGIN` lines in the EHLO reply are read as well as `AUTH PLAIN LOGIN` (M93).
- `@kvesto/import`: reading an .xlsx file is no longer quadratic on unclosed XML tags (a 391 KB file took 9.6 s), the cell limit covers the whole workbook instead of each sheet, the byte length is checked before a CSV is decoded, and `&constructor;` is no longer taken for an entity (M93).
- A password reset link is checked before the password rules: a wrong, used or expired link answers 404, 410 or 403 instead of 400, and a weak password on a good link no longer uses the link up (M93).
- The hosted page's service worker no longer keeps an editor's unstripped quiz: that answer is sent with `Cache-Control: private, no-store`, the worker caches no `private` response, and its cache is renamed so an old copy is dropped (M93).
- Small input shapes: a redirect host with `\` or `%` is refused, a theme value with `url()` is dropped by the renderer, and `.` or `..` is refused as a choice-source path value and as an MCP survey id (M93).
- `@kvesto/export`: R reads a negative number as a number (the CSV-injection `'` goes before text only, not before numbers), and a question named `weight` no longer takes the weight variable's place in SPSS, R and Stata (it becomes `weight_2`) (M93).
- Editor, translations: text with a missing placeholder marks its own row as not saved (`aria-invalid` and a visible message tied to the field) instead of only a note at the top (M93).
- `@kvesto/intercept`: `evaluate()` checks again after waiting on the server, so a survey is no longer shown after `destroy()` or twice when evaluations overlap, and a stale evaluation is dropped after a new page or user (M93).
- A respondent who resumes a saved survey keeps the seed, so the random question and page order and the A/B group stay the same: the HTTP storage's `loadProgress` returns `meta` (M93).
- Framework wrappers: a new inline `render` or `options` object with the same values no longer remounts the Vue or Svelte form and empties it (`theme` and `classes` are compared by value); Svelte reads `options` and callbacks when called; React uses the latest `onComplete` and `onChange` in `useSurvey` and `<Survey>` (M93).
- Conditions that compare a number (`gt`, `gte`, `lt`, `lte`, `eq`, `neq`, `in`, `notIn`) now match the text answer of a number input: the answer is read as a number when the expected value is one (M93).
- MCP `get_survey` falls back to the published survey, with a note saying so, when the token (viewer or analyst) cannot read the draft, instead of failing with 403 (M93).
- `@kvesto/payments`: `GET …/status/<malformed %-encoding>` answers 400 instead of 500; `create-kvesto --pm bun` writes a valid Dockerfile (it installs bun in the node image); the embed template's README says where its built site and `/api` go in production (M93).
- Editing a completed response of a survey that has reached its response limit is no longer refused with 409: an edit of an already-counted response does not count as a new one (M93).
- UI kits and shared report: the invalid state of a control wins over the border and ring colours in the shadcn kit and in the Tailwind kit's dark mode; a picked hotspot region has one background; the shared report's table headings no longer carry both `text-end` and `text-start` (M93).
- Translations reach hotspot regions, card-sort cards and groups, MaxDiff's best and worst labels, quiz feedback, quota messages and a grid column's validator message (translation export and import, the editor's translation panel and the runner) (M93).
- MySQL: the server refuses to migrate unless `GET_LOCK` returned 1 (a time-out or NULL used to let it go on without the lock), and `reencrypt` skips a file deleted meanwhile and reports it as `skippedFiles` instead of aborting (M93).
- `mode: "kiosk"` works in the React, Vue and Svelte wrappers and in `<kvesto-survey>` (they ignored it and showed a plain survey); a destroyed kiosk disposes its model; the element keeps its inline survey when it renders again, no longer renders a survey that finished loading after it left the page, and shows an error (and fires `kvesto-error`) when the survey cannot be loaded (M93).
- A respondent's file answer can no longer point the dashboard at another host: `isFileUrl` refuses `//…` and `\…` links and `data:` URLs that are not base64 with a media type, and the results show images, audio, video and download links only from the page's own origin, the API's, or a safe base64 `data:` URL, with `rel="noopener noreferrer"`; a host can allow more origins with the new `allowedFileOrigins` prop of `SurveyResults` (M93).
- Editor: texts in several languages are no longer treated as plain text. "Insert an answer" keeps a translated title, a hotspot label and the quiz feedback keep their other languages when one is edited, and the save message, the outline, the condition choices and the drag announcement show the default language instead of `[object Object]` (M93).
- Quotas on a hidden field, a variable or a custom function match in the runner and on the server: `matchingQuotas` and `fullQuotas` take the logic options, the runner and the HTTP, memory and local-storage adapters pass the hidden values, and `/quota-check` accepts an optional `hidden` (M93).
- The offline queue no longer deletes queued responses on a 408, 425 or 429: the flush stops and keeps them for later. A 401 or 403 keeps the response and reports it through `onFailed`. A 409 because the survey is full or already answered calls `onFailed`. A failed IndexedDB open is tried again a few times instead of breaking the queue for good, and `dispose()` closes the database (M93).
- Dashboard: a failed review request keeps the typed note and comment and shows the error, a late answer for another response is ignored, `Invitations` and `SharedReports` reload when `surveyId` changes, and `SurveyResults` resets its filters and test responses when the survey changes (M93).
- The S3 file store puts a time limit on every request (`timeoutMs`, default 30 s) and deletes with `DeleteObjects` in batches of 1,000 instead of one request per key (M93).
- Editor, JSON tab: text without pages and elements (such as `{}`) or with an id used twice (a pasted question) is no longer committed, which broke the Design and other tabs; it stays as a draft in the JSON tab with the reason shown (M93).
- Renderer: a grid shows the values a reset clears; the signature pad, ranking and card sort follow `readOnly` and `enableIf`; a searchable dropdown and tags offer only choices that can be picked; `image-choice` and `tags` support choice `visibleIf` and `enableIf` (M93).
- Validation gaps: a text question with input type url or number, and url, date and tel fields in multi-text, are checked; read-only and enableIf are honoured inside repeating panels, on the server and in setItemValue (M93).
- Accessibility: a rating scale's end labels are read by screen readers (tied to the radio group with `aria-describedby`), and the error summary's links focus the first control of ranking, hotspot, location and signature questions (M93).
- Editor: the tabs have `aria-controls`, the panels `role="tabpanel"` with `aria-labelledby`, arrow-key navigation (Left, Right, Home, End with a roving tabindex), and each input in the theme panel has exactly one label (M93).
- Sorting the results table by a column other than the newest first reads at most 1,000 responses and says "Sorted among the newest 1,000 responses of N" when the list is longer, instead of loading every response (M93).
- An uploaded file's URL is built from `publicUrl` when it is set (behind a proxy it was the internal `http://` URL, so the purge of a response's files missed it), and the purge also finds files stored under an older host; `PATCH …/responses/{id}` merges `meta` into the stored meta (`hidden` per key) instead of replacing it (M93).
- `userAuth({ joinWorkspace })` adds only the people their sign-in creates, so a member an owner removed is no longer added back after a restart or on another server (M93).
- A random page or question order (`randomizePages`, `randomize`) no longer puts a question before a question it depends on (a condition, piping, an expression or choices taken from it), which then never showed; a shuffle that already keeps them in order is unchanged (M93).
- A respondent who lets the time limit run out can no longer submit without a required payment or booking: question types registered with the new `requiredOnTimeout` flag (`x-payment`, `x-booking`) stay required on a timed-out submission, like consent; other required questions are still waived (M93).
- A site-level API token keeps the person who made it and is refused once they are disabled, and does no more than their site role now allows (taken off KVESTO_OIDC_ADMINS: at once); a token is refused on the account routes (password, second step) and on `POST /workspaces`, so a token and the password no longer give a session without the second step (M93).
- `@kvesto/scheduling`: the server refuses a Calendly booking that has already ended, and a question can name its `eventType` so only a booking of that event type answers it (M93).
- `@kvesto/payments`: Stripe refunds and disputes (`charge.refunded`, `charge.dispute.created`) make the payment `refunded`; the payment intent is kept with the payment (new column `payments.payment_intent`, new store method `getByPaymentIntent`); a response already stored with a refunded payment is not changed (M93).
- A repeating panel that has a question called `url` no longer shows its `pii` answers unmasked, and with encryption on they are sealed (what a panel and a file are is now read from the survey, not guessed from the value); after upgrading, run `reencrypt` once to seal such answers stored earlier (M93).
- A text, multi-text or custom-type answer shaped like `{ "url": "/surveys/S/files/F" }` can no longer make the server delete file `F` when that response is forgotten, deleted or purged; a file is deleted only with the last response of the survey that mentions it (M93).
- A list of more than 500 objects is refused even when the objects have a `url` key, and a `data:` URL outside a file answer no longer counts toward `responseQuota` (M93).
- Ids that are names on `Object.prototype` (`constructor`, `__proto__`, `toString`, `hasOwnProperty`, …) work as question, choice, page and quota ids: an unanswered optional `constructor` no longer fails or shows "function Object()" in pages, exports and emails, an answer keyed `__proto__` is kept by the API, and every lookup by id reads own properties only, through the new `own` and `setOwn` of `@kvesto/schema` (M93).
- A survey can have at most 1,000 variables (`SURVEY_LIMITS.variables`, lowerable with `createApp({ limits: { survey: { variables } } })`), because a few variables built with `+` or `concat()` could grow a text to a billion characters; the XLSForm import keeps the first 1,000 `calculate` rows and says how many it left out (M93).
- The answers schema no longer drops keys from a repeating-panel item that looks like a file (questions named `name`, `type`, `size` and `url` plus others): a file answer is now matched only when it has exactly the file keys, so any other item is kept whole (M93).
- Personal answers stay masked after an editor removes the `pii` mark from a question, deletes or renames it, or removes its repeating panel: a response now keeps which of its answers were personal when it was stored (`piiKeys`, a new nullable `responses.pii_keys` column with a migration for SQLite, Postgres and MySQL), and the list, CSV, summary, revisions, webhooks, mails, the relay and shared reports mask by that record; an `?answer=` filter on such an answer matches nothing for a caller without `response:read-pii`; old rows are masked by every stored version of their survey; not recoverable: a mark removed before this fix from a never-published survey with encryption off (M93).
- `timingSummary` no longer counts a built-in object property as a recorded time for a page or question whose id matches one, such as `constructor` (M93).
- Going back to a version before 0.7 no longer turns two-step sign-in off: with `KVESTO_SEALED_FORMAT=1` (`format: 1`) second-factor secrets are stored as plain text, which is all those versions read, and `reencrypt` writes the encrypted ones back that way (M93).
- MySQL: a response or survey id with spaces at its end in the address no longer seals answers so that they can't be opened again (M93).
- `reencrypt` skips files whose bytes are in a bucket the run was not given, instead of storing them as empty, and no longer brings back a file deleted while it was being re-encrypted (M93).
- A sealed value with a shortened authentication tag is always refused, and a session cookie with a malformed signature gets a 401 instead of a 500 (M93).
- A respondent who asks to be forgotten now has their uploads deleted even when another response names them: a file belongs to the first response that names it (new column `files.response_id`, added by the migration on start). An admin's delete and the retention purge still keep a file another response names; files uploaded before the upgrade have no owner and are treated as before (M93).

### Infrastructure

- The Docker image takes the pending Debian fixes when it is built and no longer holds npm, npx, corepack or yarn, which it never ran and which held the vulnerable Node packages (M93).
- The release workflow (M93, audit fourth): it packs and publishes every package of `packages/` that isn't private (it
  left out `@kvesto/import`, `@kvesto/integrations` and `@kvesto/mcp`), in the order their dependencies give, from a list
  it computes and checks, so a new package can't be forgotten. The GitHub release now gets the notes of its version:
  `awk` looked for `## 0.6.0` and the headings are `## [0.6.0] - date`, so they were always empty.
- The Docker workflow's check of the app page accepts the hashed asset name (`app/assets/app.<hash>.js`, since M91), which it
  failed on, and it also runs for a pull request that changes `packages/core`, `schema`, `kvesto`, `export`, `import`, the
  root manifests or `pnpm-lock.yaml` (M93).
- The Docker health check asks `/health/ready` instead of `/health`; `.braceml-check/` is git-ignored; the editor and dashboard standalone bundles are listed in `sideEffects` so bundlers keep them (M93).
- CI builds both apps with a marker as `VITE_KVESTO_API_KEY` and fails when the build output holds it, so an API key cannot be bundled into an app (M93).
- Indexes on `survey_invites(survey_id, response_id)`, `invitations(workspace_id)` and `api_tokens(user_id)`, in one migration per database, so lookups by survey and response, by workspace and by user no longer scan the whole table (M93).
- The browser tests in Firefox retry a `page.goto` that timed out once (an intermittent hang where `load` never came); a second timeout or any other error still fails, and Chromium and WebKit stay strict (M93).

### Tests

- The invitations test took the secret of a token after the last `_`, which the secret can contain, so it failed at random
  and stopped the release of 0.6.0: it takes everything after the id now (M93).
- The dashboard and editor tests run without Node's own `localStorage` (Node 25 and later, undefined without a file), as
  the core tests already did, so they pass on Node 26 (M93).
- The browser tests' helper waits for the trace to start before a test opens a page (M93): in Firefox a `goto` started while
  tracing was still starting sometimes never saw the page load. Not yet confirmed in CI.
- Two server tests no longer depend on the order of responses saved in the same millisecond (the summary's latest sample and the list of the `__proto__` ids test) (M93).
- The MySQL statement snapshot records `reencrypt`'s guarded update (M93).

### Changed

- The JSON Schema names its definitions: `Identifier`, `DisplayText`, `LocalizedText`, `RequiredDisplayText`, `Choice`, and a
  field that every use gives the same property name by that name (`title`, `visibleIf`, `validators`), instead of
  `__schema27`. It also drops the safe-integer bounds that Zod writes on every `int()` (68 KB to 67 KB) (M92).
- `survey_format` with a `type` writes a definition used once where it is used, so a fragment is an eighth shorter: a
  `rating` 10.7 KB to 9.4 KB, a `multiple-choice` 13.7 KB to 12.0 KB, a `condition` 2.1 KB to 1.9 KB. What is left is
  the fields themselves with their descriptions, `Condition`, `Validator` and the answer values (M92).
- The fields of the survey format carry their explanations (M92). 4 of about 1,540 properties had a `description`; now every
  field of every question type, the shared question fields (`id`, `title`, `required`, `visibleIf`, `validators`, …),
  choices, conditions, validators, pages, panels, content and image blocks, the start and end screens, quotas, the quiz
  and the survey settings have one, in the words of the doc comments and with an example where the format isn't obvious
  (`choices: [{ "value": "a", "label": "A" }]`). They show in the JSON Schema, the server's `/openapi.json` and
  `survey_format` of `@kvesto/mcp`. The minified JSON Schema grows from 46 KB to 69 KB (the old format was 165 KB).
- The JSON Schema of the survey format is about a quarter of its size (M92): 46 KB minified instead of 165 KB (127 KB
  pretty-printed instead of 677 KB), so a model can read it. The answer-value union and the GeoJSON shape, which were
  written out 76 times, are now one `ItemAnswerValue` and one `LocationAnswer` definition, and every other shape used in
  several places is a `$ref` too. `dist/survey.schema.json` is minified. The same surveys validate; `ItemAnswerValue` and
  `LocationAnswer` are also named components in the server's `/openapi.json`.
- A survey that doesn't match the format now says what is wrong (M92, [plan](docs/ai-usability-plan.md)). A question,
  panel, condition, text or `choices` that failed used to come back as `Invalid input` at the element; the message now
  names the question (`text "q1": …`), says `unknown type "radio": did you mean "single-choice"?`, says when `type` is
  missing and lists the types, explains a condition written as text (`{ "expr": "…" }`), and points at the bad part of
  a comparison (`op`). The text is the same in `kvesto validate`, the server's `400`, the editor and `@kvesto/mcp`.
  The JSON Schema is unchanged.
- Every problem is reported at the field that is wrong (M92). `surveyIssues(error)` in `@kvesto/schema` (and
  `@kvesto/core`) walks the nested issues of a failed parse and returns `{ path, message }` with the real path, such as
  `pages.0.elements.0.visibleIf.op`, where `error.issues` still stops at the element. `kvesto validate`, `validate_survey`
  of `@kvesto/mcp`, the editor, the server's `400` answers and the report of a file that `seedSurveys` can't load use it, so **the `issues[].path` of the server's `400`
  is longer** than before (`["pages", 0, "elements", 0, "visibleIf", "op"]` instead of
  `["pages", 0, "elements", 0]`). `error.issues` itself is unchanged.
- `validate_survey`, `create_survey` and `update_survey` of `@kvesto/mcp` say `pass the survey as a JSON object, not as a string`
  when the `survey` argument is a string: `validate_survey` used to answer `Invalid input: expected object, received string`
  at an empty path, and the other two said that `survey` must be a document with an `id` (M92).
- `GET /audit.csv` is sent as a stream, a page of the log at a time, so a long audit log is no longer built in memory first (M93).
- `kvesto-server`: `KVESTO_SESSION_HOURS` also sets the length of OIDC sessions; the localhost admin origins are no longer a default when sign-in is on; `reencrypt`, `reset-password` and `reset-two-factor` run before `KVESTO_SURVEYS_DIR` seeding, and `reencrypt` names `KVESTO_ENCRYPTION_KEYS` when it is missing; `KVESTO_TRUST_PROXY` must be a whole number, 0 or more, or the server refuses to start (M93).
- A survey with quality checks keeps the 500 responses it compares with for 5 seconds per survey instead of loading them on every submission; the window is renewed with each accepted response and dropped when a response is edited or deleted or the survey changes (M93).
- A shared report keeps only the answers it shows while it reads responses page by page, and `answers_as=original` selects only the first revision's answers instead of every revision's (M93).
- create-kvesto: the app template with `--auth accounts` no longer writes a root admin key (`KVESTO_API_KEYS`) to `.env`; people sign in with accounts and the first owner is created on the first screen (M93).
- The dashboard app mounts `<Dashboard>` from `@kvesto/dashboard` instead of its own two routes, so it gets the dark theme, workspaces, members, API tokens and the audit log; the old `/surveys/<id>` route of the app is gone (M93).
- A password change or reset also ends the API tokens the person made, and turning on the second step ends their other sessions (the one that did it stays signed in) (M93).
- A retry of a response submission with an idempotency key answers with `{ id, status, createdAt }` only, no longer with the stored answers (M93).
- A shared report no longer lets a hidden count be worked out by subtraction: when a question, a cross-tab row or column, or a line of totals would hide just one count, the next-smallest is hidden too, and a question with a hidden count shows no average or score; in a cross-tab a shown cell leaves out the percentages and expected count of a hidden total, and the chi-square test is left out (M93).
- The shared report page shows every hidden figure as "hidden" (German: "ausgeblendet") instead of `< minimum`, because a count hidden as the complement of a small one can be above the minimum (M93).
- With `KVESTO_ENCRYPTION_KEYS` set, the two-step sign-in (TOTP) secrets of local accounts are stored encrypted, values stored before are still read, and `kvesto-server reencrypt` seals and re-keys them and reports how many (M93).
- `@kvesto/scheduling` and `@kvesto/server`: a booking answers one response across all surveys, not one per survey; `repository.bookings` is keyed by the booking alone (migration in SQLite, Postgres and MySQL: a booking used by several surveys stays with the first) (M93).
- Forget and the admin's delete remove a response's file whatever host its URL names, as the purge does, so a file stored under an earlier host is no longer left behind (M93).
- The summary (`GET /surveys/{id}/summary`), the shared report (`GET /reports/shared`) and the quality recount (`POST /surveys/{id}/quality/recompute`) count the responses as each page is read (500 at a time, newest first, new `responsePages` helper) and keep none, so their memory no longer grows with the number of responses; the recount reads the table twice, no longer compares every response with every other one, and falls back to the in-memory check, with a warning, if the stored times are ever out of order (M93).
- The CSV export's shape pass keeps a union (the row keys of added grid rows and the most items of each repeating panel) instead of the shape of every response, and reads the first answers (`answers_as=original`) a page at a time instead of as one map for the whole survey; the CSV is byte-identical (M93).
- Each use of the secret has its own key (HKDF-SHA256): start tokens, signed file links and the "one response per person" hashes too; option names are unchanged. Start tokens and file links made before the upgrade keep working for this release, and earlier respondent hashes are still recognised until 1.0 (new ones start with `r2:`); `KVESTO_LEGACY_KEYS=off` (`legacyKeys: false`) turns that off. `kvesto-server` warns when `KVESTO_SECRET` is shorter than 32 characters (M93).
- `reencrypt` also moves values to the configured sealed format, in either direction; it writes a response back only if it did not change since it was read, and reports `skippedResponses` and `otherFormat`; `kvesto-server reencrypt` prints the format and what is left in the other one (M93).

### Docs

- SECURITY.md and the threat model: the supported version is 0.6.x, the four missing packages are listed (`@kvesto/import`, `@kvesto/integrations`, `@kvesto/intercept`, `@kvesto/mcp`), and `users.totp` (the second step's secrets) is stated as not sealed with the encryption keys (M93).
- The app template's `.env.example` lists the ten server settings it left out (among them `KVESTO_SMTP_URL`, `KVESTO_TRUST_PROXY` and the Turnstile keys) and says that `KVESTO_DATABASE_URL` takes MySQL too (M93).
- The editor and dashboard READMEs match the code again: `editor.save` in the locale keys, the missing editor props and the ten views, the missing dashboard props and the exports the dashboard README left out, and the new `allowedFileOrigins` of `SurveyResults` (its name and shape may still change) (M93).
- Self-hosting: after `reencrypt` on SQLite the old plain text stays in free pages of the file until it is vacuumed, so vacuum it and replace the old backups; the test of the sealed "Other" text vacuums before it reads the raw file (M93).
- Self-hosting has an "Upgrading to 0.7" part (upgrade order, `reencrypt`, `KVESTO_SEALED_V1=off`, the way back) and the settings `KVESTO_SEALED_FORMAT`, `KVESTO_SEALED_V1` and `KVESTO_LEGACY_KEYS`; the server README, SECURITY.md, the threat model and `create-kvesto`'s `.env.example` describe the keys per purpose and what a sealed value's additional data covers and does not (M93).

### Breaking changes

- Shared reports (M94): `base` is absent from a suppressed report (`Report.base` is optional), a `where` naming a question
  the survey lacks answers 400, and reports filtering on personal or formerly personal data are refused.
- A workflow step whose `when` reads personal data now applies to every response (M94).
- A site-level API token made by a person is refused in workspaces they are not a member of (M94).
- Removing a workspace member also removes their survey shares there (M94).
- `InvitationStore`: `addInvite` returns a boolean, and `recordReminder` is replaced by `removeInvite`, `claimReminder` and
  `releaseReminder` (M94). Only a custom store is affected.
- The MCP server now refuses extra arguments and numbers sent as strings (M94).
- **Everyone signs in again after the upgrade**: sessions, the sign-in flow cookie and the two-factor setup token are signed with keys of their own, derived from `KVESTO_SECRET` (`sessionSecret`); upgrade all instances together (M93).
- Encrypted values are tied to their place: a second sealed format, `kv:enc:2:` (files: `KVE2`), authenticates the survey, the response and the path of an answer (also the revision and its side), the row and column of a contact, a webhook secret or a second factor, and the survey and id of a file, and uses a key derived from the configured one for each kind of value; a value copied to another row, question or repeat item no longer opens. The old format is still read: run `kvesto-server reencrypt` once, then set `KVESTO_SEALED_V1=off`. An older version can't read the new format: to go back, set `KVESTO_SEALED_FORMAT=1` and run `reencrypt` first (M93).
- `Encryption` (from `createEncryption`): `sealValue`, `openValue`, `sealBytes` and `openBytes` take the value's place (`answersPlace`, `revisionPlace`, `textPlace`, `filePlace`, `placeAt`); answers may not start with `kv:enc:` in any version (was `kv:enc:1:`) (M93).
- A custom `Repository` has two new methods to implement, `claimFiles` and `deleteOwnedFiles` (M93).

## [0.6.0] - 2026-12-19

### Added

- Two-step sign-in for local accounts (M91): a code from any authenticator app (TOTP, RFC 6238) as well as the password,
  and ten single-use recovery codes. Set up on the new Account screen of `/app` (or `POST /auth/local/two-factor`, then
  `/confirm`), asked for at sign-in (`code` in `POST /auth/local/login`; `401` with `twoFactor: true` when it is missing),
  turned off with the password and a code (`/disable`). A code is good once, a password reset link does not sign in an
  account that has one, `DELETE /users/{userId}/two-factor` and `kvesto-server reset-two-factor <email>` turn it off for
  someone who lost the phone and the codes. New `users.totp` column (migration in all three databases); `User` has
  `twoFactor`.
- The server can send mail and check a CAPTCHA by itself (M91): `KVESTO_SMTP_URL` (`smtp://user:password@host:587?from=…`,
  `smtps://` for TLS from the start; STARTTLS, AUTH PLAIN or LOGIN, no dependency; a password is not sent over an
  unencrypted connection unless `?insecure=1`) gives `createApp` a `sendMail` (`smtpMailer`, `smtpOptionsFromUrl` are
  exported); `KVESTO_TURNSTILE_SECRET` and `KVESTO_TURNSTILE_SITE_KEY` turn on Cloudflare Turnstile. `createApp({ captcha })`
  makes the hosted page show the widget for surveys with `settings.antiSpam.challenge` and open its policy to
  `challenges.cloudflare.com` for those surveys only.
- `/app` (M91): the survey list shows each survey's published version and whether it has changes not published yet, can be
  searched and has a Delete button; a language choice (English, Deutsch) that also sets the editor's and the dashboard's;
  an Account screen. `SurveySummary` has `publishedVersion` and `publishedAt`.
- The hosted page (M91): a survey left half-way carries on where it was (the saved answers are loaded again on the same
  device, never in kiosk mode), a survey that already has all its responses says so when it opens instead of when someone
  has filled it in, and the title is the page's `h1`. New options: `headingLevel` (renderer) and `completeResponses` (model).
- `/app/assets/…` files are also served under a name with a hash of the file (`app.1a2b3c4d5e.js`), which the page uses,
  with `Cache-Control: immutable`; the plain names stay and are checked on every load (M91).
- `csvWriter`, `columnShapeKeys` and `columnShape` (`@kvesto/core`): the CSV of a survey a page at a time (M91).
- `SyncAdapter.subscribe` takes a third argument, a callback with whether the live stream is up (M91).

### Breaking changes

- When the signed-in person is refused by one check and another check does not know them, `anyAuthorize` answers `403` (known,
  not allowed), not `401`. A viewer's token that tries to delete something now gets `403` instead of `401` (M91).

### Fixed

- The signature question's "type your name" field was 7 pixels wider than a 375-pixel phone screen, so the hosted page scrolled
  sideways (M91, found by the new browser test of every question type).
- Clicking another answer straight after typing a signature name did nothing in Firefox and Safari: the "Uploading…" line
  appeared under the signature and pushed the answer away from the pointer between press and release. The status line now
  has a fixed height (M91).
- A photo wider than a file question's `maxImageWidth` is shrunk on a browser with no `OffscreenCanvas` (Safari before 16.4,
  some embedded WebKit) too. It used to be sent as it was and refused by the server with "Upload failed: status 400" (M91).
- A choice list that loads its options from a named source (`choicesFrom.source`) was empty on the hosted page, which had no
  source to load it from. The hosted page now gives every such source the survey's own server address, and the invitation
  header, so the options load (M91).
- `/app` now has the Versions tab: it never passed the editor the version storage, so a survey could only be published, compared
  and rolled back from the API or from `apps/editor` (M91).
- Documentation pages with a long inline code string (`/server-reference/`) scrolled sideways on a phone; inline code now wraps (M91).
- The editor's "Live" badge stayed green after the live stream dropped, and now says "Reconnecting…" until it is back (M91).
- `/docs` showed nothing in a real browser: the API reference script was pinned to a version that does not fit the helper
  that writes the page ("Scalar is not defined"). It is pinned to `@scalar/api-reference@1.89.0` and a browser test opens
  the page (M91).
- The preview in `/app` had no survey styles (the link to the survey stylesheet was missing), so for example a hotspot
  question's marker overlay was not positioned (M91).
- The dashboard's table showed the page it had, sorted again, while all the responses loaded for a sort by an answer, so the
  first row could be one that is not the smallest. It shows no rows until the whole list is there (M91).
- Firefox logged a Content Security Policy error for the favicon of `/docs`; the page's policy now lets it ask for its own
  images (M91).
- A test of the file link's signature changed its first character to `x`, which was the right character one time in 64.
- Two responses delivered to a Google Sheet at once could add the same column twice; deliveries to one sheet now go one at
  a time in a process (M91).

### Changed

- The default survey theme draws every question as a card (a border, a soft shadow and the `--kv-color-surface` background),
  with the title inside it, and every radio button and checkbox as a round or rounded-square control that fills with the
  accent colour when checked. Forced-colours mode keeps the native controls. Questions of a table-style repeating panel stay
  flat (M91).
- The CSV export is written a page of responses at a time instead of being built in memory, and the survey summary is
  kept for ten seconds (as long as nothing was submitted), so a big survey's export and a dashboard that is reloaded often
  cost less (M91).
- `/app/assets/{file}` answers `404` for a file it does not have (it was `400`), and the page names hashed files (M91).

### Tests

- Browser tests of what a respondent and an owner do (M91, the audit's "first ten": three of them already existed):
  every kind of question filled in and sent on a desktop and on a phone (`respondent.e2e.mjs`); the keyboard alone, then axe
  on the survey; three pages with an error summary, Back and a skipped page; a file question that refuses a wrong type and a
  big file and shrinks a wide photo; first-run setup, Sign out, a wrong password and signing in (`signin.e2e.mjs`, not in
  WebKit, which keeps no Secure cookie over http); the results with a filter, a response and the CSV, and a shared report that
  opens with no account, hides small groups and stops working when revoked (`results.e2e.mjs`).
- More browser tests, for as full a coverage as the three browsers allow (M91): the survey's own screens (not open, closed,
  full, answered, a quiz score and its time limit, themes, dark mode, right-to-left, remote choices, ranking, card sort,
  best-worst, hotspot, image choice and a drawn signature, `screens.e2e.mjs`); the dashboard's table, sorting, review, test
  responses, Excel, SPSS, Stata and CSV exports and printing (`results.e2e.mjs`); the team (invite, roles, password reset,
  an expired session, API tokens, the audit log, `team.e2e.mjs`, not in WebKit for the same reason as sign-in); the editor (every
  question in the palette, undo and redo, the JSON tab, the outline, translations, the issues list, show-only-when, themes,
  templates, spreadsheet import, the library, the share panel, versions and live editing across a server restart,
  `editor.e2e.mjs`); the embed script (slide-in, two surveys on a page, `window.KvestoEmbed`, hidden fields, `data-lang` and a
  strict host CSP, `embed.e2e.mjs`); `@kvesto/intercept`, React, Vue and Svelte in a real page (`integrations.e2e.mjs`, which
  bundles the built packages with the esbuild of `packages/kvesto`); the documentation site (`docs.e2e.mjs`); and several
  responses filled in offline in different tabs (`offline.e2e.mjs`). 69 tests: all pass in Chromium and Firefox; WebKit runs 60
  and skips 9 (sign-in and team: no Secure cookie over http; three that reload while offline).

## [0.5.0] - 2026-12-18
- Browser tests for the new work (M91): `applist.e2e.mjs` (the list's version status, search, delete and language),
  `docsapi.e2e.mjs` (`/docs` renders under its policy), `captcha.e2e.mjs` (a survey with Turnstile's published test keys),
  two-step sign-in in `signin.e2e.mjs`, a half-finished survey resumed in `respondent.e2e.mjs`; unit tests of the SMTP
  client against a fake server (with STARTTLS), TOTP (the RFC 6238 vectors), the two-factor flow, the hashed asset names,
  the streamed CSV of a survey of 1,203 responses and the Google Sheets queue.

### Added

- `GET /capabilities` (M91, audit T1): which optional services the server has (`challenge`, `mail`, `messages`). The editor
  takes it as a `capabilities` prop and greys out the CAPTCHA, notification and autoresponder settings the server
  could not honour, with a note; `/app` asks for it. Nothing is greyed out when the prop is missing.
- `kvesto-server reset-password <email>` (M91, audit T10) prints a reset link for a local account, for a server whose only
  owner lost the password. `KVESTO_DOCS=on` serves `/docs` (T3); `/metrics` has a request-duration histogram per route (T11).
- `createRelay({ seen })` (M91, audit T13): a store of `<delivery>:<target>` keys, so a retry goes only to the targets that
  have not got the delivery. `createIntercept({ dialogLabels })` translates the dialog's "Close" and "Don't show again".
- `/app` (M91, audit T8, T9): an editor and a results page have an address (`#/edit/{id}`, `#/results/{id}`), so reload,
  Back and Forward work; leaving a survey that is not saved (a new one, or one edited with an admin key) asks first, and
  closing the tab warns. The editor and dashboard bundles are loaded when a screen needs them, not on every visit.
- The editor and the dashboard take their interface texts from a `labels` prop, with English as the default and German in `@kvesto/editor/locales/de` and `@kvesto/dashboard/locales/de`: flat typed key objects, partial objects fall back to English, and a text with a count has `_one` and `_other` forms (M90, audit F14).
- `@kvesto/mcp` `readOnly` option, `--read-only` flag and `KVESTO_MCP_READ_ONLY=1`: the tools that create, update or publish are left out and refused by name (M90).
- Durable stores for payments and bookings (M90): the repository of `@kvesto/server` has `repository.payments` for
  `createPayments({ store })` and `repository.bookings` for `bookingVerifier({ store })`, on SQLite, Postgres and
  MySQL (new tables `payments` and `bookings`, one migration each). A restart no longer forgets a payment that was
  made or a booking that was used. Without a `store`, both packages warn once when `NODE_ENV=production`.
- `GET /health/ready` (M90) answers 200 while the database answers and 503 when it does not, for a load balancer or
  an orchestrator. `/health` stays a check of the process alone.
- `createApp({ logger })` (M90): where the app writes its warnings and errors, `console` by default.
- `app.metrics()` and `GET /metrics` (M90, audit F11): counts of responses by status class, refusals with 429,
  webhook deliveries waiting (from the database) and given up on, and uptime, per instance and with no metrics
  library. The route gives the Prometheus text format and needs `audit:read`.
- `GET /surveys/{id}/summary` (M90): the numbers the dashboard shows (a summary per question, completion and drop-off,
  quiz scores, the flagged count and the hidden-field values), worked out by the server over every matching response
  with the list's filters, authorization and pii masking. It reads the responses 500 at a time and keeps only what
  the summary needs.
- `httpStorage` has `loadSummary` and `listResponsesPage` (M90), and `@kvesto/core` exports `quizScores` and the
  types `ResultsSummary`, `ResponseQuery` and `ResultsStorage`.

### Changed

- `/docs` is off unless `KVESTO_DOCS` is on (M91, audit T3). It has its own Content Security Policy (a nonce, the pinned
  Scalar script from jsDelivr), instead of being exempt from the security headers.
- A shared report is computed once for all requests in the same 15 seconds, and the summary once for the requests in flight
  (M91, audit T4); the CSV and summary loops let other requests run between pages. The password sign-in limit counts per
  account and address (10) and per account (100), so one stranger cannot lock the owner out (audit T10). A successful
  `GET /metrics` is no longer written to the audit log (T11).
- The owner's notification email links to the response only when `publicUrl` is set; it no longer builds the link from the
  `Host` header (M91, audit T6).
- `kvesto-server` refuses to start when `PORT`, `KVESTO_SESSION_HOURS` or `KVESTO_MIN_PASSWORD_LENGTH` is not a positive
  number, with a message, as it does for `KVESTO_PURGE_HOURS` (M90).
- `kvesto-server` without `KVESTO_SECRET` (M90) makes a secret once, keeps it in the database (new table
  `settings`) and says so at start, so start tokens and signed file links survive a restart and work across
  instances, and the "one response per person" hashes are no longer made with a fixed key. Those hashes change
  once on such a server: someone who answered before the update can answer one more time. Sign-in still needs
  `KVESTO_SECRET`.
- The hosted page (`/s/{id}`) loads the runner bundle: `/s/assets/kvesto.js` is now `kvesto.runner.min.js` (307 KB)
  instead of the full bundle (789 KB). The labels of the respondent's language come from a new
  `/s/assets/locale-<l>.js`, loaded before the survey is shown and kept for offline use; English needs none. The
  app page keeps the full bundle, now at `/app/assets/kvesto.js` (M89).
- The server sends its scripts and stylesheets (`/s/assets/*`, `/s/embed.js`, `/app/assets/*`) gzipped when the
  browser takes gzip, and with an `ETag`, so one the browser already has is answered with 304. `/app` used to send
  1.5 MB of script on every load, uncompressed (M89).
- Live co-editing (M67): `GET /surveys/{id}/live` checks the reader's access again with every keep-alive (25
  seconds), so someone removed from the workspace, disabled or signed out stops seeing the draft then, not when
  they close the tab. A survey takes at most 100 streams at a time (429 with `Retry-After` after that), and a reader
  that falls 1,000 messages behind is cut off and reconnects.
- `<SurveyResults>` and `<Dashboard>` (M90, audit F5): with `httpStorage` (any storage with `loadSummary` and
  `listResponsesPage`) the server works out the summary and the table is read a page at a time, so the browser no
  longer downloads every response to show the page. Every response is still read for the Analysis view, a map, a
  download and a question type that only the browser knows. Another storage behaves as before.
- `@kvesto/mcp` (M90): `summarize_responses` asks the new summary route, so it covers every response and not the
  newest 10,000. `maxSummaryResponses` is ignored (deprecated) and the `note` about a cut-off is gone.
- `?answer=question:value` on the list, export and summary routes (M90) also matches a list answer (multiple choice,
  tags) that contains the value, on SQLite, Postgres and MySQL. What matched before still matches.
- The completion figures of the dashboard (M90) follow the other filters (dates, answer, hidden fields), as the rest
  of the page does, where they counted every response.
- `@kvesto/mcp` (M90): `list_responses` and `summarize_responses` put the responses in a block between
  `<respondent-data-…>` and `</respondent-data-…>` lines, with a random boundary that is new on every call, after a
  line telling the model it is respondent data and not instructions. The JSON is no longer the whole tool output.
- With `KVESTO_ENCRYPTION_KEYS` (the repository's `encryption` option), webhook secrets and contacts' email
  addresses, phone numbers and names are stored encrypted too, on SQLite, Postgres and MySQL (M90). Values stored
  before are still read; `reencrypt` (`kvesto-server reencrypt`) encrypts them and moves them to the current key, and
  its result also counts `webhooks` and `contacts`. MySQL's `contacts.email` becomes `text` (one migration).

### Fixed

- The embed's popup (M90) is a `<dialog>` opened with `showModal()`: focus stays inside it while it is open and returns to the button that opened it. A browser test checks both.
- The dashboard's samples (the latest answers to a text question, "Other" texts and files) with `httpStorage` are
  the newest ones (M90). The server lists the newest first, so they were the five oldest.
- The unsubscribe screen of the hosted page is in the survey's language (new labels `unsubscribe`, `unsubscribed`, `unsubscribeInvalid`, `unsubscribeFailed` in every built-in language) (M90).
- Live editing: a single edit of more than 1,000 operations is sent as several changes instead of one the server refuses (M90).
- `httpStorage.listResponses` pages by the server's cursor, so a response that arrives during the load is neither skipped nor read twice; a server without a cursor is still paged by offset (M90).
- `@kvesto/mcp` aborts a request to the server after 30 seconds (the `timeoutSeconds` option) and the tool returns an
  error instead of hanging (M90).
- Live co-editing (M67): edits made while a change is on its way no longer pile up as one operation per keystroke.
  An edit to the fields its predecessor edited becomes part of it, and a change that would pass the server's limit
  of 1,000 operations (`MAX_LIVE_OPS`, new in core) is followed by another. Until now a long stretch without a
  connection ended in one change the server refused, and the editor dropped all of it.

- `kvesto-server` and the Docker image now delete responses older than their survey's `settings.retentionDays`: at
  start and then every `KVESTO_PURGE_HOURS` (default 24, `off` to do it yourself). Until now only a host that set
  `createApp({ purgeEverySeconds })` or called `app.privacy.purge()` got them deleted, so on the stock server they
  were kept for ever (M89).
- `kvesto-server` shuts down while an editor is open. A live-editing stream (M67) never ends by itself, so the server
  waited for it, was stopped by force after 10 seconds and skipped writing the audit log and closing the database.
  Now the audit log is written first, the streams are ended (`app.live.close()`, new) and idle connections closed.
- The hosted page's service worker keeps only what a survey needs to open offline: the pages and files under `/s/`
  and `GET /surveys/{id}`. It used to keep every same-origin GET, so an uploaded file shown as a preview stayed on
  the device, also a shared one in kiosk mode. The cache is renamed, which deletes what the old worker kept (M52).
- `applyOps` no longer throws on a child or a page that is not an object (`elements: [null]`): it is skipped, as
  the function promises. `POST /surveys/{id}/live` answered 500 to such a change (M67).
- `<SurveyResults>` shows the survey asked for last: when `surveyId` changed while an earlier survey was still
  loading, the earlier one could arrive later and replace it (M27).
- `clientAddress` (M90): with `trustProxy` higher than the number of `X-Forwarded-For` entries, it now takes the
  socket address. It used to take the first entry, which the client writes, so a client could pick its own address
  for the rate limits.
- An OpenID Connect role is checked again on each request (M90, audit F15): `kvesto-server` asks its role rule
  (`KVESTO_OIDC_ADMINS`, `KVESTO_OIDC_DEFAULT_ROLE`, `KVESTO_OIDC_ALLOWED_DOMAINS`) with the session's email every
  time, so someone taken off the admin list loses the role at once instead of at their next sign-in. New options
  for the same in your own server: `userAuth({ role })` and `oidcLogin({ recheckRole: true })`.
- A survey with `settings.antiSpam.challenge` is refused when it is saved on a server that has no
  `verifyChallenge` (M91, audit T1): 400 with the setting named, on `POST /surveys`, `PUT /surveys/{id}` and live
  changes. It used to be saved, and every response to it then failed with a 500. The stock `kvesto-server` has no
  verifier, so the editor's challenge box could make a survey unanswerable.
- The embed script gives its frame `allow="geolocation; camera; microphone"` (M91, audit T2), so location and
  recording questions work in a survey embedded on another site; before, the browser refused them inside the frame.
  `data-allow` (or `allow` in `KvestoEmbed`'s options) replaces the list, and `""` gives none.
- The hosted page says "This survey could not be loaded." with a "Try again" button when the survey request fails
  (M91, audit T5), in the browser's language (new labels `loadFailed` and `retry`, in all 12 languages). It used to
  stay blank. `/app` shows "Could not reach the server." with "Try again" instead of an empty page or a form that
  does nothing.
- `/openapi.json` gives the server package's version in `info.version` instead of `0.0.1` (M91, audit T12).
- In a browser `@kvesto/schema` no longer lets Zod test for `new Function` (M91): on the hosted page and `/app`
  the Content Security Policy refused it, and Firefox reported a violation on every load. Validation is the same;
  on the server the compiled parsers are still used.

### Infrastructure

- The server warns once when a request has `X-Forwarded-For` and no proxy is trusted (M91, audit T7): everyone
  behind the proxy then shares one rate-limit budget. The message names `clientAddress.trustProxy` and
  `KVESTO_TRUST_PROXY`.
- A browser test fails when a page had an uncaught error or wrote an error to the console, which is where a
  Content Security Policy violation shows (M91; `scripts/e2e-watch.mjs`, used by all seven suites). The Firefox
  and WebKit job in CI now has to pass: the two tests that reload while offline are skipped in WebKit by name.

- The editor's property panel is split into section components under `packages/editor/src/lib/panels/property/` (survey targeting, availability, screens, quotas, approvals, lists, variables, and the grid, hotspot, media, repeat and quiz fields); the markup and behaviour are unchanged (M90, audit F18).
- The Docker image (M90) holds only the `pnpm deploy --prod` output of `@kvesto/server` (plus the `pg` and `mysql2` drivers and the editor and dashboard bundles for `/app`), not the whole built workspace; it runs from `/app` with `node dist/serve.js`.
- The browser tests run in Firefox and WebKit too (M90): `KVESTO_E2E_BROWSER` picks the engine (`chromium` by default), and a CI job runs the three suites in both without blocking the build.
- CI prints test coverage per package in the job summary (`pnpm test:coverage`, on Node 22 only, with no threshold)
  (M90).
- A linter (M90): `pnpm lint` runs oxlint over the packages, apps and scripts, and CI fails on any warning. It
  found five unused imports and variables, now removed.
- CI builds, type-checks and tests on Node 22, 24 and 26 (the browser tests and the dependency audit run once, on
  22). `@kvesto/core`'s tests run without Node's own `localStorage`, which from Node 25 on hid the test
  environment's and failed six of them.
- Docker base images pinned by digest (`node:22-bookworm-slim@sha256:…`), and Dependabot watches the Docker tags (M90).
- `createApp` split by area into `src/routes/*.ts` with a shared context; no behaviour change (M90, audit F18).
- The Postgres and MySQL repositories share one implementation (`src/shared/`: repository, workspace, invitation and durable stores), with the SQL that differs in `src/pg/dialect.ts` and `src/mysql/dialect.ts`; the queries are unchanged (M90, audit F18).

### Docs

- Encryption at rest is described as it is (M90): `KVESTO_ENCRYPTION_KEYS` covers `pii` answers and files, not
  contact lists, users' emails, webhook secrets or the kept secret (SECURITY.md, threat model, self-hosting guide, server
  README). The three audits are closed, and ROADMAP.md lists what is still open.
- `docs/audit-2026-12-18-third.md`: a third audit (the stock server as a product, the hosted page and embed in a
  real browser, `/app`, the M90 code), with 14 findings and the gaps of the browser tests by priority.
- `docs/audit-2026-12-18.md`: a second audit of the code as of 0.4.0, with 19 findings and the order to fix them
  in. ROADMAP.md no longer calls Kvesto a skeleton or M42–M89 unreleased.
- RELEASING.md: a release with more than a few milestones goes out first as `x.y.0-rc.1` on the `next` dist-tag, with about a week of real use before the final `x.y.0` (M90).

### Tests

- Browser tests (M91) for the `/app` leave confirmation and addresses, and for the whole path of building, publishing,
  answering (also on a 375 px phone) and reading the results. A failed browser test keeps a Playwright trace
  (`test-results/traces`, uploaded by CI).
- Browser tests (M91) for a location question inside an embed on another origin, the hosted page and `/app` when
  the server does not answer.
- A smoke test for each app (M90): the editor and dashboard apps render their first screen (shell and editor or survey list), and the docs site's build has its first page.
- `test/mysql-sql.test.ts` (M90, audit F18) records every statement the MySQL repository sends, with a fake client and no server, and compares it with `test/__snapshots__/mysql-sql.txt`; a deliberate change of a MySQL query updates the snapshot (`vitest -u`) after a review of its diff.

## [0.4.0] - 2026-12-18

### Added

- Live co-editing (M67): `diffSurvey` and `applyOps` in core describe survey edits as operations by page and element
  id, which still apply to a survey that changed since. The editor's `collaborate(doc, adapter)` and `live` option
  keep several editors in step: the server orders the changes, every editor ends with the same survey, other
  editors' changes are no undo step, and undo reverts only your own edits. Each editor has one change in flight
  (edits typed meanwhile are merged), network errors are retried (the toolbar shows "Reconnecting…"), and after a
  reset the editor stops sharing until the host reloads it. `liveSync` is the sync adapter for the server's
  `POST /surveys/{id}/live`, which orders editors' changes and applies them to the draft (422 if the survey would
  become invalid, a retried change applied once), and `GET /surveys/{id}/live`, which streams them as server-sent
  events. `PUT /surveys/{id}` and rollback are ordered with the live changes and sent to the editors too. The order
  is kept per server process, so several instances need sticky sessions per survey. Both routes need
  `survey:write`. `GET /surveys/{id}?draft=true` returns `X-Kvesto-Live-Seq: <epoch>:<seq>`, the last live change
  the draft holds, and `httpStorage().loadDraft(id)` remembers it, so `liveSync` given no `since` listens from
  there; a restarted or forgotten channel has a new epoch, so a stale position gets `event: reset` instead of
  missing changes. Live editing is audited per session: the first accepted change per person and survey, then at
  most one every 10 minutes; refused changes and stream openings are always audited.
- Server comments (M67): `GET`/`POST /surveys/{id}/comments` and `PATCH`/`DELETE /surveys/{id}/comments/{commentId}`,
  stored on SQLite, Postgres and MySQL (a new `comments` table and migrations). They need `survey:write`; only the
  author or a workspace owner may edit or delete a comment, and deleting a survey deletes its comments.
- Smaller runner bundle (M89): the new `@kvesto/core/runner` and `kvesto/runner` entries, and
  `dist/kvesto.runner.min.js` (about 304 KB, 95 KB gzipped, against 785 KB and 196 KB for `kvesto.min.js`), leave
  out the survey JSON Schema, `z`, the analytics and authoring code and the 11 non-English locale packs. Add a
  language with `addLocalePack` and `@kvesto/core/locales/<l>`, or with the script `dist/locales/<l>.min.js`.
  `@kvesto/schema/runtime` and `@kvesto/schema/json-schema` split the schema the same way. Every existing import
  path and `window.Kvesto` member keeps working.
- Comments (M67): the editor's Comments tab (`comments` option) holds comments on an element or the survey, with
  replies, resolve and reopen, and delete, and the property panel shows the selected element's open comments.
  `httpStorage` gets `listComments`, `addComment`, `updateComment` and `removeComment`.
- Editing together in the apps (M67): the self-hosted `/app` and the editor app (with `VITE_KVESTO_API`, the survey
  in `?survey=<id>`) open the survey's draft, edit it live with its other editors and show the Comments tab. A new
  survey goes live once it is saved. When the server resets the live channel, the draft is loaded again into a fresh
  editor. Live editing is off when the app signs in with an API key, because the event stream can't send it.

- MySQL (M68): `createMysqlDb` and `mysqlRepository` keep everything the SQLite and Postgres repositories do in MySQL
  8.0.13 or newer (JSON as `json`, files as `longblob`, case-sensitive `utf8mb4_bin` tables, migrations in
  `drizzle-mysql`, a locks table in place of advisory locks, transactions at READ COMMITTED with the survey row locked),
  and `KVESTO_DATABASE_URL=mysql://…` selects it for `kvesto-server`. `mysql2` is an optional peer dependency.
  `docker-compose.mysql.yml` runs it with a MySQL container. CI runs the repository and API tests on a MySQL service
  container. Run against a MySQL 8.4 server, all of them pass. MariaDB is not supported. `createMysqlDb` holds a named
  lock while it migrates, so servers starting together don't both create the tables.
- `create-kvesto` (M88): `npm create kvesto@latest` writes a project: a self-hosted `app`, an `embed` survey in a Vite
  site (plain, React, Vue or Svelte, with or without a server folder) or a `library` page, with an example survey, a
  `.env` holding a generated secret and admin key (mode `0600`, kept out of git), and the extras `docker`, `postgres`,
  `oidc`, `editor`, `dashboard` and `types`. It installs, checks the survey, makes a first git commit, refuses a folder
  that has files and takes `--yes` or no terminal as "ask nothing". It has no runtime dependencies.
- `KVESTO_SURVEYS_DIR` (M88): `kvesto-server` adds the `*.json` surveys in that folder that the database doesn't have
  yet, and never changes one that exists. `kvesto-server` also creates the SQLite file's folder.
- Postgres (M68, M86): `createPostgresDb` and `postgresRepository` keep everything the SQLite repository does in Postgres
  (surveys and versions, responses with their filters, quotas and limits, webhooks, files, tokens, the audit chain,
  reviews, users, workspaces, local accounts and invitations), with JSON as `jsonb`, migrations in `drizzle-pg`, locks
  where SQLite used immediate transactions, and `KVESTO_DATABASE_URL` for `kvesto-server`. `pg` is an optional peer
  dependency. A new `docker-compose.postgres.yml` runs it with a Postgres container. The repository tests run on SQLite,
  Postgres in PGlite and through the `pg` driver, and CI runs them on a Postgres service container too.
- Payments and scheduling (M53): `createApp({ verifyAnswers })` checks a completed response's answers against
  something outside the answer (one verifier or a list; `{ verify, commit }` uses up what it checked only when all
  accepted). `@kvesto/payments` is an `x-payment` question: the server creates the checkout from the survey's amount, the
  status comes only from the provider's signed webhook (Stripe is built in; any provider fits a small interface), and a
  response is refused unless its payment is confirmed, for that question and price, and not used before.
  `@kvesto/scheduling` is an `x-booking` question that embeds a Calendly widget (https on the provider's site only) and
  stores the booking id; with a token the server looks the booking up and refuses missing or cancelled ones, and a
  booking belongs to one response. Both ship in-memory stores for tests; production needs a durable store. ([d96c172])
- Research question types (M55): `constant-sum` (share a total between options, with what is left shown while typing),
  `hotspot` (click regions of an image; rectangles and circles in percent, each a button named by its label),
  `card-sort` (sort cards into groups with a select per card or by dragging) and `maxdiff` (best and worst in each of
  several balanced sets, stored with the options shown). They take the usual question settings and are checked by the
  runner and the server (shares add up, regions, cards and groups exist, each set has its options once), summarized in
  the dashboard (average shares, region counts, card placement, best-worst scores), exported (CSV and SPSS, Stata and R
  files), made as test responses, and have palette entries and settings in the editor. Format stays at version 1. ([0b17aac])
- UI kits and a Svelte wrapper (M70): the renderer's new `classes` option adds classes to its `kv-` elements (by class
  name, or by CSS selector for form controls), and keeps them right as the markup changes (`applyClassMap` is exported).
  `@kvesto/ui-kits` has `tailwindKit` (Tailwind utilities with `dark:` variants) and `shadcnKit` (shadcn/ui tokens) to use
  instead of `@kvesto/core/styles.css`, plus `extendKit`; tests render a survey with each and find no axe violations.
  `@kvesto/svelte` has a `survey` action and a `surveyStore`, as plain functions for Svelte 4 and 5. ([bdffcc1])
- `kvesto-server` settings for sign-in with email and password (M85, M86): `KVESTO_LOCAL_ACCOUNTS=on` (with
  `KVESTO_SECRET`) turns on accounts kept by the server, with `KVESTO_SETUP_CODE` (or a code printed at start while
  there are no accounts) for the app's first-run screen, `KVESTO_MIN_PASSWORD_LENGTH` and `KVESTO_SESSION_HOURS`. It
  works next to OpenID Connect sign-in.
- `@kvesto/integrations` (M69): `createRelay` receives Kvesto's signed webhooks (checked with WebCrypto) and passes
  each response on to Google Sheets (a row per response, columns matched by title, values never run as formulas),
  Slack (an incoming-webhook message) or an automation tool's webhook (Zapier, Make, n8n: flat JSON), with plain
  `fetch` calls. Given the survey, it masks `pii` answers again, so they never leave even from a misconfigured server.
  A failing target answers 502, so Kvesto retries the delivery. ([b99e66f])
- `@kvesto/import` (M66): `importSurvey` turns an XLSForm workbook or a list of questions in `.xlsx` or `.csv` into
  a valid draft survey, with a report (sheet, row, reason) of everything that couldn't be taken over as it was.
  XLSForm groups, repeats, `relevant`, `required`, `constraint`, defaults, `calculate` rows and translations carry
  over, with XPath translated to Kvesto expressions. Question lists match column names and type names loosely. The
  editor's Templates tab has an "Import from a spreadsheet" box that uses it, as one undo step. ([5cb01b3])
- Audio and video answers (M54): a `recording` question type (`media`, `maxDuration`, `maxSize`) records with the
  browser's `MediaRecorder`, shows the time left, stops at the limit, plays the recording back and can record again
  or delete it. The recording is uploaded through `uploadFile` and checked like a file (one file of the media's type,
  default 10 MB for audio and 50 MB for video), on the server too; where the browser can't record, a file can be
  chosen instead. The `recorder` render option replaces the browser's recorder. Labels in all built-in languages,
  editor settings, and a player in the dashboard. Format stays at version 1.
- AI-assisted authoring in the editor (M65): with a `generate` prop (a host function, usually a call to a language
  model), the **Generate** tab writes a survey from a description or suggests questions to add after the selection.
  The answer is parsed and checked by the survey schema before it is used, nothing changes if any part is invalid,
  and the result is one undo step. Also exported: `generateInto`, `readGenerated`, and `SurveyDocument.addElements`
  (several elements as one undo step). ([dfd1e02])
- `@kvesto/mcp`, a Model Context Protocol server (M73): `kvesto-mcp` (stdio, `KVESTO_URL` and `KVESTO_TOKEN`) gives
  AI agents tools to list, read, validate, create, update and publish surveys, list responses and summarize them.
  Every tool calls the REST API with one scoped token, so the token's actions, `pii` masking, the server's schema
  validation and the audit log all apply. There is no delete tool. ([f4b8db8])
- The dashboard has "Workspaces" and "Members" screens and a workspace switcher for a signed-in user: create a
  workspace, change roles, remove members, invite people and revoke invitations. `Workspaces` and `Members` are also
  exported, and `Dashboard` takes `section`, `workspaceId` and `onworkspace`. The self-hosted app opens them with
  **Team** (M85, M86).
- "New survey" in the self-hosted app offers a blank survey or one of the starter templates (M64, M86).
- Survey versions (M63): `POST /surveys/{id}/publish` freezes the draft as the next version and makes it what
  respondents see; editing (`PUT`) changes only the draft, which editors read with `GET /surveys/{id}?draft=true`.
  Each response records `surveyVersion`, `GET /surveys/{id}/responses?version=n` lists one version's responses,
  `GET /surveys/{id}/versions[/{n}]` lists and reads versions, and `POST …/versions/{n}/rollback` publishes an old
  version again as a new one. `diffSurveys(before, after)` in core lists added, removed, changed and moved elements,
  pages and survey fields. Needs a database migration (`0007_survey_versions`, applied on start). ([9dcd3fe])
- Cross-tabs, timing and funnels (M59): `crossTab(survey, responses, rowId, columnId)` in core counts two questions
  against each other (single and multiple choice, dropdown, image choice, tags, yes/no and ratings) with row and
  column percentages, a base size, Pearson's chi-square test and a column-proportion z test that marks higher and lower
  cells (checked against published critical values and a textbook worked example). The runner now records the
  seconds spent on each page, and on each question shown one at a time, in `meta.timings` (the server keeps only
  plausible numbers). `timingSummary` gives the median, mean and 90th percentile, `funnel` shows where people stop
  page by page, and `metricTrend` charts an NPS, CSAT, CES or Likert score by day, week or month. The dashboard has an
  Analysis view with all of them.
- Saved and shared reports (M61): `POST /surveys/{id}/reports` saves the dashboard's view (dates, filters, a cross-tab,
  the funnel and times) and returns a token once; `GET /reports/shared` with `Authorization: Bearer kvr_…` opens that
  report and nothing else. A shared report holds counts only: no answers, texts, files or `pii` questions, and nothing
  for a group smaller than the minimum (`settings.reportMinimum`, default 5, which a report may raise): small counts show
  as "< N", small cross-tab cells and totals are hidden, and a filter that leaves fewer responses shows nothing. Reports
  expire, can be revoked, and are listed without tokens. New action `report:manage` (owners, editors and analysts),
  `buildReport` in core, a Share card in the dashboard, `mountSharedReport`, and a report page at `/app#report=…` in the
  self-hosted app. Needs a database migration (`0010_reports`, applied on start).
- Response management and approvals (M78): each response has a review (status `new`, `in-review`, `approved`, `rejected`
  or the survey's own `settings.reviewStatuses`, an assignee, tags and internal notes), kept next to the response so
  its answers do not change: `GET|PATCH /surveys/{id}/responses/{responseId}/review`. The response list and the CSV
  export filter by `review`, `assignee` and `tag`. With `settings.workflow` (steps with approvers and an optional
  `when`), `POST …/decisions` approves or rejects the current step: approvers are checked, the next step's approvers are
  mailed through `sendMail`, a `reply` can write to the respondent, and a `response.reviewed` webhook and `onResponse`
  event fire. With `settings.responseEdits`, `PUT …/answers` corrects answers (validated; `pii` answers stay encrypted)
  and keeps a revision of who changed what and why (`GET …/revisions`); `responses.csv?answers_as=original` exports the
  answers as first submitted. New actions `response:review` and `response:edit`: custom `authorize` functions must handle
  them (`apiKeyAuth` treats them as admin-only). The dashboard's response detail has a Review panel. Needs a database
  migration (`0011_response_reviews`, applied on start). ([9dcd3fe])
- Response quality flags (M79): with `settings.quality` (even `{}`), the server stores `meta.quality` on each completed
  response: its flags and how long it took. `speeder` (under a fraction of the median time, from the M59 timings, default
  0.33), `straightline` (the same column in every row of a matrix or grid, from 5 rows), `duplicate` (the same answers as an
  earlier response within 60 minutes), `lowEffort` (repeated characters, identical or a couple-of-letters text answers) and
  `attentionFailed` (a question with `attentionCheck: { expected }` answered otherwise). Flags never block a submission, and
  a value sent by the client is ignored. `POST /surveys/{id}/quality/recompute` works them out again as the median moves;
  the list and CSV export filter with `?flag=` and `?unflagged=true`; the dashboard shows a response's flags and can leave
  flagged responses out of the results and of shared reports. The flag functions (`qualityFlags`, `qualityReport`…) are pure and
  live in core.
- Statistical exports (M62): `@kvesto/export` writes `responsesToSav` (SPSS, with variable and value labels, long variable
  names and the weight variable as the file's weight), `responsesToDta` (Stata format 118, Unicode, with labels) and
  `responsesToR` (a CSV and a script that makes labelled factors), all without a dependency. Choices are coded 1, 2, 3… in the
  survey's order, a multiple-choice question becomes a 0/1 variable per choice, yes/no, ratings, sliders and number inputs
  are numbers, and the rest is text (cut at 255 bytes in `.sav` and 2045 in `.dta`; the CSV for R keeps all of it). `weights`
  (a map or a function) adds a `weight` variable. The dashboard's results have SPSS, Stata and R buttons.
- Open text analysis (M60): `textFrequencies(texts, { locale })` in core counts the words and two-word phrases used in text
  answers, leaving out stop words for English, Bulgarian, German, French and Spanish (more through `stopWords`), and
  `analyzeOpenText(survey, responses, questionId, analyzeText)` passes the answers of one question to a function of your
  own for sentiment or topics. Kvesto bundles no AI provider, and the function never gets answers to `pii` questions or
  masked answers. The dashboard's Analysis view lists the most used words and phrases of a text question and, when you
  give `mountDashboard` an `analyzeText`, shows what it returns.
- Loop over picked choices (M44): `repeat: { from: "brands" }` makes a panel with one item for each choice picked in an
  earlier choice question, in the order picked. There are no add or remove buttons, an item keeps its answers when
  other choices are added or removed, and `{$choice}` in the panel's texts shows the item's choice (stored as
  `$choice` in the item). The editor has a "Repeat from" field.
- Quotas (M46): `quotas: [{ id, name, when, limit, action: "end" | "skipToPage", page?, message? }]` limit how many completed
  responses of a kind a survey takes. The server counts them and stores a response in one step (a new `quota_hits` table,
  migration `0012_quotas`), so a quota can't be overfilled by simultaneous submissions: the response over the limit gets
  `409` with `reason: "full"` and the `quota`. The runner asks `POST /surveys/{id}/quota-check` when the respondent
  leaves a page and ends them (with the quota's `message`) or skips them ahead; `GET /surveys/{id}/quotas` and the
  dashboard show how full each quota is. Test responses and drafts are not counted. ([9dcd3fe])
- Templates and a question library (M64): `surveyTemplates` and `getTemplate(id)` in core are four starter surveys
  (customer feedback, NPS, event registration, job application) that pass the schema, have nothing to lint and have
  no axe violations. The editor's Templates tab replaces the survey with one (keeping its id; one undo brings the old
  one back), and, given `library`, a Library tab saves the selected question or panel (without conditions) and adds
  saved ones to any survey. `SurveyStorage` gets optional `listLibrary`, `saveLibraryItem` and `deleteLibraryItem`
  (memory, localStorage and HTTP adapters have them); the server keeps a library per workspace
  (`GET|POST /library`, `DELETE /library/{id}`, migration `0009_library_items`).
- Self-hosted app (M86): `createApp({ app: true })` serves `/app`, one page with the survey list, "New survey", the
  editor (with Publish) and the results, on the same origin as the API and the survey pages, signed in with an admin key
  or the server's OpenID Connect sign-in. `kvesto-server` turns it on by default and reads the OIDC settings
  (`KVESTO_OIDC_*`) and `KVESTO_PUBLIC_URL`; it shuts down gracefully on SIGTERM. A `Dockerfile`, `.dockerignore`,
  `docker-compose.yml`, a workflow that builds the image and checks it starts, and a "Self-hosting" guide with the
  settings table and how to back up the SQLite file.
- File storage adapter (M68): `drizzleRepository(db, { fileStore })` keeps uploaded files' bytes in an S3-compatible
  bucket (`s3FileStore`, Signature Version 4 with no SDK, checked against AWS's published example; or your own
  three-function `FileStore`) instead of the database. `kvesto-server` reads `KVESTO_S3_*` variables.
- Users and workspaces (M85): `users`, `workspaces`, `memberships`, per-survey shares and invitations tables
  (migration `0008_users_workspaces`), `userAuth` (the role for a request comes from the person's membership in the
  survey's workspace; the first sign-in creates the user), routes for `/me`, `/users`, `/workspaces`, members,
  invitations (single-use, expiring, bound to an email, mailed through `sendMail`) and `PUT /surveys/{id}/shares/{userId}`.
  Tokens made in a workspace belong to their creator and stop when the creator is removed, disabled or demoted. A
  survey with no workspace behaves as before. New actions `workspace:manage`, `workspace:list`, `workspace:create`
  and `user:manage`.
- CLI and survey lint (M72): `kvesto validate|lint|export|serve` (`lint --json`, `--strict` also fails on hints), and
  `lintSurvey(survey)` in core with eight rules: image without alt text, a page or question that can never be shown,
  a condition that can never be true, a required question that can never be shown, a very long survey, a rating with
  no middle, a multiple-choice with no "none" option, a matrix too wide for a phone. The editor's new Issues tab runs
  the same rules and jumps to each element. `@kvesto/server` now exports `./serve`. ([9dcd3fe])
- Typed answers (M71): `defineSurvey({ … } as const)` and `InferAnswers<typeof survey>` give a TypeScript type for a
  survey's answers: choices as literal unions (shared lists too), `"_other"` for an Other choice, matrices, grids and
  multi-text as objects, repeating panels as arrays of their items, and required questions as required keys. Covered
  by type tests (`test/typed.test-d.ts`, run by `vitest`).
- Share helpers (M58): the editor's Share tab shows a QR code of the survey's short link (with an SVG download; the
  encoder is built in, `qrSvg` and `qrMatrix` are exported), `GET /l/{id}` redirects to the survey page, and the hosted
  page has description, Open Graph and Twitter tags (plus `og:url` when `createApp({ publicUrl })` is set).
- Host actions in triggers (M87): a fifth trigger action `{ "type": "call", "name", "wait"? }` runs a function the host
  registers with `createSurvey({ actions })`. It gets a copy of the answers, `setValue`, `skipToPage`, `complete` and
  an abort signal that fires on `dispose()`. `wait: true` keeps Next and Submit disabled (with `aria-busy` on the
  form) until it settles; a function that throws goes to `onActionError` and the survey carries on; a survey that
  calls an unregistered name fails to load. The editor's trigger list has a "Call a host function" action. ([9dcd3fe])
- Right-to-left layout (M51): the survey form gets `dir="rtl"` for Arabic, Hebrew, Persian, Urdu and the other
  right-to-left locales (`isRtlLocale(locale)`), and the survey form, the editor and the dashboard now use logical
  CSS (start and end instead of left and right), so the layout, matrices, rankings and sliders mirror.
- Score presets (M48): `metric` on a rating question (`nps`, `csat`, `ces`, `likert`) with `lowLabel` and `highLabel`
  for the ends of the scale. `summarizeResponses` reports the standard score (NPS = % promoters minus % detractors,
  CSAT and Likert = % in the top two points, CES = the average) and the dashboard shows it. The editor's palette
  adds NPS, CSAT, CES and Likert questions with the usual wording.
- Test responses (M77): `generateResponses(survey, { count, seed })` makes random responses that follow the logic
  and rules (every one passes `validateAnswers`). `POST /surveys/{id}/test-responses` stores them with
  `meta.test: true`, and `DELETE /surveys/{id}/responses?test=true` removes them. Test responses are left out of
  lists, exports, summaries and response limits unless a request asks with `test=include` or `test=only`, and a
  respondent can't mark a response of theirs as a test. ([9dcd3fe])
- Remote and cascading choices (M45): `choicesFrom: { source, dependsOn? }` on single choice, multiple choice and
  dropdown questions. The host registers named sources with `createSurvey({ choiceSources })` (the core makes no
  network calls); a changed parent clears the picks below it and fetches again, and an answer that arrives late is
  ignored. `createApp({ choiceSources })` adds `POST /surveys/{id}/choice-sources/{name}`, which fetches the host's
  configured URL through the same address checks as webhooks and caches it, and `httpChoiceSource` is the matching
  client. The server accepts any value for such a question.
- Review page, display mode and response emails (M50): `settings.reviewPage` shows every answer before submitting,
  with a "Change" link per page; `mode: "display"` renders a stored response as read-only text; `settings.allowEdit`
  lets the holder of a response's token change it after submitting (it stays submitted); `settings.notify` and
  `settings.autoresponder` send emails through a new `sendMail` option of `createApp` (owner copies never include
  `pii` answers; a mail failure never loses a response). The editor has controls for all of them.
- Times, phones and masks (M49): `inputType: "time"` and `"phone"` (a country list, stored as `+359888123456`),
  dates checked as real dates, `range` on times, and `mask` (`pattern`, `number`, `currency`) that shapes typing and
  stores the unmasked value (a number for number and currency masks). The editor's palette adds phone and address
  questions and the property panel sets masks.
- Start screen, end screens and redirects (M47): `startScreen` before the first page (with the time the visible
  questions take), `endScreens` chosen by condition with piped text, and a redirect with URL-encoded answers and
  hidden fields. Redirect hosts must be listed in `settings.redirectHosts`, which the schema checks and the runner
  repeats. The runner takes an `onRedirect` option, and the editor sets all of it.
- Choice carry-forward (M43): `choicesFrom: { question, filter }` builds a choice question's choices from an
  earlier choice, ranking or matrix question (`selected`, `unselected` or `all`). Single choice, multiple choice
  and dropdown take it; the editor sets it under the choices.
- Randomization (M42): `choicesOrder` (`random`, `asc`, `desc`) with `pinned` choices, `randomize` on pages and
  panels, `settings.randomizePages`, and A/B groups (`randomGroup`). Each respondent gets a seed (`model.seed`,
  stored in `meta.seed`); `randomizeSurvey(survey, seed)` rebuilds what they saw and the server checks the answers
  against it. The editor sets all of them.
- Finishing the containers (M75): `repeat.count` (the number of items follows an answer), `repeat.layout: "table"`,
  repeating panels inside repeating panels (two levels, with `scope: "parent"` and `{$parent.q}`), file and signature
  questions inside repeating panels, and grids where respondents add rows (`addRows`, `minRows`, `maxRows`). The
  summary and the response table cover inner items, and the editor sets the new options.
- Choice options and per-choice logic (M74): `other` adds an "Other" choice with a text box (its text is kept under
  the answer key `<questionId>.other`, and the answer holds the reserved value `_other`); `exclusive` on a choice
  ("None of the above"); `selectAll` and `columns` on choice questions; `visibleIf` and `enableIf` on choices and
  on matrix rows and columns (a hidden pick is dropped from the answer, and the server refuses a hidden or disabled
  one); and survey-level `choiceLists` used as `choices: { "list": "name" }`. The editor sets them in the property
  panel, the table and CSV exports get a column for the "Other" text, and the dashboard lists the typed texts under
  the chart. The format stays at version 1. New reserved answer key `<questionId>.other`; the new core helpers are
  `resolveChoiceLists`, `otherKey` and `OTHER_CHOICE`. Not yet in the editor: conditions on single choices and
  editing the shared lists (use the Source tab). ([9dcd3fe])
- Offline-first collection and kiosk mode (M52): `offlineQueue(storage)` in core keeps a response that can't be sent
  (no connection, or a server error) in IndexedDB and sends it when the browser is back online, oldest first and
  once. Each response carries `meta.idempotencyKey`; `POST /surveys/{id}/responses` with a key it has seen returns
  the stored response with status 200 and stores nothing, also when two sends arrive at once. A survey that was
  loaded once opens from its copy on the device. The hosted page (`/s/{id}`) registers a service worker
  (`/s/sw.js`) so it opens offline after the first visit, and uses the queue. `mode: "kiosk"` (or `?mode=kiosk` on
  the hosted page) starts a new, empty form a few seconds after each response, clears a form nobody uses after
  `kiosk.idleSeconds` (a warning shows `warningSeconds` before), and never resumes saved progress. Needs a database
  migration (`0013_idempotency`, applied on start). Not yet: files while offline (uploads need a connection),
  sending when the page is closed (no Background Sync), a note that the response is waiting on the device, kiosk in
  the React and Vue wrappers, and kiosk with `oneResponsePer: "browser"` (the server refuses the second person). ([6a003a8])
- Location, scanning and photo capture (M76): a `location` question (`mode: "point" | "path" | "area"`, optional
  `minAccuracy` in metres) whose answer is a GeoJSON geometry plus the accuracy. A point comes from the device's
  position (asked for only when the respondent presses the button) or a pin on the host's map; a path or an area is
  drawn on the host's `mapAdapter` (core bundles no map and calls no tile server). Location answers are `pii` by
  default. A `barcode` question (`formats`, `allowTyped`) scans with the host's `scanBarcode` hook or the browser's
  BarcodeDetector on a photo, and falls back to typing; the answer is `{ text, format? }`. File questions take
  `capture: "environment" | "user"` (opens the camera on phones) and `maxImageWidth`, which shrinks a wider photo in
  the browser before upload (`downsizeImage` in core; the server can't check it). The server checks GeoJSON (valid
  positions, the right geometry for the mode, a closed ring, at most 1000 positions). `responsesToGeoJson` in
  `@kvesto/export`, a GeoJSON button and, with `mapAdapter` on the dashboard, a map per location question. The editor
  has both types in the palette and their settings in the property panel. Not yet: a bundled map, scanning from live
  video (it reads a photo), a map in the editor's preview, and translations of the new labels other than bg and de.
  Format stays at version 1; `LocationAnswer` is a new member of the answer union, which TypeScript users who
  switch over answer shapes will notice.
- Invitations and reminders (M56): contact lists per survey (`/surveys/{id}/contact-lists`), personal links
  (`#invite=kvi_…`, sent in the `X-Kvesto-Invite` header) that count for one person and stop working after they
  finish, `{link}`, `{name}` and `{unsubscribe}` in the message, email or SMS through the `sendMessage` (or
  `sendMail`) hook, reminders after N days at most M times (`POST /surveys/{id}/reminders` or
  `app.invitations.remind()`, no built-in timer), a per-survey unsubscribe page that also covers later lists, and a
  response rate per list. Only hashes of the links are stored. The dashboard has an Invitations card. Needs a
  database migration (`0014_invitations`, applied on start). Not yet: lists shared across a workspace, CSV upload,
  a template per language, bounce handling, and translated unsubscribe pages. ([6a003a8])
- In-app targeting (M57): `settings.targeting` (triggers on an event, a URL with `*` or a segment; `sample`,
  `maxShows`, `everyDays`, `waitDays`, `delaySeconds`, `allowNeverAgain`, `overrideGlobalWait`) and a new package,
  `@kvesto/intercept`, whose `createIntercept` has `track`, `page`, `identify`, `dismiss` and `destroy`, keeps the show
  history per user in `localStorage`, applies a global waiting period across surveys and shows a `<dialog>` (or your
  own view). The rules can also live on the server: `POST /targeting` says which of the surveys asked about match and
  are open. Core has the pure helpers `matchesTrigger`, `inSample` (seeded hash) and `canShow`. The editor sets the
  rules in the property panel. Not yet: shows stored on the server (so caps don't follow a user across devices), a
  dashboard view, and React and Vue wrappers. Format stays at version 1. ([6a003a8])
- Editor and dashboard gaps (M24, M46, M63, M74, M77, M78, M87): the editor's survey properties have a **Quotas**
  panel (name, limit, a condition, and ending or skipping to a page when full) and a **Shared choice lists** editor
  (a list in use by a question can't be removed); each choice can be given a score in a quiz and a "Offered when" and
  "Selectable when" condition (single choice, multiple choice, dropdown and matrix rows and columns); a new
  `actions: string[]` editor option turns a trigger's host function name into a list. A **Versions** tab (the
  `versions` editor option, which `httpStorage` satisfies) publishes the saved draft with a note, lists the versions,
  compares one with the survey as edited and goes back to one (one undo brings the edits back). `httpStorage` gets
  `publishSurvey`, `listVersions`, `loadVersion` and `rollbackVersion` for the server's `/versions` routes, as the new
  `VersionStorage` interface. With the `api` option, the dashboard's results can **fill the survey with test data**,
  show and delete the test responses, and filter by review status, assignee and tag (looked up on the server). ([9dcd3fe])
- Lint, uploads and approvals (M54, M72, M76, M78, M87): `lintSurvey(survey, { actions })`, `kvesto lint --actions a,b`
  and the editor's `actions` option report a trigger that calls a host function the page doesn't register (rule
  `unknown-action`). The server refuses a PNG, JPEG, GIF, WebP or BMP wider than the file question's `maxImageWidth`
  (`imageSize` reads the header) and a recording longer than the question's `maxDuration` plus 5% (at least 2
  seconds), reading the length from WebM, Ogg, MP4 and WAV (`mediaDuration`); a container that states no length, such
  as a fragmented MP4, is not checked. Correcting a response's answers (`PUT …/answers`) scores a quiz response again,
  and a released score stays released. The editor's survey properties have an **Approval steps** section for
  `settings.workflow`, and a `members` option to pick approvers from a workspace's members.

### Breaking changes

- `@kvesto/scheduling`: `calendly()` without a `token` now refuses every booking on the server; pass
  `trustUnverifiedBookings: true` to accept unchecked booking ids (unsafe). `BookingProvider.origin` is deprecated
  and unused (M89).
- `SurveySchema` and `AnswersSchema` are Zod preprocess pipes (they check the nesting depth first), so object
  methods such as `.shape` and `.extend` are gone; parsing, `toJSONSchema` and the inferred types are unchanged (M89).
- `@kvesto/server` runs on Hono 5 (`hono` 5.0, `@hono/node-server` 2.1, `@hono/zod-openapi` 1.6.4) and needs
  Node.js 22.12 or later (`engines` was `>=20`; Node 20 is past its end of life). The other packages still run on
  Node 20. Code that adds its own Hono routes or middleware to the app should check the
  [Hono 5 migration guide](https://github.com/honojs/hono/blob/main/docs/MIGRATION.md).

### Changed

- Indexes on `surveys.workspace_id`, `api_tokens.workspace_id`, `webhook_deliveries (status, next_attempt_at)` and
  `response_revisions.survey_id`, with migrations for all three databases (M89).
- The OpenID Connect routes (`/auth/login`, `/auth/callback`, `/auth/me`, `/auth/logout`) are declared with
  `createRoute`, so they appear in `/openapi.json` when `login.routes` is mounted; `oidcLogin().routes` is an
  `OpenAPIHono` (M89).
- `@kvesto/integrations` targets give up a request after 10 seconds; the new `timeoutMs` option changes that (M89).
- Dashboard: responses are kept in `$state.raw`, sorting reuses one `Intl.Collator`, and sorting by date formats
  only the rows of the page shown, so large result sets stay responsive (M89).
- The editor package styles its components with `kv:`-prefixed Tailwind utilities instead of scoped `<style>` blocks
  (M80). `src/lib/editor.css` is the Tailwind source (inline theme, no Preflight, unlayered utilities); the build
  compiles it to `dist/editor.css`, which the package entry imports (now listed in `sideEffects`) and the standalone
  bundle injects. Computed styles match 0.3.0 in 18 editor states at five widths, light and dark, and the `--kv-*`
  theming API is unchanged. ([20d0054])
- The dashboard package does the same with `src/lib/dashboard.css`, compiled to `dist/dashboard.css` (M81). Computed
  styles match 0.3.0 in 21 dashboard states, including print, tokens, audit and dark. ([2823611])
- The survey form's stylesheet moves to `packages/core/src/styles.css`, a Tailwind source compiled into
  `dist/styles.css`; `@kvesto/core/styles.css` still points at it (M82). Every rule keeps its `kv-` selector, so
  specificity and user overrides are unchanged, and the output defines no utility classes and no custom properties
  beyond `--kv-*`. ([7f58412])
- The editor and dashboard demo apps load Tailwind v4 (no Preflight) for their own chrome, with unchanged computed
  styles. ([de5311d])
- The editor, dashboard and apps compile their templates with BraceML 0.7.0 instead of 0.4.0 (M84). A selector
  class combined with `class={…}` now compiles to a Svelte class array, so falsy values are dropped instead of being
  printed. The classes the components use render the same.
- `memoryStorage` and `localStorageStorage` are typed `LocalSurveyStorage` (every `SurveyStorage` method but the
  version ones) instead of `Required<SurveyStorage>`, since only a server keeps versions. `httpStorage` still returns
  every method.

### Fixed

- The editor no longer stops taking edits after one end screen, the quiz settings or the start screen was edited
  while the survey had others: the panels' copies of the survey went back into it as Svelte proxies, which the next
  edit couldn't copy (`DataCloneError`) (M89).
- The Tailwind and shadcn/ui kits hide hidden questions, panels, content blocks, repeats and buttons again (their
  `grid` and `inline-flex` utilities beat the `hidden` attribute), keep the honeypot field off screen, give the
  location map a height and style the hotspot regions (M89).
- Several servers sharing one database now write one audit chain: the tail is read, hashed and stored in one
  locked transaction (`BEGIN IMMEDIATE` on SQLite, an advisory lock on Postgres, a `locks` row on MySQL), so
  concurrent appends no longer collide on `seq` and get dropped. A custom store can do the same with the new optional
  `AuditStore.appendNextAudit` (M89).
- A payment or booking is no longer used up when its response can't be stored (a quota or the survey is full, a
  database error) or another verifier refuses it, and a payment that is no longer paid (refunded) can't be claimed.
  `verifyAnswers` verifiers can have an optional `release`, and payment and booking stores an optional `release`
  (M89).
- `SurveySchema` and `AnswersSchema` refuse JSON nested too deep with a normal issue before parsing, instead of
  throwing `RangeError` on a deeply nested condition or repeat item (M89).
- `validateAnswer`, `pipeText`, `formatAnswer`, `reviewPages` and `answerLines` no longer throw on a question whose
  choices are still a `{ list }` reference; `validateAnswer` takes a `choiceLists` option to resolve it (M89).
- `@kvesto/scheduling` takes the widget's messages from the origin of the question's own frame, so `*.calendly.com`
  widgets work (M89).
- Expressions no longer count operator precedence as nesting, so `((((1))))` and four nested `iif` calls are
  accepted; the depth limit still guards against deep nesting (M89).
- Adding or removing a grid row no longer wipes what was typed, and matrix and rating inputs follow the answer when
  it is set or cleared from code (M89).
- Destroying a rendered survey destroys the host's map, and `<kvesto-survey>` disposes its model when removed or
  rendered again (M89).
- A quiz time limit no longer starts a timer on a model made without a DOM (server rendering) (M89).
- The editor no longer parses, lints or fires `onchange` again when only the selection changes (M89).
- Importing a spreadsheet stops unpacking at the 20 MB limit, counts all files in it together, and refuses cell
  references beyond Excel's own limits (M89).
- A time-out claim (`meta.timedOut`, `meta.quiz.timedOut`) lets required questions go unanswered only when the
  signed start time shows the time limit has passed, and never skips a consent box; `GET /surveys/{id}` sends
  `X-Kvesto-Start` for timed surveys (M89).
- Approval decisions, answer corrections, new workspaces and first sign-ins are made in locked transactions: two at
  once no longer lose one or end in a 500, and a duplicate key on Postgres or MySQL is answered with 409 (M89).
- With `allowEdit`, editing a completed response keeps the payment or booking each question already holds instead
  of failing with "already used"; one moved to or copied into another question is checked again. `verifyAnswers`
  verifiers get the stored answers as an optional third argument (M89).
- Webhook deliveries are claimed with a lease, so several servers on one database never send the same delivery, and
  a stopped server's deliveries go out once the lease runs out (M89).
- A draft started with a personal invitation link and finished without the `X-Kvesto-Invite` header marks the
  invitation completed, so the response rate is right and reminders stop (M89).
- Changing a review's status, assignee, tags or notes no longer overwrites an approval decision made at the same
  moment (M89).
- `reencrypt` also moves the revisions of edited answers to the current key, and reads the rows a page at a time
  (M89).
- `resetIf` and `defaultExpr` also work for questions inside repeating panels, per item (M89).
- Two Postgres servers starting at once no longer fail on "schema drizzle already exists" (a migration lock, whose
  connection is discarded if unlocking fails), and errors of the pools Kvesto creates are logged instead of
  crashing the process (M89).
- `quota-check` and `choice-sources` have a body limit, and `GET /reports/shared` a rate-limit budget (M89).
- Deleting a survey also deletes its contact lists, contacts and invitations, on SQLite, Postgres and MySQL (M89).
- A respondent's file URL on another host is no longer signed again or counted as one of this server's files (M89).
- `?answer=question:true` and `:false` match boolean answers on SQLite too (M89).
- `migrateSurvey` refuses a `NaN`, zero, negative or fractional `schemaVersion` (M89).
- The editor shows translated grid column labels and validator messages instead of `[object Object]` (M89).
- Dashboard: a table header cell no longer carries both `text-end` and `text-start`; the dashboard app's survey page
  passes `api`, so test responses work there; each reminder control has its own label (M89).
- The recording question announces only start, stop and errors to screen readers; the running timer is no longer
  in the live region (M89).
- `@kvesto/intercept` works in sandboxed frames and with blocked storage, and `page()` and `identify()` cancel a
  survey waiting on `delaySeconds` (M89).
- `create-kvesto` no longer loses the quoting of `git commit -m` on Windows (M89).
- The R export reads its CSV with `fileEncoding = "UTF-8-BOM"`, so the first column's name no longer starts with the
  byte order mark (M89).
- MySQL: a webhook delivery's `payload` is `LONGTEXT`, so a large response no longer fails to log (migration
  `0001`) (M89).
- Disabling an account, changing its password or resetting it now also ends a session signed in during that same
  millisecond, which used to stay valid; the session the change itself starts still works (M85).
- Uploads in a media container that holds audio or video are accepted under either type: an `audio/mp4` (`.m4a`)
  file was refused because its bytes read as `video/mp4`. WebM and Ogg are now recognised from their bytes, so a file
  that only claims to be one of them is refused (M54).
- "New survey" in the self-hosted app gave every survey the id `customer-feedback`, so saving a second new survey
  overwrote the first one's draft. Each new survey now gets its own id (M86).
- The editor's and dashboard's light theme declares `color-scheme: only light`, so a browser's forced dark mode or a
  dark-mode extension no longer repaints it. ([bfb0c13])
- The Light / Dark / Auto choice in the editor and dashboard is saved in localStorage and restored on reload; the
  `theme` prop stays the default until a choice is made. The editor demo's page and header follow the editor's
  theme. ([bfb0c13])
- A timed survey no longer submits on its own after it is gone. `renderSurvey().destroy()` from `mountSurvey`,
  React's `<Survey>` and Vue's `<Survey>` and `useSurvey` stop the time limit of a model they made, and React's
  `useSurvey` of a model it replaces. New method: `SurveyModel.dispose()`, for models you make yourself.
- A second click, or the time running out, while the CAPTCHA challenge is being solved no longer submits twice:
  the survey is "submitting" from the start of the challenge. When the challenge fails, the time limit keeps running.
- OpenID Connect sign-in works with an issuer whose name ends in a slash (such as Auth0's); the ID token's issuer is
  compared with the configured one exactly.
- The sign-in flow cookie is no longer accepted as a session cookie (a 500); a session needs a user and a known role.
- A custom validator named like an `Object.prototype` method (`valueOf`, `constructor`…) is reported as unknown
  instead of making every submission fail.
- Files can't be uploaded to a survey that is closed or not open yet (403). `kvesto-server` deletes uploads no
  response refers to (after a day, checked hourly).
- Clearing the dashboard's token expiry field gives the server's default (90 days), not a token that never expires;
  only 0 means never.
- An XLIFF import with an invalid character reference (`&#99999999;`) reads it as U+FFFD instead of failing.
- Signed in behind a reverse proxy that ends HTTPS, saving and signing out are no longer refused as "Cross-site
  request refused". `kvesto-server` trusts the origin of `KVESTO_PUBLIC_URL`, and `oidcLogin` that of its
  `redirectUri` (M85, M86).
- Two requests at the same moment can no longer both complete a partial response (and send `response.completed`
  twice): the second gets 409. Simultaneous submissions can't go over `maxResponses` either. Custom repositories:
  `saveResponse` and `updateResponse` get a `maxResponses` option and `updateResponse` an `onlyIfPartial` one;
  throw the new `SurveyFullError` and `ResponseCompleteError` (M83).
- React's `useSurvey` disposes its model when the component unmounts, also working under StrictMode, so a timed
  quiz can't submit after it is gone (M83).
- Webhook retries left waiting by a restart no longer need a request to go out: `kvesto-server` looks every minute,
  and `createApp` takes `webhooks: { pollEverySeconds }` (M29).

### Security

- A token made in a workspace is refused on another workspace's members and invitations routes. Before, a workspace
  owner's token (and anyone can make a workspace) could list, add or change the members of any workspace (M89).
- Reading the audit log (`GET /audit`, `/audit.csv`) is for site administrators, like managing users: a role in a
  workspace, through a session or a token, no longer allows it, since the log covers every workspace (M89).
- OIDC sign-in no longer trusts an email the provider marks `email_verified: false` (or `"false"`): it is dropped
  from the claims and the session, so it can't accept an invitation or match `KVESTO_OIDC_ADMINS` or
  `KVESTO_OIDC_ALLOWED_DOMAINS`. `oidcLogin({ requireVerifiedEmail: true })` (`KVESTO_OIDC_REQUIRE_VERIFIED_EMAIL=on`)
  also drops an email that comes without the claim. A `role` hook no longer sees an unverified email (M89).
- Remote choice lists are fetched through the same pinned-DNS check as webhooks (no redirects), and an answer over
  2 MB is cut off while it is read, not after it is loaded (M89).
- Without `response:read-pii`, an `answer=` filter on a `pii` question is refused (403) instead of revealing the
  value through the match count (M89).
- A personal invitation link is used up when a draft is started with it, so finishing the draft without the
  `X-Kvesto-Invite` header no longer leaves the link open for a second response (M89).
- OpenID Connect sign-in refuses an ID token without a usable `sub`, instead of giving it the shared subject
  `"undefined"` (M89).
- The "Other" text of a choice question marked `pii` is masked along with its answer (M89).
- Markdown links: a control character or line break before the scheme (`"\u0001javascript:"`) no longer gets past
  the safe-link check (M89).
- `pattern` validators also refuse a repeated group with an optional part (`(?:a?a?)+`) and adjacent unbounded
  quantifiers that can match the same text (`\d*\d*x`), which take superlinear time (M89).
- A webhook's name can't resolve to a public address for the check and a private one for the request (DNS
  rebinding): deliveries are now sent with `node:https`, which checks the address it connects to. They no longer go
  through `globalThis.fetch`, so pass `webhooks: { fetch }` if you relied on a proxy set up there (M83).
- With encryption at rest, an answer stored by an earlier version that only looks encrypted (`kv:enc:1:…`) no
  longer breaks reading the survey's responses, or `reencrypt`. A `pii` value that can't be opened is still an
  error (M83).
- Built editor and dashboard apps no longer contain `VITE_KVESTO_API_KEY`: anyone who opened a deployed build could
  read the admin key. The key now works in `vite dev` only. A privately hosted build that relied on it needs the
  server's own app at `/app` instead (M83).
- With `releaseScores: "manual"`, an unreleased quiz score is no longer sent back to the respondent: replies to
  submitting, completing a partial response and `/mine` carry `meta.quiz: { released: false }` until an admin
  releases it. `GET /surveys/{id}` also leaves the quiz answer keys out for callers who can't `survey:write`, unless
  an expression uses `score()` or `maxScore()` (M83).
- The webhook URL guard reads IPv6 addresses as bytes, so an IPv4 address written inside one in hex (the URL parser
  turns `[::ffff:169.254.169.254]` into `[::ffff:a9fe:a9fe]`), compatible, NAT64 or 6to4 is checked like the IPv4
  address it carries.
- File and signature answers must link to http(s), a `data:` URL or a relative address; a `javascript:` link (also
  one hidden with tabs, line breaks or control characters) is refused, and the dashboard shows any other stored link
  as plain text. New export: `isFileUrl`.
- Answers can't contain strings starting with `kv:enc:1:` (400). With encryption at rest, one such answer made
  every read of the survey's responses fail.
- Survey variables are worked out once per evaluation. A few levels of variables referring to each other twice
  could take seconds on every submit.
- `pattern` validators refuse a group with alternatives repeated a varying number of times, such as `(a|b)+` (use a
  character class), and are tested only on answers up to 2000 characters; a longer answer fails with a length
  message.
- The 1 MB JSON body limit also covers `POST …/mine`, `…/forget` and `/tokens`.
- A failing webhook delivery run (say the database is down) is logged instead of crashing the process, and
  deliveries left waiting by a process that stopped go out on the next request (at most one check a minute). New
  method: `WebhookDispatcher.poll()`.

### Docs

- `docs/audit-fix-plan.md` lists the fixes for the checked findings of the code audit, in phases, with the model and
  effort each step needs (M89).
- The README's status and the package list at the top of the changelog are current (M89).
- The quiz guide says who can see scores and answer keys, and that time limits are a guide, not a control (M83).
- The server, dashboard and self-hosting docs say that a page on another origin can't use the sign-in session and
  needs a token (M83).
- A documentation site on GitHub Pages (`apps/docs`, SvelteKit and Tailwind) at `/kvesto`, with the editor demo at
  `/kvesto/demo`. It renders `docs/guide/*.md` and the editor, dashboard and server READMEs. The long README
  sections (survey JSON, embedding, results, server) move to `docs/guide`. ([134d5b7])
- The docs header links to the Kvesto page on pavlovt.github.io. ([a9941bc], [98a008a])
- AGENTS.md says new app styling is Tailwind, and ROADMAP.md adds Phase 17 (M80 to M82). ([de5311d])
- ROADMAP.md adds Phase 19 with M84, the BraceML 0.5 upgrade and its follow-ups.
- ROADMAP.md gets one build order for every open milestone, starting with the basics other survey tools have, and
  adds Phase 20: users and workspaces (M85) and a self-hosted app with a container image (M86). Phase 21 adds M87,
  a trigger action that calls a function registered by the host page, in place of code inside survey documents.
- Getting started puts embedding right after Install, starting with the hosted embed script; Architecture and
  Storage move to the end.
- The docs site has a `sitemap.xml`, a canonical link on every page and a description taken from each page's first paragraph, so search engines index it. Every package's `homepage` is the docs site.

### Tests

- End-to-end tests check that the editor's and dashboard's CSS changes nothing outside them, and that a host's
  Preflight or element reset doesn't override their utilities. ([20d0054], [2823611])
- The API token test no longer fails at random: it split the token on `_` to find the secret, which is base64url
  and may contain `_` itself.
- Tests for the editor's quotas, versions, choice scores and conditions, shared lists, host actions and table layout
  preview, and for the dashboard's test-response controls and review filter. The table layout was already previewed:
  the editor's preview is the real renderer, and a test now says so.
- Tests for the `unknown-action` lint (core, CLI and the editor's Issues tab), image sizes from PNG, JPEG, GIF, WebP
  and BMP headers, recording lengths in each container, quiz rescoring after an edit, and the approval steps editor.

### Infrastructure

- The Docker workflow scans the image with Trivy (a fixable high or critical vulnerability fails the run), and on a
  version tag pushes it to `ghcr.io/pavlovt/kvesto` with provenance and an SBOM and signs it with cosign (M86).

- `scripts/svelte-check-braceml.mjs` links `node_modules` with a junction instead of a directory symlink, so
  `pnpm typecheck` runs on Windows without Developer Mode (M84).

## [0.3.0] - 2026-11-27

### Added

- Expressions (M11): `{ "expr": "{age} >= 18 and {role} = 'dev'" }` conditions, a safe parser and evaluator with
  built-in functions, and custom functions through `createSurvey({ functions })` and `createApp({ functions })`.
  The editor's logic builder can write expressions. ([97d572f])
- Answer piping (M12): `{questionId}` placeholders in titles, descriptions, choice labels and the new
  `completedText`, rendered as text; `{{` escapes a brace. The editor can insert an earlier answer into a title. ([c3a48db])
- Calculated values (M13): survey `variables`, a read-only `computed` question the server recalculates,
  `expression` validators, and value rules on every question: `defaultValue`, `defaultExpr`, `readOnly`,
  `enableIf` and `resetIf`. Numeric text now compares as numbers in expressions. ([ce76e3c])
- Triggers (M14): survey `triggers` that set or copy a value, skip to a page or submit when a condition becomes
  true, with an editor for them in the survey settings. ([3521289])
- Custom question types (M15): `registerQuestionType` with a schema, validation, a renderer, a dashboard summary
  and editor defaults; `x-*` types in surveys, `createApp({ questionTypes })` on the server. ([eb2284c])
- Content blocks and images (M16): `content` elements with a safe Markdown subset and answer placeholders (raw
  `html` only through a host `sanitizeHtml`), and `image` elements, both with `visibleIf` and in the editor palette. ([1af4c1e])
- Input question types (M17): `multi-text`, `slider`, `tags` (searchable, optional own entries) and `image-choice`,
  plus `searchable` dropdowns, with validation, rendering, summaries and editor support. ([7688758])
- Signature (M18): a `signature` question drawn on a canvas and uploaded as a PNG through the file path, with
  dashboard thumbnails for image uploads. ([037c1b7])
- One question at a time (M19): `settings.layout: "question"` (or the `layout` render option) with a progress bar,
  Enter to continue, number keys and auto-advance; `nextStep` / `prevStep` on the model; a preview toggle in the
  editor. `mountSurvey` now passes every render option on (it used to drop all but `labels`). ([f4e73d9])
- Localization (M20): per-locale display text with `defaultLocale` and `locales`, a `locale` option on the runner and
  dashboard, built-in labels and validation messages in 12 languages, server messages from `Accept-Language`, and an
  editor Translations tab with CSV, XLIFF and JSON import and export and AI drafts through a `translate` hook. ([1389c29])
- Partial responses and resume (M21): `saveProgress` / `loadProgress` on storage adapters, `createSurvey({ resume })`,
  partial responses on the server with a hashed resume token (`PATCH` and `POST …/resume`), lists that leave partials
  out unless asked, and completion and drop-off in the dashboard. Database migration `0002_partial_responses`. ([e422d43])
- Hidden fields (M22): `hiddenFields` filled from the `hidden` option or (opt-in) URL parameters, usable in conditions,
  expressions and piping, stored in `meta.hidden`, validated with on the server, and filterable by API and dashboard. ([d082ffe])
- Themes (M23): the runner's stylesheet on CSS variables with light, dark, auto, compact and contrast presets, a
  `theme` option and `settings.theme`, an editor Theme tab with CSS and JSON export, and light, dark and auto looks
  for the editor and the dashboard themselves. ([cb7f7ff])
- Quiz mode and scoring (M24): `correctAnswer`, `points`, partial credit and penalties, choice scores, `score()` in
  expressions, `settings.quiz` (pass mark, correct answers and feedback, manual release, time limits per survey or
  page), a server that recalculates scores, a release route, and score statistics in the dashboard. ([5ffc90c])
- Accessibility audit (M25): axe-core checks on every question type and every editor tab, an error summary with links,
  errors tied to their inputs, `autocomplete` on text questions, a typed signature, announced ranking moves, 24-pixel
  targets, `lang` on the survey, and ACCESSIBILITY.md with the keyboard map and a conformance report. ([08cf631])
- Framework wrappers (M26): a `<kvesto-survey>` custom element (`defineSurveyElement`), and new `@kvesto/react` and
  `@kvesto/vue` packages with a `<Survey>` component and a `useSurvey` hook or composable, in the release workflow. ([e1c8531])
- Dashboard table view and filters (M27): a sortable, paged table of responses with flattened columns, filters by
  date, answer, hidden field and status that also apply to the summaries, `filterResponses` / `responseColumns` /
  `responseRow` in core, and cursor paging with date and answer filters on the server. ([912e1f9])
- Export (M28): `responsesToCsv` in core, `GET /surveys/{id}/responses.csv`, a new `@kvesto/export` package with a
  dependency-free Excel writer, CSV, Excel and Print buttons and a printable single response in the dashboard, and
  print styles for surveys. Cells that would run as spreadsheet formulas are defused. ([9d7dcdf])
- Webhooks (M29): per-survey webhooks for `response.completed` and `response.updated`, signed with HMAC-SHA256
  (`verifyWebhook`), retried with backoff, with a delivery log, an `onResponse` hook, the `webhook:manage` action,
  and `guardOutboundUrl` against server-side request forgery. Database migration `0003_webhooks`. ([1cf9e97])
- Hosted embeds (M30): a survey page at `/s/{id}` under a strict CSP, an embed script with inline (self-sizing),
  popup and slide-in modes, link and embed snippets in the editor, and a Playwright test that embeds and completes a
  survey from another origin. ([3e57e74])
- JSON Schema interop: `answersJsonSchema(survey)` for checking answers outside Kvesto, and `surveyFromJsonSchema(schema)` to start a survey from an existing schema (M31). ([8c63eba])
- Survey availability: `settings.opensAt`, `closesAt`, `maxResponses`, `oneResponsePer`, `requireRespondent`, `anonymous` and `closedMessage`, shown by the runner and enforced by the server, with `identifyRespondent` and hashed respondent keys (M32). ([c62599b])
- Security baseline: `SECURITY.md`, a threat model, CodeQL, OpenSSF Scorecard, Dependabot, `pnpm audit --prod` in CI, and GitHub Actions pinned to commit SHAs with least-privilege permissions (M33). ([8ef1db1])
- Hardened HTTP defaults: secure headers and request ids on every response, errors without internals, CORS split into respondent routes (`cors`, default `*`) and admin routes (`adminCors`, default none), body size limits, and `SURVEY_LIMITS` / `ANSWER_LIMITS` enforced by the schema and checked before parsing (M34). **Breaking:** browsers on other origins need `adminCors` to call the admin routes, and documents over the limits are refused. ([783959a])
- Rate limiting and spam protection: `createApp({ rateLimit })` with per-address budgets, 429 and `Retry-After`, a pluggable store and trusted-proxy handling; `settings.antiSpam` with a honeypot, a minimum time to complete (signed start token), CAPTCHA verification (`verifyChallenge`, Turnstile, hCaptcha and reCAPTCHA helpers) and duplicate detection (M35). ([5cbda58])
- Upload hardening: real file types read from the bytes (disguised files and polyglots refused), safe file names, SVG/HTML/XML never inline, survey and response quotas, `app.uploads.sweep()` for unused uploads, a `scanFile` hook, and optional expiring signed file URLs (M36). ([0a7ed7b])
- Privacy controls: `pii` questions masked in lists, exports and webhooks without the new `response:read-pii` action; consent checkboxes (`consent: true`, an editor preset) with the text and time recorded; stricter `settings.anonymous` with `anonymousHidden`; `settings.retentionDays` with `app.privacy.purge()`; `DELETE /surveys/{id}/responses/{responseId}` (`response:delete`); respondents download or delete their own response with its token, which every response now returns (M37). Custom `authorize` functions must handle the new actions. ([1dce4b5])
- Encryption at rest: `drizzleRepository(db, { encryption })` stores `pii` answers and uploaded files encrypted with AES-256-GCM under key ids, with rotation through `repository.reencrypt()` / `kvesto-server reencrypt` and keys from `KVESTO_ENCRYPTION_KEYS` (M38). ([f60932e])
- Roles and scoped tokens: `ROLE_ACTIONS` (owner, editor, analyst, viewer), hashed and expiring API tokens with optional survey scopes (`POST/GET /tokens`, `DELETE /tokens/{id}`, `tokenAuth`), an OpenID Connect sign-in (`oidcLogin`) with signed session cookies and CSRF checks on cookie writes, and `anyAuthorize` to combine them (M39). New `token:manage` action. ([9a340b2])
- Audit log: one hash-chained entry per admin request (actor, action, survey, status, address, request id), `GET /audit` and `GET /audit.csv` (`audit:read`), an `onAudit` hook, `setActor` for custom `authorize` functions, and `app.audit.verify()` to detect tampering (M40). ([20665cb])
- Security test suite: fast-check fuzzing of the survey schema, expressions and condition logic with fixed time budgets, an XSS corpus through every render path, an OWASP ZAP baseline scan in CI, and a release checklist in `SECURITY.md`. Pattern validators now refuse nested repetition and backreferences (`regexRisk`), which could take exponential time (M41). ([efebf4d])
- Admin UI for the server features above: the editor sets `antiSpam`, `retentionDays` and `anonymousHidden` in the survey settings; the dashboard, given `api` (the `httpStorage` options), manages API tokens, shows the audit log with filters, paging and a CSV download, deletes a response, and marks answers masked as `[redacted]`. ([d6bf6c8])

### Breaking changes

- Browsers on other origins need `adminCors` to call the admin routes, and survey and answer documents over
  `SURVEY_LIMITS` / `ANSWER_LIMITS` are refused (M34). ([783959a])
- Custom `authorize` functions must handle the new `response:read-pii` and `response:delete` actions (M37), and
  `token:manage` (M39). ([1dce4b5], [9a340b2])
- Pattern validators with nested repetition or backreferences are refused (`regexRisk`) (M41). ([efebf4d])

### Fixed

- The Svelte extension no longer reports false errors on BraceML templates. ([92f57be])

### Infrastructure

- The release workflow creates the git tag and the GitHub release, and can be run by hand. ([588ab38])
- CI gives the demo apps their own package names, and the GitHub actions move to their Node 24 majors.
  ([db31884], [afc6626])
- `@kvesto/react`, `@kvesto/vue` and `@kvesto/export` are added to the release workflow. ([e1c8531], [9d7dcdf])

### Docs

- ROADMAP.md: M33 to M73, starting with a security and privacy phase, and a competitive review of survey tools
  with M74 to M79. ([bd054d4], [46d8362], [d9c9cac])

## [0.2.0] - 2026-11-27

Milestones M1 to M10. The survey format keeps `schemaVersion` 1: every change is additive, so 0.1 surveys still load.

### Added

- A published JSON Schema for survey files, `surveyJsonSchema()` and `@kvesto/schema/survey.schema.json`; surveys
  may carry a `$schema` link (M1). ([cdafff3])
- `allQuestions`, `pageQuestions`, `walkElements` and `findElement` in `@kvesto/schema` to walk nested elements, and
  `DisplayTextSchema` for every human-readable string (M1). ([cdafff3])
- Server access control: `createApp({ authorize })` is asked before every API action and can allow, refuse with 403
  or send its own Response; `apiKeyAuth({ keys, publicActions })` keeps respondent actions public and requires a
  Bearer key for the rest; `openAccess` allows all. `kvesto-server` reads `KVESTO_API_KEYS` (M2). ([4093a26])
- Validation rules on every question: pattern, length, range, count, email, url and custom validators, each with an
  optional message. Custom validators are registered with `createSurvey({ validators })` and
  `createApp({ validators })` (M3). ([2dd8746])
- Panels that group questions and panels under an optional title and description, with `visibleIf`, shown as nested
  fieldsets and as group headings in the dashboard (M4). ([6994751])
- Repeating panels, where respondents add items (`repeat { min, max, addLabel, removeLabel, itemTitle }`). Conditions
  inside an item use `scope: "item"`, and `SurveyModel` gains `addItem`, `removeItem`, `setItemValue` and
  `getItems` (M5). ([2e07b34])
- Grid questions: rows with typed cells (text, number, dropdown, yes/no), each column with its own `required` and
  validators, with per-row and per-column summaries (M6). ([2110fb2])
- Editor: undo and redo for every edit, backed by a headless `SurveyDocument` model, with Ctrl/Cmd+Z and
  Shift+Z (M7). ([5035780])
- Editor: a Design tab with an outline, a preview that selects on click, and a property panel for every question
  type; the JSON view stays as a second tab (M8). ([4967148])
- Editor: drag and drop in the outline, from the palette too, with a full keyboard mode and screen reader
  announcements; every drop is one undo step (M9). ([d97e0c1])
- Editor: a visual logic builder for `visibleIf` and `requiredIf`, which only offers questions a condition may use and
  shows each condition in plain words (M10). ([b761c37])
- Dashboard: results for panels, repeating panels and grids. ([6994751], [2e07b34], [2110fb2])

### Changed

- Without `authorize`, the server warns at startup (M2). ([4093a26])

### Docs

- ROADMAP.md, a feature roadmap of small, independently shippable milestones. ([15e9db8])
- CHANGELOG.md. ([6c8472e])

## [0.1.2] - 2026-11-26

The first working release.

### Added

- `@kvesto/editor` and `@kvesto/dashboard`: Svelte 5 component packages built with svelte-package (BraceML compiled
  to plain Svelte first), plus a standalone bundle with `mountEditor` / `mountDashboard` for apps without a Svelte
  compiler. The SvelteKit apps are now demos that use the packages. ([b7427b0])

## 0.1.1 - 2026-11-26

### Fixed

- Every published package builds on `prepack`. The first manual publish ran without a build, so the 0.1.0 tarballs
  had no `dist` folder. ([9244dd4])

## 0.1.0 - 2026-11-26

The first version on npm: `kvesto`, `@kvesto/core`, `@kvesto/schema` and `@kvesto/server`. Its tarballs have no
`dist` folder, so it doesn't work; use 0.1.1 or later.

### Added

- `@kvesto/schema`: versioned survey JSON as shared Zod schemas, and `migrateSurvey`. ([c6c46f1])
- `@kvesto/core`: a backend-free survey runtime, a DOM renderer, a `SurveyStorage` interface with memory,
  localStorage and HTTP adapters, and response summaries. ([c6c46f1])
- `@kvesto/server`: a Hono and Drizzle (SQLite) REST API with OpenAPI 3.1 docs (Scalar at `/docs`). ([c6c46f1])
- Matrix, ranking and file question types, and `visibleIf` / `requiredIf` on questions and `visibleIf` on pages as a
  JSON condition tree (no eval) that may only reference earlier questions. ([25cb11d])
- File uploads through an optional `SurveyStorage.uploadFile` (data URL fallback), and `POST`/`GET
  /surveys/{id}/files` on the server with type and size limits. ([25cb11d])
- `validateAnswers` in core, and logic-aware response validation on the server. ([25cb11d])
- The unscoped `kvesto` package, which re-exports the core and ships a `<script>` bundle (`window.Kvesto`).
  ([0858324])
- SvelteKit editor and dashboard apps with BraceML templates: an editor palette and starter survey, and dashboard
  views for matrix, ranking and file answers. ([c6c46f1], [25cb11d])

### Fixed

- `@kvesto/server` no longer crashes when `@kvesto/schema` is imported first (Zod 4 with `.openapi`). ([0858324])

### Infrastructure

- CI, and a tag-triggered release workflow with npm trusted publishing (OIDC, provenance), RELEASING.md and release
  scripts. ([c6c46f1], [0858324])

### Docs

- A README with a banner (`docs/assets/kvesto-banner.svg`), and AGENTS.md. ([c6c46f1], [0fd13a0])

[0.7.0-rc.1]: https://github.com/pavlovt/kvesto/compare/v0.6.0...v0.7.0-rc.1
[0.6.0]: https://github.com/pavlovt/kvesto/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/pavlovt/kvesto/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/pavlovt/kvesto/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/pavlovt/kvesto/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/pavlovt/kvesto/compare/v0.1.2...v0.2.0
[0.1.2]: https://github.com/pavlovt/kvesto/releases/tag/v0.1.2

[20d0054]: https://github.com/pavlovt/kvesto/commit/20d0054
[2823611]: https://github.com/pavlovt/kvesto/commit/2823611
[7f58412]: https://github.com/pavlovt/kvesto/commit/7f58412
[de5311d]: https://github.com/pavlovt/kvesto/commit/de5311d
[bfb0c13]: https://github.com/pavlovt/kvesto/commit/bfb0c13
[134d5b7]: https://github.com/pavlovt/kvesto/commit/134d5b7
[a9941bc]: https://github.com/pavlovt/kvesto/commit/a9941bc
[98a008a]: https://github.com/pavlovt/kvesto/commit/98a008a
[97d572f]: https://github.com/pavlovt/kvesto/commit/97d572f
[c3a48db]: https://github.com/pavlovt/kvesto/commit/c3a48db
[ce76e3c]: https://github.com/pavlovt/kvesto/commit/ce76e3c
[3521289]: https://github.com/pavlovt/kvesto/commit/3521289
[eb2284c]: https://github.com/pavlovt/kvesto/commit/eb2284c
[1af4c1e]: https://github.com/pavlovt/kvesto/commit/1af4c1e
[7688758]: https://github.com/pavlovt/kvesto/commit/7688758
[037c1b7]: https://github.com/pavlovt/kvesto/commit/037c1b7
[f4e73d9]: https://github.com/pavlovt/kvesto/commit/f4e73d9
[1389c29]: https://github.com/pavlovt/kvesto/commit/1389c29
[e422d43]: https://github.com/pavlovt/kvesto/commit/e422d43
[d082ffe]: https://github.com/pavlovt/kvesto/commit/d082ffe
[cb7f7ff]: https://github.com/pavlovt/kvesto/commit/cb7f7ff
[5ffc90c]: https://github.com/pavlovt/kvesto/commit/5ffc90c
[08cf631]: https://github.com/pavlovt/kvesto/commit/08cf631
[e1c8531]: https://github.com/pavlovt/kvesto/commit/e1c8531
[912e1f9]: https://github.com/pavlovt/kvesto/commit/912e1f9
[9d7dcdf]: https://github.com/pavlovt/kvesto/commit/9d7dcdf
[1cf9e97]: https://github.com/pavlovt/kvesto/commit/1cf9e97
[3e57e74]: https://github.com/pavlovt/kvesto/commit/3e57e74
[8c63eba]: https://github.com/pavlovt/kvesto/commit/8c63eba
[c62599b]: https://github.com/pavlovt/kvesto/commit/c62599b
[8ef1db1]: https://github.com/pavlovt/kvesto/commit/8ef1db1
[783959a]: https://github.com/pavlovt/kvesto/commit/783959a
[5cbda58]: https://github.com/pavlovt/kvesto/commit/5cbda58
[0a7ed7b]: https://github.com/pavlovt/kvesto/commit/0a7ed7b
[1dce4b5]: https://github.com/pavlovt/kvesto/commit/1dce4b5
[f60932e]: https://github.com/pavlovt/kvesto/commit/f60932e
[9a340b2]: https://github.com/pavlovt/kvesto/commit/9a340b2
[20665cb]: https://github.com/pavlovt/kvesto/commit/20665cb
[efebf4d]: https://github.com/pavlovt/kvesto/commit/efebf4d
[d6bf6c8]: https://github.com/pavlovt/kvesto/commit/d6bf6c8
[92f57be]: https://github.com/pavlovt/kvesto/commit/92f57be
[588ab38]: https://github.com/pavlovt/kvesto/commit/588ab38
[db31884]: https://github.com/pavlovt/kvesto/commit/db31884
[afc6626]: https://github.com/pavlovt/kvesto/commit/afc6626
[bd054d4]: https://github.com/pavlovt/kvesto/commit/bd054d4
[46d8362]: https://github.com/pavlovt/kvesto/commit/46d8362
[d9c9cac]: https://github.com/pavlovt/kvesto/commit/d9c9cac
[cdafff3]: https://github.com/pavlovt/kvesto/commit/cdafff3
[4093a26]: https://github.com/pavlovt/kvesto/commit/4093a26
[2dd8746]: https://github.com/pavlovt/kvesto/commit/2dd8746
[6994751]: https://github.com/pavlovt/kvesto/commit/6994751
[2e07b34]: https://github.com/pavlovt/kvesto/commit/2e07b34
[2110fb2]: https://github.com/pavlovt/kvesto/commit/2110fb2
[5035780]: https://github.com/pavlovt/kvesto/commit/5035780
[4967148]: https://github.com/pavlovt/kvesto/commit/4967148
[d97e0c1]: https://github.com/pavlovt/kvesto/commit/d97e0c1
[b761c37]: https://github.com/pavlovt/kvesto/commit/b761c37
[15e9db8]: https://github.com/pavlovt/kvesto/commit/15e9db8
[6c8472e]: https://github.com/pavlovt/kvesto/commit/6c8472e
[b7427b0]: https://github.com/pavlovt/kvesto/commit/b7427b0
[9244dd4]: https://github.com/pavlovt/kvesto/commit/9244dd4
[c6c46f1]: https://github.com/pavlovt/kvesto/commit/c6c46f1
[25cb11d]: https://github.com/pavlovt/kvesto/commit/25cb11d
[0858324]: https://github.com/pavlovt/kvesto/commit/0858324
[0fd13a0]: https://github.com/pavlovt/kvesto/commit/0fd13a0
[0b17aac]: https://github.com/pavlovt/kvesto/commit/0b17aac
[5cb01b3]: https://github.com/pavlovt/kvesto/commit/5cb01b3
[6a003a8]: https://github.com/pavlovt/kvesto/commit/6a003a8
[9dcd3fe]: https://github.com/pavlovt/kvesto/commit/9dcd3fe
[b99e66f]: https://github.com/pavlovt/kvesto/commit/b99e66f
[bdffcc1]: https://github.com/pavlovt/kvesto/commit/bdffcc1
[d96c172]: https://github.com/pavlovt/kvesto/commit/d96c172
[dfd1e02]: https://github.com/pavlovt/kvesto/commit/dfd1e02
[f4b8db8]: https://github.com/pavlovt/kvesto/commit/f4b8db8
