# Step 2.2 · A response remembers which of its answers were personal (plan)

Plan for step 2.2 of [audit-fix-plan-2026-12-20.md](../audit-fix-plan-2026-12-20.md) (audit S7d, the last item of
finding 7 in section 1 of [audit-2026-12-20.md](../audit-2026-12-20.md)). Written on 21 December 2026, on the tree
before step 2.1, and against [step-2.1-survey-derived-facts.md](step-2.1-survey-derived-facts.md), which must be
merged first (see "Sequencing with step 2.1"). Nothing here is code yet. Places are named by function, not by line:
step 2.1 moves the lines.

## The problem

Every mask is worked out from the survey as it is now (`piiQuestions(repo.loadSurvey(id))`). Someone with
`survey:write` and without `response:read-pii` (the `editor` role, or an MCP agent holding an editor token) can
therefore read old personal answers in the clear. Each of these works today:

| What the editor does to the question | What then shows the old answers |
| --- | --- |
| removes `"pii": true` | the response list, the CSV export, the summary's samples, revisions, `POST …/release` |
| deletes it, or renames its id | the response list (the raw `answers` still hold the old key) |
| any of the above | `?answer=name:Ana` (the 403 of `piiFilterRefused` is gone, so the count tells the value one guess at a time) |
| any of the above | a shared report with a `where` on it and `reportMinimum: 1` (an editor has `report:manage` and sets the minimum) |
| any of the above | every later webhook, relay delivery and notification mail about an old response (`response.reviewed`, an edit) |

