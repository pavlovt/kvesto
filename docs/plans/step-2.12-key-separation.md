# Step 2.12 · Keys per purpose, and the response in the sealed value's AAD (plan)

A plan, not code. It belongs to row 2.12 of [audit-fix-plan-2026-12-20.md](../audit-fix-plan-2026-12-20.md) (finding G5,
item 5 of section 3 in [audit-2026-12-20.md](../audit-2026-12-20.md)). Nothing here is to be built before the plan is
approved, and it ships only in a release that breaks things anyway. Read against the tree of 21 December 2026
(`packages/server` at 0.6.0). Other steps of the fix plan are changing the same files, so places are named by function,
not by line.

## 1. What is there today

### 1.1 Where the secret comes from

| Setup | Sessions | Start tokens, file links, respondent hashes |
| --- | --- | --- |
| `kvesto-server` with `KVESTO_SECRET` | `KVESTO_SECRET`, as it is | `KVESTO_SECRET`, as it is (`tokenSecret` in `serve.ts`) |
| `kvesto-server` without it | sign-in refuses to start | a secret made once and kept in the `settings` table (`repository.setting("secret", …)`, M90) |
| `createApp()` in someone's own server | `sessionSecret` of `oidcLogin`, `userAuth` and `localAccounts` | `signingSecret` (default: random for the process) and `respondentSecret` (default: the fixed string `kvesto-respondent`) |

The encryption keys are separate already: `KVESTO_ENCRYPTION_KEYS` (`id:base64` pairs, 32 bytes each), not derived from
the secret.

### 1.2 Every use of the secret

All six are `HMAC-SHA256(secret, message)` with the secret used as it is. They are told apart only by the shape of
the message.

| # | Purpose | Code | Message | Where the result lives | Lives for |
| --- | --- | --- | --- | --- | --- |
| 1 | Session cookie `kvesto_session` | `signed`/`unsigned`, `issueSession`, `sessionOf` in `oidc.ts`; read by `userAuth` (`workspaces.ts`) and the local account routes | base64url of the session JSON | the browser's cookie; nothing stored | `sessionSeconds`, default 8 hours |
| 2 | OIDC flow cookie `kvesto_oidc` | the same `signed`/`unsigned` in `oidcLogin` | base64url of `{state, nonce, verifier, exp}` | the browser's cookie | 10 minutes |
| 3 | Two-factor enrollment token | `sign` in `routes/local-accounts.ts` | `two-factor:<userId>.<totp secret>.<expires>` | the client, between "start" and "confirm" | 10 minutes |
| 4 | Start token (`X-Kvesto-Start`, sent back as `meta.start`) | `startToken`/`startTime` in `abuse.ts`; used by `routes/surveys.ts` and `routes/responses.ts` (`antiSpam.minSeconds`, time limits) | `start\0<surveyId>\0<ms>` | the respondent's page; a draft's `meta.start` in `responses.meta` | no expiry of its own: from loading the page to submitting, days with the offline queue |
| 5 | Signed file link | `signFileUrl`/`fileUrlValid` in `uploads.ts`; `fileUrl` in `context.ts`, checked in `routes/files.ts` | `file\0<surveyId>\0<fileId>\0<expires>` | URLs handed to admins, webhooks and emails; signed again at every read (`resignFiles`) | `uploads.signedUrls.ttlSeconds`; only when that option is set (`serve.ts` does not set it) |
| 6 | Respondent hash | `hash` in `admit`, `routes/responses.ts` | `<surveyId>\0<kind>\0<value>`, kind `respondent` (the host's id), `browser` (`meta.browserId`) or `invite` (the personal link's id) | **stored**: `responses.respondent_key`, 64 hex characters, unique with `survey_id` (`responses_respondent_key_idx`); read by `hasRespondent` | as long as the response |

Not made from the secret, so not touched by this step: API tokens, resume tokens, report shares, invitations, password
resets and recovery codes (a random secret, stored as its SHA-256), webhook signatures (a random secret per webhook),
TOTP (a secret per user), the audit log's chain and the duplicate fingerprint (plain SHA-256), the S3 signatures (the
store's own keys), and what `@kvesto/payments` and `@kvesto/integrations` sign (their providers' secrets).

### 1.3 What is sealed

AES-256-GCM, a random 12-byte IV, and the **key id as the only additional data** (`seal`/`open` in `encryption.ts`).

