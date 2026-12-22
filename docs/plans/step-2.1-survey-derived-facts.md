# Step 2.1 · What a file and a repeating panel are is read from the survey (plan)

Plan for step 2.1 of [audit-fix-plan-2026-12-20.md](../audit-fix-plan-2026-12-20.md) (audit S7a, S15 and the
defects marked N in that row; [audit-2026-12-20.md](../audit-2026-12-20.md) section 1, findings 7 and 15). Written
at `main` after step 3.23. Nothing here is code yet: the plan is to be approved first, and each step below names
its model. Line numbers are those of the tree the plan was written on.

## The problem

Three places decide what a stored value is by looking at the value, and one more decides which files to delete:

| Where | The guess | What goes wrong |
| --- | --- | --- |
| `core/src/privacy.ts:27` (`maskAnswers`) | a list of objects is a repeating panel's items, unless an item has a `url` key (then it is "files") | A repeating panel with a question whose id is `url` is never entered: every `pii` answer in it is shown unmasked (API, exports, webhooks, mail, the integrations relay) (S7a) |
| `server/src/encryption.ts:116` (`mapAnswerValues`) | the same | The same panel's `pii` answers are stored in the clear, and `reencrypt` leaves them so (S7a) |
| `server/src/context.ts:80-136` (`resignFiles`, `answerFileBytes`, `fileIdsIn`) | any object with a string `url`, anywhere in the answers, is a file | A text question `url` in a repeating panel, a multi-text field `url`, or a custom type's answer `{ "url": … }` holding `/surveys/S/files/F` makes the server delete file `F` when that response is deleted, forgotten or purged (N) |
| `context.ts:138` (`deleteWithFiles`) | a file named by the deleted response is that response's | A respondent names another respondent's file in their own file answer, calls `/forget`, and the other's file is gone (S15) |
| `schema/src/limits.ts:165` (`answerLimitIssues`) | the same `url` test picks the limit | A list of objects with a `url` key gets the limit of 2,000 values, not 500 items (run on the built package: 600 items with `url` pass, 600 without are refused) |
| `schema/src/schemas.ts:2325` and `:2290` (`AnswerValueSchema`, `ItemAnswerValueSchema`) | `z.array(FileAnswerSchema)` is tried before the repeating panel, and `z.object` drops unknown keys | Items of a repeating panel whose questions are `name`, `type`, `size`, `url` and others lose the others when the request is parsed (run: `{ name, type, size, url, ssn }` comes back without `ssn`). Data loss, not a leak. **Not fixed in this step by default**: see "Needs the owner" |

Not guesses, and left as they are: `openAnswers` and the first half of `rekeyAnswers` (they open any sealed string
wherever it is, on purpose), `sealedLookingPath` in `app.ts` (refuses the prefix anywhere, on purpose), `scalars` in
`core/src/logic.ts:26` (a list of objects compares by `name` in a condition: logic only), and
`payments/src/answered.ts` with its copy in scheduling (already walks by the survey; replacing it with the new
helper is a follow-up, not this step).

## Rules this keeps

- No stored-data change, no migration, no change to the REST routes or to `/openapi.json`.
- Core stays backend-free: the new module is pure functions over a survey and answers.
- Both repositories change together, the new store method gets a test in `test/repository.test.ts`, and the MySQL
  snapshot is updated on purpose with its diff read (AGENTS.md).