And at rest: with encryption on, the next write of an old response (`updateResponse` from `…/release` or a
respondent's edit, `editAnswers`) seals by the current survey, so a value that was sealed is written back in the clear.

## The two options

| | (a) each response keeps its record | (b) the mask is the union over the published versions |
| --- | --- | --- |
| A survey that was never published | covered: the record is written when the response is stored | **not covered**: `loadSurvey` returns the draft, which is edited in place with no copy kept. This is the usual case for a survey managed through the API, and for every survey made before M63 |
| A response completed or edited under a later version | covered: the record grows at every write | covered, by masking everything everywhere |
| A mark removed on purpose (it was a mistake) | old answers stay masked, new responses are in the clear | new responses stay masked for ever, also in webhooks and mails, which have no `read-pii` reader to turn to. An editor gets round it by renaming the question, so it protects nothing |
| An id used again for another question | old responses masked, new ones not | masked for ever |
| `?answer=` | exact, per row, in SQL | per survey: refused for ever |
| Cost at read | none (the row has it) | every version's definition parsed, per request or cached |
| Stored data | one nullable column, three dialects, no rewrite of rows | none |
| Rows stored before the fix | need a rule (below) | the same rule |

**Decision: (a), with (b) as the rule for rows that have no record.** (b) alone leaves the commonest case open and
has no way back from a wrong mark. The column is the least a correct fix can store: adding it rewrites no row.

Is the record there already, in what was sealed? Partly, and not enough to do without the column: a value is sealed
only when encryption is on, only when it is not a file answer and not null, and reading erases the trace
(`openAnswers` opens a sealed value wherever it is and returns plain answers). It is used here as a third source,
because it is the only evidence about a row stored before the fix in a survey with no version history.

## Rules this keeps

- `@kvesto/schema` stays the one source of the response shape; no survey format change, no `SURVEY_SCHEMA_VERSION` bump.
- Core stays backend-free: the new functions are pure.
- Both repositories change together; one migration per dialect, made with drizzle-kit; every new store behaviour
  has a test in `test/repository.test.ts`; the MySQL snapshot is updated on purpose with its diff read (AGENTS.md).
- Every sub-step starts with a test that fails on today's code. CHANGELOG line under `## Unreleased` with M93; no
  version bump (the fix plan's intro).
- A record only grows. Nothing in this step ever removes a key from one or opens a sealed value for good.

## The design

### 1. The record: `piiKeys`, a list of paths

A **pii path** says where a personal answer sits in `answers`: the answer key (the question id, or `otherKey(id)`
for its "Other" text), with the ids of the repeating panels around it in front, outermost first, joined by `/`:

```
email            color.other            kids/kidName            teams/members/phone
```

`/` can't be in an id (`[A-Za-z0-9_-]+`), and `.other` is `OTHER_SUFFIX`. A path carries what step 2.1 reads from
the survey (which keys are lists of items), so a stored record is masked **without the survey**. That closes the
case step 2.1 leaves to this step (an id that was a repeating panel and is a question now) and needs no guess
about shapes: the path says `kids` was a list of items.

- Column `responses.pii_keys`: a JSON array of paths, sorted, no duplicates. `[]` is "nothing was personal".
  `NULL` is "stored before the record existed" (section 4).
- Field `piiKeys?: string[]` on `SurveyResponseSchema` (`packages/schema/src/schemas.ts`), set by the server only,
  left out when empty. `ResponseInputSchema` does not get it (a `z.object`, so a client's `piiKeys` is dropped),
  and no repository method ever reads it from its input.
- It is part of what the API returns (the list, the single response, webhooks), for every caller. It tells
  nothing the survey's own `pii` flags don't, and a field that every route had to strip would be the next thing
  to forget. It is the one public addition of this step (see "Needs the owner").

No column on `response_revisions`: a revision is only ever read with its response (`listRevisions`,
`originalAnswers`), and the response's record covers every state its answers were in, because it only grows.

### 2. Core (`packages/core/src/privacy.ts`, exported from `index.ts`)

```ts
/** Where the survey's personal answers are stored, as paths. Sorted, unique. */
export function piiPaths(survey: Survey): string[];
/** `fn` on the value at each path; `undefined` from `fn` removes the key. Values that are undefined or null are not passed. */
export function mapAnswerPaths(answers: Answers, paths: Iterable<string>, fn: (value: unknown) => unknown): Answers;
```

- `piiPaths`: one `walkElements`; for an element with `pii`, the prefix is `location.repeats` (it exists today);
  add `prefix + id`, and `prefix + otherKey(id)` when the question has `other`. Must not throw on a stored
  definition of an older format (`survey.pages ?? []`).
- `mapAnswerPaths`: split on `/`. Every segment but the last must hold an array: each item that is a plain record
  is walked on, anything else stays. At the last segment, an own key with a value gets `fn`. Own-property lookups
  only, records rebuilt with `Object.fromEntries` (S26: an id may be `__proto__` until step 2.8). The same object
  comes back when there is nothing to do. It never enters a value it was not told is a list of items.
- `maskResponse(survey, response, pii?, facts?)` (the signature step 2.1 leaves): first the current survey's mask,
  as step 2.1 wrote it; then `mapAnswerPaths(answers, response.piiKeys ?? [], (v) => (v === "" ? v : MASKED))`.
  The early return for "this survey has no pii" must not skip the second half: return the response untouched only
  when there is no current pii **and** no `piiKeys`. `Array.isArray` guards `piiKeys` (the relay gets it from a
  payload). Masking is idempotent, so the overlap of the two halves costs nothing.

Because the record travels on the response and `maskResponse` reads it, every caller that masks is right without
a change: `notify` and `releaseScore` in `routes/responses.ts`, `reviewed` and `withoutPii` in `routes/review.ts`
(the spreads `{ ...hit.response, answers: revision.before }` keep `piiKeys`), `responseMails` in `mail.ts`,
`toRecord` in `@kvesto/integrations`, and `answers_as=original` in the export (`{ ...r, answers: original }`).

### 3. Writing the record (both repositories)

A new pure module `packages/server/src/pii-record.ts`: `mergeKeys(...lists)` (sorted union, tolerates null) and
the small cache of section 4. In `encryption.ts`: `sealedPaths(enc, storedAnswers): string[]`, the paths of the
strings `enc.keyOf` recognises (path = the object keys from the top, array indexes skipped; tolerates `null`
answers). If `openAnswers` still walks every value after step 2.1 (its plan says it does), collect the paths in
that same walk instead of walking twice.

`sealedQuestions(surveyId)` (which after step 2.1 returns `{ ids, facts }` from the one survey it loads) also
returns `paths: piiPaths(survey)`. The write methods below now load the survey whether or not encryption is on
(`ids` stays empty without it): one more survey read per stored response when encryption is off; with it on,
nothing new. The read methods load it only for encryption, as today.

| Method | `pii_keys` written |
| --- | --- |
| `saveResponse`, `savePartialResponse` | `paths` of the live survey (`[]` when it has none) |
| `updateResponse` | `mergeKeys(known(old row), paths)`. Read `pii_keys` and `answers` of the row first (one select by primary key, before the write; inside the transaction where there is one) |
| `editAnswers` | the same, from the row it already reads in its transaction (add `pii_keys` to that select) |
| `setResponseMeta`, `reencrypt` | not touched |

`known(row)` is what the reader of section 4 computes: `mergeKeys(row.piiKeys ?? legacy, sealedPaths(row.answers))`.
So an update never turns a row without a record into one that only knows today's survey. `legacy` can't be loaded
inside SQLite's synchronous transaction: read the row's `pii_keys` before it and load `legacy` when it is null
(a change between that read and the write can only make the record larger than needed).

"Live survey" is `repo.loadSurvey(id)`: the published version, or the draft before the first publish; the survey
the route checked the answers against a moment earlier. Not the response's `surveyVersion`, for the reasons in
section 2 of the 2.1 plan (null before a publish, not updated by `updateResponse`).

The returned response (`toResponse`) carries `piiKeys` from the row that was written.

### 4. Reading, and rows stored before the fix

`reader(surveyId, rows)` (it gets the rows now, to know whether any has no record) gives every response

```
piiKeys = mergeKeys(row.piiKeys ?? legacy(surveyId), sealedPaths(enc, row.answers))      // left out when empty
```

- `legacy(surveyId)`: the union of `piiPaths` over **every** row of `survey_versions` for the survey, plus the
  draft (`surveys.definition`) while `published_version` is null. This is option (b), used only for rows with
  `NULL`. Loaded only when a row needs it, and kept in a per-repository cache of at most 100 surveys, keyed by the
  survey id with a stamp from one light select (`published_version`, `updated_at`): `v<publishedVersion>` once
  published (versions are never changed and a publish always makes a new number), `d<updatedAt>` before. A
  definition that can't be walked is skipped with a `console.error`, never thrown.
- `sealedPaths`: what was sealed was personal when it was written. Added for every row (it costs nothing in the
  walk that opens them); it is what protects a row with no record in a survey with no versions, when encryption is on.

**The rule for existing rows, on the private side:** a row with no record is masked by everything that was ever
personal in any stored version of its survey, by the live survey, and by what is sealed in it. No SQL backfill:
what was `pii` can't be worked out in SQL the same way in three dialects (it is a walk of the definition), and a
wrong guess written into every row can't be taken back. The column stays `NULL` on those rows.

One thing must be written, because a never-published survey keeps no history: **the stamp**. In `saveSurvey`,
before the upsert: read the stored row; when it exists, `published_version` is null, and `piiPaths(old definition)`
has a path that `piiPaths(new)` lacks, run

```
UPDATE responses SET pii_keys = <piiPaths(old definition)> WHERE survey_id = ? AND pii_keys IS NULL
```

It runs only on a save that drops a mark (rare; the editor's autosave does not pay for it), touches only rows
without a record, and is safe on its own (no transaction with the upsert needed: stamping and then failing to
save only masks more). A published survey needs no stamp: its versions are the history. `publishSurvey` and the
rollback route need no change (a rollback is a `saveSurvey` and a publish).

What can't be recovered: a mark removed **before** this fix from a survey that was never published, with
encryption off. Nothing records it. Say so in the CHANGELOG line.

### 5. The `?answer=` filter

`piiFilterRefused` stays as it is (403 for a question that is personal in the live survey). Added, for the rows:

- `ResponseFilter.piiHidden?: boolean`: "the caller may not read personal answers: an `answers` filter never
  matches a response in which that answer was personal".
- In `byFilter` of both repositories, for each `[q, value]` of `answers` when `piiHidden` is set, one more
  condition, "`pii_keys` does not hold `q`" (true for `NULL`), and when `legacy(surveyId)` holds `q`, also
  `pii_keys IS NOT NULL` (so rows without a record never match a key that was ever personal).
  `countResponses` and `listResponsesPage` load `legacy` first, only when both `piiHidden` and `answers` are set.

  | Dialect | "does not hold `q`" |
  | --- | --- |
  | SQLite (`repository.ts`) | `NOT EXISTS (SELECT 1 FROM json_each(${responses.piiKeys}) k WHERE k.value = ${q})` |
  | Postgres (`Dialect.lacksKey` in `pg/dialect.ts`) | `NOT coalesce(${keys} @> jsonb_build_array(${q}::text), false)` |
  | MySQL (`mysql/dialect.ts`) | `coalesce(json_contains(${keys}, json_quote(${q})), 0) = 0` |

  These are the idioms `hasTag`, `hasFlag` and `answerIs` already use. A filter names top-level keys only (ids, by
  `filterOf`), so only the top-level paths matter; `kids/kidName` never equals an id.
- The three routes of `routes/results.ts` pass `piiHidden: true` when the caller may not read pii, on every call
  that takes the filter (the pages, the counts, the summary's `newest`).

So an editor who filters on a question that stopped being personal gets the responses stored since, and no old
one, whatever its value: no 403, and no count to learn from. A sealed value never matched a filter anyway.

### 6. The routes

- `context.ts`: nothing new is needed beyond `canReadPii`; a small helper that returns `{ masked, show }` for a
  request is welcome if it removes repetition.
- `routes/results.ts` (`exportResponses`, `responseSummary`, `listResponses`): the mask no longer depends on
  `pii.size`. `const masked = !(await canReadPii(c, id))`, then `masked ? maskResponse(survey, r, …) : r` for
  every response (a survey with no `pii` question today can still hold responses with a record). The summary's
  memo key uses `masked`, not `pii.size`.
- `routes/review.ts`, `routes/responses.ts`, `mail.ts`: no logic change (section 2); check that no path builds a
  response object without spreading the stored one.
- `routes/reports.ts`, `reportReader(survey, config)`: before anything else, in both branches (also the `where`
  one), remove from each response the answers at its **historic** paths: `piiKeys` minus `piiPaths(survey)`, with
  `mapAnswerPaths(…, () => undefined)`. A shared report then neither counts nor filters on an answer that was
  personal when stored. Paths that are personal in the live survey are left as today (`buildReport` already
  leaves those questions out; a `where` on one is unchanged, see "Needs the owner").

### 7. At rest: what was sealed stays sealed

In `updateResponse` and `editAnswers` (answers and both sides of the revision), after sealing by the live survey
as step 2.1 leaves it: `mapAnswerPaths(sealedNow, sealedPaths(enc, old stored answers), (v) => (enc.keyOf(v) !== null ? v : enc.sealValue(v)))`.
It goes by what **was** sealed, not by the record: the record also lists personal file answers, and a sealed file
URL would make the unused-upload sweep delete a live file (the 2.1 plan, "Sealing and `reencrypt`"). `reencrypt`
needs no change: it moves and adds seals, and never removes one. This sub-step is the at-rest half of the same
defect; it can be dropped without touching the rest if the step must be smaller.

### 8. Schema and migrations

| Dialect | `schema.ts`, in `responses` | Migration (next free number in the folder) |
| --- | --- | --- |
| SQLite (`src/db/schema.ts`, `drizzle/`) | `piiKeys: text("pii_keys", { mode: "json" }).$type<string[]>()` | ``ALTER TABLE `responses` ADD `pii_keys` text;`` |
| Postgres (`src/pg/schema.ts`, `drizzle-pg/`) | `piiKeys: jsonb("pii_keys").$type<string[]>()` | `ALTER TABLE "responses" ADD COLUMN "pii_keys" jsonb;` |
| MySQL (`src/mysql/schema.ts`, `drizzle-mysql/`) | `piiKeys: json("pii_keys").$type<string[]>()` | ``ALTER TABLE `responses` ADD `pii_keys` json;`` |

With the comment "The answers that were personal (`pii`) when the response was stored or last written, as paths
(`kids/kidName`). Null: stored before the record existed." Generate with `pnpm --filter @kvesto/server db:generate`,
`db:generate:pg` and `db:generate:mysql` (they also write the snapshot and the journal); the SQL must be exactly
the one statement above per dialect. Nullable, no default, no index, no `UPDATE` in the migration: adding the
column rewrites no row in any of the three. No new table, so no MySQL charset line to add.

## Files and functions

| File | Change |
| --- | --- |
| `packages/schema/src/schemas.ts` | `SurveyResponseSchema.piiKeys` |
| `packages/core/src/privacy.ts`, `index.ts` | `piiPaths`, `mapAnswerPaths`, `maskResponse` |
| `packages/server/src/pii-record.ts` (new) | `mergeKeys`, the `legacy` cache |
| `packages/server/src/encryption.ts` | `sealedPaths` (or the paths out of `openAnswers`) |
| `packages/server/src/db/schema.ts`, `pg/schema.ts`, `mysql/schema.ts`, the three migration folders | section 8 |
| `packages/server/src/repository.ts`, `shared/repository.ts` | `ResponseFilter.piiHidden`; `toResponse`; `sealedQuestions`; `reader` and its five callers; `saveResponse`, `savePartialResponse`, `updateResponse`, `editAnswers`; `saveSurvey` (the stamp); `byFilter`, `countResponses`, `listResponsesPage`; `legacy` |
| `packages/server/src/shared/dialect.ts`, `pg/dialect.ts`, `mysql/dialect.ts` | `lacksKey` |
| `packages/server/src/routes/results.ts`, `routes/reports.ts` | sections 5 and 6 |
| `packages/server/src/context.ts` | the optional helper |
| Tests, `test/__snapshots__/mysql-sql.txt` | below |
| `CHANGELOG.md`, docs, the row of the fix plan | the last step of "Order of work" |

## Tests

Each is written first and seen to fail on today's code, except those marked "guard" (they pass today and pin
behaviour the change could break). `noPii` is the `Authorize` of `test/privacy.test.ts` (everything but
`response:read-pii`).

**Core, `test/privacy.test.ts`**

1. `piiPaths`: a top-level question, an `other` text, a repeating panel, a repeating panel in a repeating panel, a
   plain panel (no prefix); sorted, unique; a definition without `pages` gives `[]`.
2. `mapAnswerPaths`: masks and removes at each kind of path; a panel key that holds a string or an object is left
   alone; `name` inside a file answer and a top-level `kidName` are untouched by `kids/kidName`; an id `__proto__`.
3. `maskResponse` with `piiKeys` and a survey that has no `pii` at all, one where the question is gone, one where
   the repeating panel is gone, and one where the panel's id is now a text question (the case 2.1 left open).
4. Guard: `maskResponse` without `piiKeys` gives what it gave.

**Server, `test/privacy.test.ts`** (the S7d cases, all as `noPii`)

5. Never published: answer `name`, `PUT` the survey without the mark; the list, the CSV and the summary still say
   `[redacted]`; a response sent afterwards shows `name`; a caller who may read pii sees both.
6. Published: version 1 with the mark, a response, version 2 without it: the same.
7. The question deleted, and renamed: the old key is masked in the list.
8. A repeating panel with a `pii` question, then the panel removed, then its id used for a text question: the
   items are masked each time.
9. `?answer=name:Ana%20Petrova` after the mark is gone: 200 with `total` 0 on the list, a CSV with no row, a
   summary with `total` 0; `total` 1 for a caller who may read pii; a response stored after the change is found.
10. After the mark is gone: `POST …/release`, the revisions list, an edit (`PUT …/answers`), and the webhook body of
    `response.reviewed` for the old response are masked.
11. A respondent's edit of an old response under the new survey (`allowEdit`) keeps the record: still masked.
12. Rows without a record (set `pii_keys` to null with `db.$client`): masked by version 1 of a published survey;
    in a never-published survey the `PUT` that drops the mark stamps them (`pii_keys` is not null afterwards) and
    they stay masked; `?answer=` does not match them.
13. Guard: a question marked `pii` **later** masks the old answers (today's behaviour).
14. The API returns `piiKeys` (`["name"]`), `/openapi.json` has it on `SurveyResponse`, and a `piiKeys` sent with a
    submission is ignored.

**Server, `test/reports.test.ts`**

15. `reportReader` drops the answers at historic paths, also with a `where`; a shared report with `where` on a
    question that stopped being personal counts only the responses stored since.

**Server, `test/encryption.test.ts`**

16. Encryption on, a row without a record, a never-published survey without the mark: the sealed value is masked
    for `noPii` (the third source).
17. Section 7: after the mark is gone, `…/release` and an edit of the old response leave no plaintext of the old
    value in the database file; a file answer of a personal file question is still found by `uploads.sweep()`.

**Server, `test/repository.test.ts`** (every database) **and `test/mysql-sql.test.ts`**

18. The record is written by `saveResponse` and `savePartialResponse`, grows in `updateResponse` and `editAnswers`
    after the survey changed, and comes back from `loadResponse`, `listResponsesPage`, `findResponseByKey`.
19. `legacy`: a row with `NULL` gets the union of two versions; the stamp in `saveSurvey` (only on a dropped path,
    only rows with `NULL`, not once published).
20. `piiHidden`: `countResponses` and `listResponsesPage` leave out a row whose record holds the key, and a `NULL`
    row when a version had it; without `piiHidden` both match.
21. `mysql-sql.test.ts`: add `piiHidden: true` to a second filter call. The snapshot changes in every statement
    that reads or writes `responses` (the new column), plus the new selects (`updateResponse`'s pre-read,
    `saveSurvey`'s read of the stored row, `legacy`) and the stamp. Read the diff: no other statement may change.
    The fake client answers a select with one row of nulls, so every new read must tolerate a null definition,
    null answers and null `pii_keys`.

The server suite does not load under the only Node here (better-sqlite3; see the status notes of steps 1.9 and
1.10 for the `node:sqlite` stand-in). Say in the report which tests ran and on what. No MySQL server runs locally:
`lacksKey` for MySQL is covered by the snapshot only, until CI.

## Compatibility and migration

- One new nullable column. Old rows are not rewritten by the migration; they get a record when they are next
  written, or by the stamp. A server of the previous version running beside the new one during a deploy writes
  rows with `NULL`, which the new one reads by the legacy rule.
- Public: `piiKeys` on every returned response and in webhook payloads; `ResponseFilter.piiHidden`; `piiPaths` and
  `mapAnswerPaths` exported from `@kvesto/core`. A custom `SurveyRepository` that returns no `piiKeys` and ignores
  `piiHidden` behaves as today (masked by the live survey only): say so in `packages/server/README.md`.
- Behaviour that changes, on purpose: answers stay `[redacted]` for a caller without `response:read-pii` after the
  mark, the question or its panel is gone, also in the CSV (where a column for the question still exists) and in
  the summary (counted as `[redacted]`, as a personal question's answers are today); an `?answer=` filter by such
  a caller skips the responses where that answer was personal; a shared report leaves those answers out. Removing
  a mark now only affects responses stored afterwards. Reading the old ones takes `response:read-pii`, as it
  always should have.

## Risks

- **A write path that forgets the record.** All four go through the two repositories, and the tests name each.
  Rows inserted by other code (a custom repository, raw SQL) have `NULL` and fall under the legacy rule, which is
  the private side.
- **A wrong mark can't be undone for old answers** by anyone but a `read-pii` reader. Meant; see "Needs the owner".
- **The legacy union can mask more than was personal** in a given old row (a path that was personal only in a
  later version; an id used again). It shows `[redacted]` to people who may not read pii, nothing else.
- **Cost.** One survey read per stored response when encryption is off; one select by primary key per update; for
  rows without a record, every version's definition parsed once per survey and server (the cache), again after
  each publish. The stamp scans one survey's responses, on a save that drops a mark.
- **MySQL** can't be run here: the column, `lacksKey` and the stamp are checked through the snapshot and in CI.
- **The record is visible.** It lists ids and panel ids of questions that were personal, also ones no longer in
  the survey. Anyone who can read a response could already read the survey and its versions' flags, except that
  a viewer can't list versions: they learn that an id was once personal, not its value.
- **Not closed here, and not S7d:** an editor can still stop marking **future** answers (remove the mark, or add
  a new unmarked question); a personal file can be fetched by anyone with `file:read` who knows its id (the mask
  hides the id). Both are what `survey:write` and `file:read` mean today.

## Sequencing with step 2.1

Step 2.1 goes first and whole (the fix plan's order). Both steps rewrite the same ground: `maskAnswers` and
`maskResponse` in `core/src/privacy.ts`, `mapAnswerValues` and `rekeyAnswers` in `encryption.ts`, the
`sealedQuestions` / `seal` / `opener` / `reader` block at the top of both repositories, and the three mask lines
of `routes/results.ts`. Starting 2.2 on a tree without 2.1 means doing those edits twice.

- 2.2 builds on what 2.1 leaves: `maskResponse(survey, response, pii?, facts?)` stays the one way to mask a stored
  response; `sealedQuestions` returns one more thing; the lines in `results.ts` where 2.1 passes `facts` are the
  lines where 2.2 drops `pii.size`.
- 2.1's "deep" rule for unknown keys and 2.2's paths overlap on purpose: 2.1 masks by the live survey's ids, 2.2 by
  what the response recorded. 2.2 does not replace the deep rule (rows without a record in a never-published
  survey still lean on it), and 2.1's sentence "step 2.2 can add a union of the facts of every published version"
  is answered differently: paths need no facts.
- If 2.1's implementation turned out to write panel paths in some notation of its own, use that notation for
  `pii_keys` instead of `/` **before** the migration ships. After that it is stored data.
- 2.1 must leave `openAnswers` opening every sealed string wherever it is (its plan does); section 7 and
  `sealedPaths` rest on that.
- 2.1's "Needs the owner" item 2 (a column on `files` saying who uploaded it) is not part of this step. If it is
  approved, give it its own migration; nothing here depends on it.
- Later steps that touch the same lines: 4.6 rewrites the summary loop in `results.ts` and the report loop in
  `reports.ts` (keep `masked`, `piiHidden` and the `reportReader` strip); 2.12 changes the sealed format (keep
  `enc.keyOf` recognising both, which `sealedPaths` uses); 2.7 and 2.9 may add migrations (take the numbers at
  implementation time).

## Needs the owner

None of these blocks the work; each has a default that is taken unless you say otherwise.

1. **`piiKeys` in the API** (the public addition that makes this an "ask first" step). Default: returned to every
   caller. The other way is to strip it in every route and payload, which is more code and a new thing to forget.
2. **No way to declare old answers not personal.** Default: none; a `read-pii` reader sees them anyway. If one is
   wanted later it is a new action for owners that rewrites `pii_keys`, with an audit entry: a feature, not this fix.
3. **A shared report's `where` on a question that is personal now** still filters (it does today; the report shows
   no such question, but the base count can be probed with `reportMinimum: 1`). Found while planning, older than
   this step. Default: left alone here; removing every personal answer in `reportReader` would close it and
   would change reports that filter on such a question on purpose.

Taken by default: option (a); paths, not ids; rows without a record masked by every version, the live survey and
what is sealed, with no SQL backfill; the stamp for never-published surveys; the filter skips rows instead of
refusing; section 7 included.

## Order of work

Each step: the tests first, seen failing; then the code; then `pnpm build`, `pnpm typecheck`, `pnpm lint` and
`pnpm test` as far as they run here. One commit per step is fine; none leaves the tree half-changed (steps 3 and 4
go together if the type check needs it).

| # | Step | Tests | Model, effort |
| --- | --- | --- | --- |
| 0 | Step 2.1 merged; read its final code for the names used above | | |
| 1 | Schema and core: `piiKeys` on the response, `piiPaths`, `mapAnswerPaths`, `maskResponse`. Build schema, then core | 1 to 4 | Sonnet, high |
| 2 | The column: three `schema.ts`, three generated migrations | (type check, `indexes.test.ts` and the migration tests stay green) | Sonnet, low |
| 3 | Writing and reading in both repositories: `pii-record.ts`, `sealedPaths`, `sealedQuestions`, `toResponse`, `reader`, the four write methods, `legacy`, the stamp. SQLite first, then `shared/` | 18, 19 | Sonnet, high |
| 4 | `piiHidden`: the filter, `byFilter` twice, `lacksKey` twice, the MySQL snapshot | 20, 21 | Sonnet, high |
| 5 | Routes: `results.ts` (mask without `pii.size`, the memo key, `piiHidden`), `reportReader` | 5 to 16 | Sonnet, high |
| 6 | What was sealed stays sealed (section 7) | 17 | Sonnet, medium |
| 7 | CHANGELOG (Fixed, M93: old personal answers stay masked when the mark, the question or its panel is removed, with what can't be recovered; Added: `piiKeys`). `docs/guide/format.md` (the `pii` row) and `docs/guide/survey-json.md` (the privacy list): one sentence, "a response keeps which answers were personal when it was stored". `docs/threat-model.md`, the personal-data row. `packages/server/README.md`: the custom repository note. The MCP tool text for responses. The status of row 2.2 | none | Sonnet, low |

Steps 1 and 2 need no database and can be checked fully here. After step 3 the leak through webhooks, mails,
`…/release` and the revisions is closed (the mask is in core, and those callers have no shortcut). Step 4 closes
the filter. Step 5 closes the list, the export and the summary (their `pii.size` shortcut skips the mask when the
live survey has no personal question left, which is exactly the attack) and the shared report. Step 6 is the
at-rest half.