| What | Stored as | Where | Ids known when sealing |
| --- | --- | --- | --- |
| Answers to `pii` questions and their "Other" text, one sealed string per value, also inside repeat items | `kv:enc:1:<key id>:<base64 of iv, tag, ciphertext>` | `responses.answers` | survey, response (made in `saveResponse` just before), the path in the answers |
| The same values in the edit history | the same | `response_revisions.before` and `.after` | survey, response, revision, side, path |
| Contacts' email, phone and name | the same | `contacts` | contact id, column |
| Webhook secrets | the same | `webhooks.secret` | webhook id |
| Uploaded files | `KVE1`, key id length, key id, iv, tag, ciphertext | `files.data`, or the object in the file store | survey, file (not the response: a file is uploaded before its response exists) |

Reading opens any string that starts with `kv:enc:1:` wherever it is in the answers (`openAnswers`), which is why
answers that start with the prefix are refused on the way in (`sealedLookingPath` in `app.ts`).

### 1.4 What is actually wrong

The fix plan's verification rated G5 too high, and this plan agrees: nothing here is exploitable today. What is true:

- **One key, six jobs.** Separation rests on message shapes that happen not to collide. They nearly do: the start
  token of a survey called `browser` at time `T` and the browser hash of a survey called `start` for a browser id that
  is the 16 digits of `T` are the same HMAC (if both ids are allowed as survey ids; not checked). It gives nothing:
  the hash is only in the database, and a 16-digit time is tens of thousands of years ahead. But it shows what the
  design depends on. The session and the OIDC flow cookie share the key
  *and* the format, and are told apart by their content (the comment in `sessionOf` says so).
- **A sealed value is not tied to its place.** Someone who can write to the database but has no key (SQL access, a
  tampered backup) can copy one respondent's sealed email into another response, or into another question, and it
  opens there. If the prefix check in `app.ts` ever failed, a respondent could do the same through the API.

What the change does not do: it does not help when `KVESTO_SECRET` itself leaks (every key derives from it), and
additional data does not stop someone from deleting a value or from putting back an older ciphertext of the same cell.

## 2. Design

### 2.1 (a) A key per purpose

A new module `packages/server/src/keys.ts` (server only; the core stays free of Node APIs):

```
purposeKey(secret, purpose) = HKDF-SHA256(ikm = UTF-8 of secret, salt = "kvesto/keys/1", info = purpose, 32 bytes)
```

with `hkdfSync` from `node:crypto`. The purposes, fixed for good (a changed label changes every value made with it):

| Purpose (the `info`) | Replaces the raw secret in | Was told apart by |
| --- | --- | --- |
| `session` | the session cookie (1) | the cookie's content |
| `oidc-flow` | the OIDC flow cookie (2) | the cookie's content |
| `two-factor-enrollment` | the enrollment token (3) | the `two-factor:` prefix |
| `start-token` | start tokens (4) | the `start\0` prefix |
| `file-link` | signed file links (5) | the `file\0` prefix |
| `respondent` | respondent hashes (6) | nothing |

The messages stay as they are (the prefixes do no harm). The key is derived once where an option is read (in
`createContext`, `oidcLogin`, `userAuth`, the local account routes), not per request; the exported pure functions
(`startToken`, `startTime`, `signFileUrl`, `fileUrlValid`, `sessionOf`) keep taking the secret and derive inside.

**The derivation is inside the library, not in `serve.ts`.** `sessionSecret`, `signingSecret` and `respondentSecret`
keep their names and types and come to mean "the secret the key for this is derived from". A host that passes the same
string to all three (as the server README shows) gets separate keys without changing anything, and `serve.ts` barely
changes. The alternative, deriving three strings in `serve.ts` and passing them down, would leave every `createApp()`
user as they are today.