- Every sub-step starts with a test that fails on today's code. CHANGELOG lines under `## Unreleased` with M93;
  no version bump (the fix plan's intro).

## The design

### 1. `AnswerFacts`: what the survey says about its answers (new, `core/src/answer-facts.ts`)

```ts
export interface AnswerFacts {
  /** Keys a question's answer is stored under: every question id, and `otherKey(id)` where the question has `other`. */
  readonly questions: ReadonlySet<string>;
  /** Ids of the repeating panels (`panel.repeat`), at any depth. Their answer is a list of items. */
  readonly repeats: ReadonlySet<string>;
  /** Ids of the questions answered with uploaded files (`isFileLike`: file, signature, recording). */
  readonly files: ReadonlySet<string>;
}
export function answerFacts(survey: Survey | null | undefined): AnswerFacts;   // null: three empty sets
```

Built with one `walkElements`: `isQuestion(el)` adds to `questions` (and `otherKey` when `other`),
`isRepeatingPanel(el)` to `repeats`, `isFileLike(el)` to `files`. Plain panels and display elements are in none.
The sets are flat, not a tree: element ids are unique in a survey (`Duplicate element id`, `schemas.ts:1737`), so a
key names one element wherever it is found. "Image upload" is the `file` question with image types; a custom type
(`x-…`) can't upload (the upload route refuses a question that is not `isFileLike`), so it never holds a file.

A key in stored answers is then one of four things, and nothing else is asked of the value:

| The key is | It holds | Read as |
| --- | --- | --- |
| in `repeats` | a list of items | each item that is a record is walked the same way |
| in `files` | a list of file answers | each record with a string `url` is a file |
| in `questions` (and not `files`) | one answer | a leaf: never entered, whatever its shape |
| none of these | something an older version of the survey stored | "unknown": see below |

Two walkers in the same module, exported from `core/src/index.ts` with `answerFacts`:

```ts
/** `fn` on the values under `ids`, at the top and in the items of repeating panels. */
export function mapAnswersAt(answers, ids: ReadonlySet<string>, facts: AnswerFacts,
  fn: (value: unknown) => unknown, unknown: "deep" | "keep"): Record<string, unknown>;
/** `fn` on every file answer (a record with a string `url` under a file question). */
export function mapFileAnswers(answers, facts: AnswerFacts,
  fn: (file: Record<string, unknown> & { url: string }) => unknown): Record<string, unknown>;
/** The `url` of every file answer. */
export function fileUrlsIn(answers, facts: AnswerFacts): string[];
```

`mapAnswersAt`, for each entry `[k, v]` of a record (the answers, or an item):

1. `ids.has(k)`: `v` when it is `undefined` or `null`, else `fn(v)`.
2. `facts.repeats.has(k)`: when `v` is an array, each item that is a record is walked by these same rules; other
   items and a non-array stay.
3. `facts.questions.has(k)`: stays.
4. otherwise (unknown): with `"keep"` it stays. With `"deep"` it is walked to any depth: in every record, a key in
   `ids` gets `fn`, every other value is walked on.

`mapFileAnswers`, for each entry: `files.has(k)` and an array: `fn` on each record with a string `url`;
`repeats.has(k)`: as rule 2; `questions.has(k)`: stays; unknown: today's walk (any record with a string `url`, at
any depth, is a file and is not entered; other records and arrays are walked).

Build records with `Object.fromEntries`, as today (it keeps a `__proto__` key as an own property, S26). No
`"url" in` test remains outside the unknown rule of `mapFileAnswers`.

### 2. Old and unknown surveys

The facts come from the survey `repo.loadSurvey(id)` returns (the published version, or the draft before the first
publish): the same survey `piiQuestions` and `sealedQuestions` already use, and the one answers are checked
against when they arrive. A stored response is **not** read under its own `surveyVersion`, for three reasons: the
column is null before the first publish (and that draft is edited in place, with no copy kept), `updateResponse`
does not set it (a draft saved under version 3 and completed under version 5 says 3), and reading by version is
the subject of step 2.2. Step 2.2 can add a union of the facts of every published version on top of this: the
three sets union cleanly.

What a response stored under an older version meets is the "unknown" row. A new submission can't make one: the
server refuses keys the survey doesn't have, at the top and in every item (`validateAnswers`, `strict`). So the
unknown rule only ever reads what an earlier version of the survey accepted, and each use picks its safe side:

| Use | Unknown keys | Why |
| --- | --- | --- |
| Masking (`"deep"`) | every nested key that is a `pii` id is masked | Fails closed: a repeating panel that was removed, or is a plain panel now, still has its `pii` answers masked. Masking too much only shows `[redacted]` |
| Sealing and `reencrypt` (`"keep"`) | left alone | Sealing by a guess can seal a file's `url` or `name` (a `pii` question may be called `name`), and the unused-upload sweep finds a file by its id in the stored text: a sealed URL would get a live file deleted. What was sealed when stored still opens and still moves to the new key (`openAnswers` and `rekeyAnswers` walk everything) |
| Files | today's shape walk | So the files of a question that was removed are still deleted with their response and still signed for an admin. Safe because of the reference check below: a file is never deleted while another response mentions it |

Left open, and the same hole as S7d (an editor who can remove `pii` can also do this), so it goes to step 2.2: an
id that was a repeating panel and is now a *question* is a leaf, so old items under it are not entered.

### 3. Files: named by the survey, deleted only when nobody else mentions them

In `context.ts`:

- `resignFiles(response, origin, facts)`: `mapFileAnswers` with the strict `ownFile`.
- `answerFileBytes(survey, answers, origin)` and `overResponseQuota(survey, answers, origin)`: over `fileUrlsIn`;
  a `data:` URL counts only when it is a file answer.
- `fileIdsIn(surveyId, answers, facts)`: over `fileUrlsIn`.
- `deleteWithFiles(surveyId, deleted, survey?)`: loads the survey when it isn't given (the purge has it), takes the
  ids with `fileIdsIn`, and calls the new `repo.deleteUnreferencedFiles(surveyId, ids)` instead of `deleteFiles`.

New store method, in `SurveyRepository` (`repository.ts`) and in both implementations:

```ts
/** Delete those of these files of a survey whose id no response of the survey mentions. Returns how many. */
deleteUnreferencedFiles(surveyId: string, fileIds: string[]): Promise<number>;
```

It is `deleteOrphanFiles` with `inArray(files.id, …)` in place of the age: the same
`not exists (select 1 from responses where survey_id = files.survey_id and <answers mention files.id>)`
(`instr` on SQLite, `d.mentions` in `shared/`), the same `inStore` select and `dropObjects`. Take the `not exists`
fragment out into one constant per repository and use it in both methods. Ids go in chunks of 500 (a purge can
name thousands, and `IN` has a limit). `deleteFiles` stays in the interface (a public method, used by the tests),
with a comment that the app no longer calls it. The responses are deleted before the files are looked at, as
today, so "no response" means "no remaining response".

"Mentions" is the same test the sweep uses: the id appears in the stored answers text. File answers are never
sealed, so they are always found. It errs towards keeping: any response that contains the id, even as plain text,
keeps the file. Such a file goes when the last response that names it as a file goes, or with the sweep once no
response mentions it (`kvesto-server` sweeps hourly; an embedder sets `uploads.sweepEverySeconds`).

### 4. The host check, and step 3.23

Decision: **not tightened; made explicit, and the same for every deletion.** Today `ownFile(url, origin?)` is
strict when a request origin is passed and lets any host through when it is not, so "forget" and the admin's delete
are strict and the purge is loose. Split it:

- `ownFile(url, origin: string)`: strict, the origin required. A path, or an absolute URL on the request's origin
  or `publicUrl`'s. Used for signing and for the quota, which always have a request. This must stay strict: a
  signature added to a URL on another host would hand that host a working link.
- `namedFile(url)`: for deletion only. A path, or an http(s) URL on **any** host, whose path is
  `/surveys/S/files/F`. Used by `fileIdsIn`, so by forget, delete and purge alike; the two routes stop passing
  `originOfRequest(c)`.

Why not tighten: the host never protected a file from deletion, because a relative URL (`/surveys/S/files/F`)
always passed and names the same file. What protects it now is (a) only a file answer names a file, (b) the survey
id in the path must be the response's survey, (c) the `files` table decides what exists, and (d) the reference
check. Tightening would only bring back B13 (a file stored under an earlier host is missed). Loosening forget and
delete to match the purge fixes the same miss there: today a respondent's "forget" leaves their file behind when
its URL is on a host the server used before.

Both functions keep the `http`/`https` test for absolute URLs (a `data:` URL's "path" can end in
`/surveys/S/files/F`).

### 5. Masking and sealing