The secret kept in the database (no `KVESTO_SECRET`) goes through the same derivation. The defaults stay: a random
`signingSecret` per process, and the fixed `kvesto-respondent` (the 18 December audit's F9, decided then). HKDF does
not stretch a weak secret, so `kvesto-server` warns at start when `KVESTO_SECRET` is shorter than 32 characters (a
warning, not a refusal).

### 2.2 (b) The place of a value in its additional data

A second sealed format, next to the first:

```
kv:enc:2:<key id>:<base64 of iv (12), tag (16), ciphertext>        strings
KVE2, key id length, key id, iv, tag, ciphertext                    files
```

- **Key:** not the configured key itself but `HKDF-SHA256(ikm = the 32-byte key, salt = "kvesto/enc/2", info = kind)`,
  kind `answer`, `text` or `file`. Format 1 and format 2 then never share a key, and files (large) have their own
  budget of random IVs.
- **Additional data:** the UTF-8 of `JSON.stringify([2, keyId, kind, ...context])`. A JSON array has no ambiguity
  between its parts, which a `\0`-joined string would have to prove.

| Value | kind | context |
| --- | --- | --- |
| An answer in `responses.answers` | `answer` | `surveyId, responseId, "answers", ...path` |
| An answer in a revision | `answer` | `surveyId, responseId, "revision", revisionId, "before"` or `"after"`, `...path` |
| A contact's column | `text` | `"contacts", contactId, "email"` / `"phone"` / `"name"` |
| A webhook's secret | `text` | `"webhooks", webhookId, "secret"` |
| `users.totp`, if step 2.9 seals it | `text` | `"users", userId, "totp"` |
| A file | `file` | `surveyId, fileId` |

`path` is the keys and indexes from the root of the answers to the sealed string: `["email"]`,
`["children", 1, "name"]`, `["colour-other"]` (whatever `otherKey` gives). The index of a repeat item is part of it, so
two items of one response can't be swapped either. This is safe because every write seals the whole answers again
(`saveResponse`, `savePartialResponse`, `updateResponse`, `editAnswers`); no code moves a sealed string. Step E1 below
proves that before anything depends on it; if it finds a path that moves sealed values, the fallback is the question
id alone instead of the whole path.

**The interface** (`Encryption` is exported, so this is a change for people who call it themselves):

- `sealValue(value, context)`, `openValue(text, context)`, `sealBytes(bytes, context)`, `openBytes(bytes, context)`;
  `sealText`, `openText`, `resealText` take the context too; `mapAnswerValues` hands `fn` the path.
- `openValue` reads both formats. A format 1 value ignores the context. A format 2 value with the wrong context fails
  as a wrong key does today: an error under a `pii` question, left as text elsewhere.
- `EncryptionOptions.format: 1 | 2` (default 2): what new values and `reencrypt` write.
  `EncryptionOptions.readV1: boolean` (default true in this release): whether format 1 is still opened.
- `keyOf` stays, `formatOf(data)` joins it; `SEALED_PREFIX` becomes `kv:enc:` for the check in `app.ts`, which then
  refuses any version, also ones that don't exist yet.

**Why `readV1` matters.** While format 1 is readable, an old unbound value can still be put in place of a bound one.
The protection is complete only when format 1 is refused, and that switch must be configuration, not a row in the
database (whoever can move ciphertexts can change a row).

## 3. (c) Migration

No table or column changes: no Drizzle migration in any of the three dialects. `respondent_key` holds 67 characters
instead of 64 (text, and `varchar(255)` on MySQL).

### 3.1 Sealed values

1. The new release reads both formats and writes format 2. Nothing is rewritten by starting it.
2. `kvesto-server reencrypt` (and `repository.reencrypt()`) rewrites a value when its key is not the current one **or
   its format is not the configured one**. Today it skips everything under the current key (`rekeyAnswers`,
   `resealText`, the file loop); that test becomes "current key and target format". It covers what it covers now:
   answers, revisions, files (also in the file store), webhook secrets, contacts, plus `users.totp` if 2.9 sealed it.
   It stays resumable (a second run finds nothing), and prints how many values of format 1 are left.
3. After a full run the operator sets `KVESTO_SEALED_V1=off`. A format 1 value met after that is an error under a
   `pii` question, with a message that names `reencrypt`.
4. The release after this one turns the default round (`KVESTO_SEALED_V1=read` to allow it); format 1 is removed at
   1.0.

`reencrypt` reads a row, seals, and writes it back with no check that the row is still the same. That is so today, but
this run rewrites every sealed row, so the window matters: the update gets a guard on what was read
(`… and updated_at = <the value read>`), and a row that changed meanwhile is left alone (the new server wrote it in the
target format already; the next run catches anything else). That changes one MySQL query, so
`test/__snapshots__/mysql-sql.txt` is updated on purpose, with the diff reviewed.

### 3.2 Sessions: sign in again

A cookie signed with the old key fails the check and the person is signed out: one sign-in per person at the upgrade.
**No grace period.** Accepting the old key for a while would keep the raw secret signing sessions, for a cost of one
sign-in on a release that is breaking anyway (sessions last 8 hours by default). A sign-in or a two-factor setup in
progress at that minute fails once and is started again. With several instances, upgrade them together: during a
rolling upgrade a cookie from a new instance is refused by an old one, and sign-ins bounce until the roll is over.

### 3.3 Respondent hashes: both are looked up, the new one is stored

Changing the key changes the hash of the same person, browser or personal link. Without care, everybody who answered
a `oneResponsePer` survey (or used a personal link) before the upgrade could answer once more after it: `hasRespondent`
would not find them, and the unique index would not either, since the new hash is a different string. The old hashes
can't be converted: they are one-way, and for anonymous surveys and browser ids the input is not stored.

- New hashes are `r2:` and 64 hex characters, so the two kinds can be told apart in the table.
- When a response is created, `admit` computes both and asks `hasRespondent` for the new one, then the old one. It
  stores the new one. Two calls, so no store method changes and no dialect work.
- This has no gap: an old hash can only belong to a response that is already stored, so the lookup sees it; two new
  responses at the same moment carry the same new hash, and the unique index refuses the second as it does today.
- A draft started before the upgrade keeps its old hash and is found by the old lookup.
- Recomputing the hashes whose input is stored (`respondent_id`, the invite of a response) was considered and dropped:
  it covers only part of them, so the double lookup would be needed anyway.
- The old lookup costs one HMAC and one indexed query per new response on such surveys. It stays until 1.0, where it
  is removed with a line in the release note: a survey open since before this release then lets earlier respondents
  answer once more. `KVESTO_LEGACY_KEYS=off` (below) ends it earlier.

### 3.4 Start tokens and file links: the old key is accepted for one release

A respondent who loaded a survey before the upgrade and submits after it sends a start token made with the old key.
Refusing it would cost real responses: with `antiSpam.minSeconds` the submission is refused as "Submitted too fast",
again on every retry until the page is reloaded, and the offline queue can hold such responses for days. So `startTime`
tries the new key, then the old one. Signed file links (only when `uploads.signedUrls` is on) are checked the same way
and run out on their own at `expires`.

Only tokens made before the upgrade can pass the old check, because the new server never makes one. Both old checks
are removed in the release after this one.

One switch for all the leftovers: `createApp({ legacyKeys })`, `KVESTO_LEGACY_KEYS` for `kvesto-server`, default on.
`off` stops the old lookup of respondent hashes and the old check of start tokens and file links.

### 3.5 Rollback

- **Keys.** Nothing stored is rewritten, so going back is safe for the data. People sign in again. Start tokens made
  by the new version are refused by the old one (respondents with `minSeconds` reload the page). Whoever answered
  while the new version ran has an `r2:` hash the old version does not know, so they could answer once more; going
  forward again, the old lookup finds what the old version stored.
- **Sealed values.** The old version does not know `kv:enc:2:`: it shows the ciphertext as the answer, and its
  `reencrypt` would seal that text again. So before going back: set `KVESTO_SEALED_FORMAT=1`, run `reencrypt` (it
  writes everything back in format 1), then install the old version. Or restore the backup taken before the upgrade.
- **A careful upgrade:** start the new release with `KVESTO_SEALED_FORMAT=1`, so nothing on disk is new; when it has
  run long enough, remove the setting and run `reencrypt`.

## 4. Versions

- Breaking before 1.0, so the release that carries it is a **MINOR** one: 0.7.0 if it is the next. The step itself
  bumps nothing (the fix plan and RELEASING.md: one version for all packages, set at release). Its lines go under
  `## Unreleased`, `### Breaking changes`, with M93.
- **`SURVEY_SCHEMA_VERSION` is not involved.** The survey JSON does not change, `migrateSurvey` gets no step, and
  `@kvesto/schema` and `@kvesto/core` are not touched.
- No route changes and no change to `/openapi.json`, apart from the wording of the "answers can't start with" error.

## 5. Tests

Every part starts with a test that fails. The old ways (the raw HMAC, format 1) are needed in tests to build what an
upgraded database holds: format 1 through `format: 1`, the old hashes through a small helper in `test/`.

`test/keys.test.ts` (new)
- Known answers: for a fixed secret, the hex of each purpose's key. This pins the salt and the labels.
- The six purposes give six different keys; the same input gives the same key.
- A signed OIDC flow cookie sent as `kvesto_session` is refused by the signature, not only by its content; an
  enrollment token's signature is not a session's.
- The collision of 1.4 (survey `browser` and survey `start`) no longer gives the same value.

`test/identity.test.ts`, `test/local-accounts.test.ts`
- A cookie signed with the secret as it is (0.6) is answered with 401 and no error; signing in again works.

`test/abuse.test.ts`, `test/uploads.test.ts`, `test/api.test.ts`
- A start token made the old way is accepted with `legacyKeys` on and refused with it off; one for another survey is
  refused either way. The same for a signed file link, which also stops at `expires`.
- A response submitted with an old start token on a `minSeconds` survey is stored.
- Answers starting with `kv:enc:2:` or `kv:enc:9:` get a 400.

`test/availability.test.ts`
- For each of `respondent`, `browser` and a personal link: a response stored with the old hash refuses a second one
  after the upgrade; with `legacyKeys` off it does not. The stored hash of a new response starts with `r2:`. Two new
  responses from the same person: the second is refused, and two at once end with one stored.

`test/encryption.test.ts`
- Format 2 round trip. Opening fails with another survey id, response id, path, revision id or side, with the prefix
  rewritten to `kv:enc:1:`, and with another key id.
- A format 1 value opens whatever the context; with `readV1` off it is an error under a `pii` question and stays text
  elsewhere.
- In the table itself: a sealed answer copied to another response, to another question of the same response, to
  another repeat item, and from a revision's `after` into the response, each makes loading that response fail.
- `reencrypt`: format 1 to 2 with the counts, a second run changes nothing, mixed keys and formats, revisions,
  contacts, webhooks; with `format: 1` everything is format 1 again and opens with a 0.6-style reader. A row changed
  between the read and the write keeps the newer answers.
- Files: `KVE2` does not open under another file id; a `KVE1` file still reads; `reencrypt` moves both stored and
  external files (`test/file-store.test.ts`).

`test/repository.test.ts` (every database), `test/mysql-sql.test.ts`
- The swap test and both directions of `reencrypt` on SQLite, Postgres and MySQL; the 520-row paging test still passes.
- The MySQL snapshot changes only in the guarded update of `reencrypt`.

`test/serve.test.ts`
- A wrong `KVESTO_SEALED_FORMAT`, `KVESTO_SEALED_V1` or `KVESTO_LEGACY_KEYS` stops the start with a message;
  `reencrypt` follows `KVESTO_SEALED_FORMAT`; a short `KVESTO_SECRET` is warned about once; the secret kept in the
  database still works across restarts.

Also `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, and the sign-in browser tests (`signin.e2e.mjs`,
`team.e2e.mjs`), unchanged and green.

## 6. Order of work

The two halves do not depend on each other, but they ship in the same release.

| # | Work | Where | Model, effort |
| --- | --- | --- | --- |
| K1 | `keys.ts` with `purposeKey`, and its known-answer tests | `src/keys.ts`, `test/keys.test.ts` | Sonnet, low |
| K2 | Sessions, the OIDC flow cookie and the enrollment token on their own keys; no fallback | `oidc.ts`, `workspaces.ts` (`userAuth`, through `sessionOf`), `routes/local-accounts.ts` | Sonnet, medium |
| K3 | Start tokens and file links on their own keys, the old key accepted; the `legacyKeys` option | `abuse.ts`, `uploads.ts`, `context.ts`, `routes/files.ts`, `app.ts` | Sonnet, medium |
| K4 | Respondent hashes: `r2:`, both looked up, the new one stored | `routes/responses.ts` | Opus, medium |
| E1 | No change in behaviour: list every write and read of a sealed value in both repositories and both invitation stores, make the row's ids exist before sealing (`saveResponse`, `savePartialResponse`, the contact inserts), pass the path through `mapAnswerValues`, and confirm that no code moves a sealed string or changes a response's survey (none was found while planning) | `repository.ts`, `shared/repository.ts`, `invitations.ts`, `shared/invitations.ts`, `encryption.ts` | Sonnet, medium |
| E2 | Format 2 in `encryption.ts`: the derived keys, the additional data, `format`, `readV1`, `formatOf`, `KVE2`, both formats read | `encryption.ts`, `test/encryption.test.ts` | Fable, high |
| E3 | The repositories pass the contexts; `reencrypt` by key and format, both directions, with the guarded update; all three dialects | the files of E1, `test/repository.test.ts`, the MySQL snapshot | Opus, high |
| E4 | `KVESTO_SEALED_FORMAT`, `KVESTO_SEALED_V1`, `KVESTO_LEGACY_KEYS`, the short-secret warning, the prefix check for any version | `serve.ts`, `app.ts` | Sonnet, low |
| R | A review of E2 and E3 by a model that did not write them, and one upgrade rehearsed on a copy of a real 0.6 database (SQLite and Postgres): start, read sealed answers, `reencrypt`, `KVESTO_SEALED_V1=off`, then the way back of 3.5 | | Opus, high; the rehearsal is yours |
| D | The docs: the settings table and a new "Upgrading to 0.7" part in `docs/guide/self-hosting.md`, the encryption and secret parts of `packages/server/README.md`, SECURITY.md and `docs/threat-model.md` (what the additional data covers and what it does not), `.env.example` of `create-kvesto`, and the CHANGELOG lines | | Sonnet, low |

Step 2.9 (sealing `users.totp`) can land before or after: before, `reencrypt` moves it to format 2 with the context of
2.2; after, it starts in format 2.

## 7. Release note (draft, for `### Breaking changes`)

> - **Everyone signs in again after the upgrade** (M93). Sessions are now signed with a key of their own, derived from
>   `KVESTO_SECRET`. Upgrade all instances together.
> - **Each use of the secret has its own key** (M93): sessions, the sign-in flow, two-factor setup, start tokens, file
>   links and the "one response per person" hashes. The secret itself does not change, and neither do
>   `sessionSecret`, `signingSecret` and `respondentSecret`. Start tokens and file links made before the upgrade keep
>   working for this release. Earlier "one response" hashes are still recognised (until 1.0); new ones start with
>   `r2:`. `KVESTO_LEGACY_KEYS=off` (`legacyKeys: false`) turns all of that off.
> - **Encrypted values are tied to their place** (M93): a second format, `kv:enc:2:` (files: `KVE2`), authenticates
>   the survey, the response and the question (for a contact or a webhook, its row), so a value copied to another row
>   no longer opens. The old format is still read. Run `kvesto-server reencrypt` once, then set `KVESTO_SEALED_V1=off`.
>   **An older version can't read the new format:** to go back, set `KVESTO_SEALED_FORMAT=1` and run `reencrypt`
>   first. Take a backup before upgrading.
> - `Encryption` (from `createEncryption`): `sealValue`, `openValue`, `sealBytes` and `openBytes` take a context (M93).
> - `kvesto-server` warns when `KVESTO_SECRET` is shorter than 32 characters (M93).

## 8. Decisions

Taken by default (say so if one should go the other way):

1. The keys are derived inside the library, so `createApp()` users get the change too; option names stay.
2. Signing in again at the upgrade, with no grace period.
3. Old respondent hashes are looked up until 1.0; old start tokens and file links are accepted for one release; one
   switch (`legacyKeys`) for all three.
4. New respondent hashes carry `r2:`.
5. The additional data holds the whole path, repeat index included, and the revision and its side.
6. Format 2 uses keys derived from the configured ones, one per kind of value.
7. Contacts, webhook secrets and files get a context as well, not only answers.
8. Format 1 stays readable in this release, is off by default in the next, and goes at 1.0.
9. `reencrypt` writes back only rows that did not change since it read them.
10. A short `KVESTO_SECRET` is warned about, not refused.

For the owner:

- **Which release carries it.** The row says "a release that breaks things anyway". 0.7.0 is the natural one. No
  release has reached npm since 0.3.0 (step 0.7), so there may be few installations to migrate, which is an argument
  for doing it soon.
- **Whether 2 is acceptable** for the people who run it with a team: it is the one effect every user sees.

## 9. Seen while planning, not part of this step

- `webhook_deliveries.payload` is stored as text while a delivery waits. Whether it holds `pii` answers in the clear
  was not checked here.