- `privacy.ts`: `maskAnswers(survey, answers, pii?, facts?)` and `maskResponse(survey, response, pii?, facts?)`.
  The new last parameter is optional (`facts ?? answerFacts(survey)`, worked out after the `pii.size` check), so
  no caller breaks. The body is `mapAnswersAt(answers, pii, facts, (v) => (v === "" ? v : MASKED), "deep")`.
  The three loops in `routes/results.ts` (lines 24, 86, 155) work the facts out once and pass them; the other
  callers (`responses.ts`, `review.ts`, `mail.ts`, `integrations`) keep the default.
- `encryption.ts`: `mapAnswerValues(answers, ids, fn, facts)` becomes a call to
  `mapAnswersAt(answers, ids, facts, fn, "keep")`; `rekeyAnswers(enc, answers, pii, facts)` passes them on.
  `openAnswers` does not change.
- `repository.ts` and `shared/repository.ts`: `sealedQuestions(surveyId)` returns `{ ids, facts }` from the one
  survey it loads (`answerFacts(survey)`), and its five users (`seal`, `opener`, `editAnswers`, and the two loops
  of `reencrypt`) pass `facts` along. File questions stay out of `ids`, as today.

### 6. The pre-check in `limits.ts`

`answerLimitIssues` runs before any survey is loaded, so it can't ask one. Drop the `url` test: a non-empty list
whose items are all objects is limited to `repeatItems` (500), whatever its keys. A list of files gets the same
limit, which is far above any real `maxFiles`. Update the comment on line 164.

## Files and functions

| File | Change |
| --- | --- |
| `packages/core/src/answer-facts.ts` (new) | `AnswerFacts`, `answerFacts`, `mapAnswersAt`, `mapFileAnswers`, `fileUrlsIn` |
| `packages/core/src/index.ts` | export them |
| `packages/core/src/privacy.ts` | `maskAnswers`, `maskResponse` (section 5) |
| `packages/schema/src/limits.ts` | `answerLimitIssues`, line 165 |
| `packages/server/src/encryption.ts` | `mapAnswerValues`, `rekeyAnswers` |
| `packages/server/src/repository.ts`, `shared/repository.ts` | `sealedQuestions` and its users; `deleteUnreferencedFiles`; the shared `not exists` fragment; the interface |
| `packages/server/src/context.ts` | `ownFile`, `namedFile`, `resignFiles`, `answerFileBytes`, `overResponseQuota`, `fileIdsIn`, `deleteWithFiles`; the comment above `ownFile` |
| `packages/server/src/app.ts` | the purge passes the survey it loaded (line 516) |
| `packages/server/src/routes/responses.ts` | lines 314 and 446 pass `survey`; 387 and 396 drop the origin; 514 passes facts |
| `packages/server/src/routes/results.ts` | lines 24, 86, 155: facts once per request, to `maskResponse` and `resignFiles` (`survey` can be null at 155: `answerFacts(null)`) |
| Tests | below |
| `CHANGELOG.md`, `SECURITY.md` or `docs/threat-model.md`, `docs/guide/survey-json.md:816` | the lines under "Order of work", step 7 |

## Tests

Each is written first and seen to fail on today's code. The exceptions are marked: "stays green" is an existing
test that must not break, and "guard" is a new test that passes today and pins behaviour the change could break.

**Core, `test/answer-facts.test.ts` (new) and `test/privacy.test.ts`**

1. `answerFacts`: questions, `other` keys, nested repeating panels, file, signature and recording; a plain panel
   and a content block are in no set; `null` gives empty sets.
2. The `url` case: a repeating panel `links` with a text question `url` and a `pii` question `ssn`;
   `{ links: [{ url: "x", ssn: "1" }] }` is masked to `ssn: "[redacted]"`, `url` untouched.
3. A repeating panel inside a repeating panel, the inner one with a `url` question: the inner `pii` answer is masked.
4. Guard: a `pii` file question is masked whole; a file question that is not `pii`, with a `pii` question called
   `name` elsewhere: the file's `name` stays.
5. Leaves are not entered: a matrix, a multi-text and a custom-type answer that hold a key equal to a `pii` id
   (the custom type's list of objects fails today; the other two are guards).
6. Older survey: answers hold `kids: [{ kidName }]`, the survey has no `kids` any more (and, second case, `kids` is
   a plain panel) while `kidName` is still `pii`: masked (the deep rule).
7. `mapAnswersAt` with `"keep"`: the same answers are returned untouched under the unknown key.
8. `mapFileAnswers` / `fileUrlsIn`: finds files under a file question at the top and in an item; does **not** find
   `{ url }` in a text question `url` of a repeating panel, in a multi-text field `url`, or in a custom-type answer;
   does find a file-shaped value under an unknown key.
9. Stays green: the existing `maskAnswers` tests.

**Schema, `test/limits.test.ts`**

10. 501 items with a `url` key: "More than 500 items". A list of 501 strings still passes.

**Server, `test/encryption.test.ts`**

11. The `links` survey of test 2, encryption on: the row read straight from the database has `ssn` sealed.
12. The same response stored with encryption off, then `reencrypt()` with it on: `ssn` is sealed afterwards.
13. Guard, sweep safety: a response with a file under a key the survey no longer has, and `pii` questions called
    `name` and `url`: after `reencrypt()` the stored text still contains the file's id, and `uploads.sweep()` keeps
    the file. (It fails if sealing ever uses the `"deep"` rule.)

**Server, `test/privacy.test.ts` and `test/uploads.test.ts`** (a survey with a file question `shot` and the
`links` panel; the victim uploads `F` and submits a response that names it)

14. The text attack: an attacker submits `links: [{ url: "/surveys/S/files/F" }]` and forgets it with its token:
    `F` is still served. The same through the admin's `DELETE`, and through `privacy.purge()` (the attacker's
    response old, the victim's new).
15. The same with the absolute form (`https://other.example/surveys/S/files/F`) and with a custom type's answer
    `{ url: … }` (register a type with no `validate`).
16. S15: the attacker's own file answer names `F` (`shot: [{ name, type, size, url }]`), then forget: `F` is still
    served. Then the victim's response is deleted: `F` is gone.
17. A response's own file is still deleted by forget, by delete and by the purge (stays green:
    `privacy.test.ts:164`, `:177`, `:190`, `uploads.test.ts:321`).
18. Host: with `publicUrl` set, a response whose file URL is on an earlier host: forget deletes the file (new).
19. Guard, the strict side of the host check: with signed URLs on, a file answer on another host with a matching
    path is not signed, and does not count towards `responseQuota` (add if no test has it).
20. Guard: a file in a repeating panel's item (a file question inside the panel) is deleted with its response,
    signed and counted.

**Server, `test/repository.test.ts`** (every database) **and `test/mysql-sql.test.ts`**

21. `deleteUnreferencedFiles`: deletes a file no response mentions; keeps one a response of the same survey
    mentions; a response of another survey that holds the id does not keep it; ids of another survey are not
    deleted; `[]` returns 0; with a file store, the object is dropped only for the deleted one.
22. Add `deleteUnreferencedFiles` to the list in `mysql-sql.test.ts` (next to `deleteOrphanFiles`, line 106) and
    update `__snapshots__/mysql-sql.txt`: the only new lines are that method's `select` (with a store) and `delete`.

The server suite does not load here (better-sqlite3 is built for another Node; see the status notes of steps 1.9
and 1.10). Say in the report which tests ran and on what.

## Compatibility and migration

- **No stored data changes and no migration.** Answers, files and columns are as they were.
- A deployment with encryption on and a repeating panel that has a `url` question holds that panel's `pii`
  answers in the clear until `reencrypt` is run once (it now seals them). Masking is right from the first read
  after the upgrade. Say this in the CHANGELOG line.
- Behaviour that changes, all on purpose: a file that another response mentions outlives the response that is
  deleted; forget and the admin's delete now remove a response's file whatever host its URL names; a `data:` URL
  outside a file answer no longer counts towards the response quota; a list of more than 500 objects is refused
  even when the objects have a `url`.
- API: `maskAnswers` and `maskResponse` gain an optional parameter; `SurveyRepository` gains a required method
  (only `drizzleRepository` and `shared/` implement it); the helpers of `createContext` change their parameters
  (internal). `mapAnswerValues` and `rekeyAnswers` are not exported from the package.

## Risks

- **Cost of the reference check.** One scan of the survey's responses per file id, as the sweep does for every
  old file on every run. A forget or delete names a few files. The first purge after `retentionDays` is set can
  name thousands on a large survey and be slow; later runs name a day's worth. Not a new shape of query, but if
  it shows, the fix is to collect the ids the remaining responses name in one paged pass. Measure before changing.
- **A file can be kept alive.** Anyone who knows a file's URL (the uploader, an admin) can name it in their own
  response, and the uploader's "forget" then leaves it until that response goes. This is what a reference check
  means; closing it needs to know who uploaded a file (see "Needs the owner").
- **A race.** A response that arrives between the check and the delete and names the file loses it. It needs the
  file's URL, which only its uploader has; the sweep has the same window.
- **Unknown keys in the file walk** still go by shape. Reached only through data an older version of the survey
  accepted, and bounded by the reference check.
- **The leaf rule** stops entering lists under a question's key. If any code stores a repeating list under a
  question id, its `pii` is no longer masked: none was found (`validateAnswers` and the runner keep items under
  panel ids only).
- **Missed call site.** After the change, `grep '"url" in'` over `packages/*/src` must find nothing, and
  `ownFile(` must have no call without an origin.

## Needs the owner

1. **The request schema drops keys** (new, found while planning; row 6 of the first table). The fix that fits is
   to make the file alternative strict in both unions, so an item with other keys falls through to the repeating
   panel and is kept whole. It changes what the public schema keeps (a file answer sent with extra keys keeps them
   instead of losing them) and the JSON Schema of the answer. Not in the steps below; say yes and it becomes step 8
   (Sonnet, medium), or give it its own row.
2. **Who uploaded a file.** (Done later: `files.response_id`, set by the first response that names the file.) A column on `files` (the response it belongs to, or a key the uploader holds) would let
   "forget" delete exactly the respondent's own files and end the keep-alive above. It is a stored-data change in
   three dialects; it fits the migration step 2.2 is likely to bring.

Taken by default, say if you want otherwise: the current survey with no per-version reading; unknown keys masked
deep, never sealed; deletion ignores the host and signing does not; the 500 limit for every list of objects;
`payments` and `scheduling` keep their own walker.

## Order of work

Each step: the tests first, seen failing; then the code; then `pnpm build`, `pnpm typecheck`, `pnpm lint` and
`pnpm test` as far as they run here. One commit per step is fine; none leaves the tree half-changed.

| # | Step | Tests | Model, effort |
| --- | --- | --- | --- |
| 1 | `answer-facts.ts` in core, exported. Nothing uses it yet | 1, 7, 8 | Sonnet, high |
| 2 | `maskAnswers` and `maskResponse` on it; `results.ts` passes facts | 2 to 6, 9 | Sonnet, high |
| 3 | `limits.ts` | 10 | Sonnet, low |
| 4 | `mapAnswerValues`, `rekeyAnswers`, `sealedQuestions` in both repositories | 11 to 13 | Sonnet, high |
| 5 | `deleteUnreferencedFiles` in both repositories, the interface, the MySQL snapshot | 21, 22 | Sonnet, high |
| 6 | `context.ts`: `ownFile` and `namedFile`, the four helpers, `deleteWithFiles`; the callers in `app.ts`, `responses.ts`, `results.ts` | 14 to 20 | Sonnet, high |
| 7 | CHANGELOG (Fixed, M93: masking and sealing in a panel with a `url` question, with the `reencrypt` note; a text answer can't name a file to delete; a file another response mentions is kept; the 500 limit. Changed: forget and delete find a file under an earlier host). One sentence in `docs/guide/survey-json.md` near line 816 and in the uploads row of `docs/threat-model.md`: a file is deleted with the last response that mentions it. The status of row 2.1 | none | Sonnet, low |

Steps 1 to 3 touch no database and can be checked fully here. Steps 2 and 4 close S7a, steps 5 and 6 close S15
and the text attack. Step 6 depends on 1 and 5; step 4 on 1.
