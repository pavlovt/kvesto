# Threat model

Kvesto is embedded in other systems and collects answers from the public internet. This page lists what it treats
as untrusted, what it defends against, and what it leaves to the system around it. Report gaps as described in
[SECURITY.md](../SECURITY.md).

## The pieces

```
 respondent's browser            host page                Kvesto server               admin
 ┌────────────────────┐   ┌──────────────────────┐   ┌──────────────────────┐   ┌──────────────┐
 │ runner (core)      │◄──│ embed script, iframe │   │ public routes:       │◄──│ editor,      │
 │ renders survey JSON│   │ or <kvesto-survey>   │   │  GET survey, submit, │   │ dashboard,   │
 │ sends answers      │──►│                      │   │  upload, /s/{id}     │   │ API clients  │
 └────────────────────┘   └──────────────────────┘   │ admin routes:        │   └──────────────┘
                                                     │  surveys, responses, │
                                                     │  exports, webhooks   │──► webhook receivers
                                                     └──────────────────────┘
```

## Untrusted inputs

| Input | Who controls it | Defences |
| --- | --- | --- |
| Survey JSON | Anyone who can save a survey, or a file someone imports | Validated by the Zod schema before use. No `eval`: conditions and expressions are data, parsed by Kvesto's own parser with length and depth limits. Regex validators are length-limited, patterns with nested repetition or repeated alternatives (ReDoS) are refused, and patterns are tested only on answers up to 2000 characters. Markdown and HTML in content blocks are escaped unless the host passes a `sanitizeHtml` function. Theme values can't contain `;{}<>\`. Custom question types must be registered by the host. |
| Answers | The respondent (anyone, on public routes) | Re-validated on the server with the same rules as the runner, including conditional logic; answers to hidden questions are dropped; quiz scores are recalculated on the server; the client's `meta.quiz` is ignored; an unreleased score is not returned to the respondent, and with manual release the served survey has no answer keys. Quiz time limits are not enforced by the server. Hidden fields are kept only if the survey declares them, as strings up to 500 characters. |
| Uploaded files | The respondent | Size limits per question and per server, `accept` checked, stored in the database, served with `nosniff`, a sandboxing CSP and as downloads unless they are raster images, PDF or plain text. The real type is read from the bytes (disguised files and polyglots are refused), names lose paths, control characters and bidi overrides, and optional quotas, a `scanFile` hook, orphan clean-up and expiring signed URLs. Only an answer to a file question names a file, and a file is deleted with the last response that mentions it, so one respondent's answer can't take another's file away. |
| Requests to public routes | Anyone | Body size limits and document limits checked before parsing; secure headers; CORS `*` only on these routes; resume tokens are random 256-bit secrets stored only as hashes and compared in constant time; respondent ids are kept as HMACs for `oneResponsePer`. Optional rate limits per address and survey (429 with `Retry-After`), `X-Forwarded-For` trusted only through configured proxies, and per-survey bot friction (honeypot, minimum time from a signed start token, CAPTCHA, duplicate detection). |
| Requests to admin routes | API clients | Every action goes through the host's `authorize` function (`apiKeyAuth` compares keys in constant time; `tokenAuth` takes hashed, scoped, expiring tokens; `oidcLogin` signed session cookies with CSRF checks on writes). Without it the server warns at startup. |
| The embedding page | The site that embeds a survey | The hosted page runs no inline script under a strict CSP; the frame only sends its height and "complete" to its parent, never answers. The embed script accepts messages only from its own frames on the server's origin. |
| Webhook URLs | Admins | HTTPS only; names that resolve to private, loopback or link-local addresses are refused, checked again before each delivery; redirects are not followed. Deliveries are signed (HMAC-SHA256 with a timestamp). |
| Personal data | Respondents | `pii` answers masked in lists, exports and webhooks without `response:read-pii`, also after an editor removes the mark or the question (a response keeps which of its answers were personal: `piiKeys`); anonymous surveys keep no id, identifying hidden fields or client meta; retention purge; respondents can download or delete their response with its token. |
| Spreadsheet exports | Respondents' answers | Cells that a spreadsheet would run as formulas (`= + - @`, tab, CR) are defused in CSV and Excel exports. |

Admin requests are recorded in a hash-chained audit log (`GET /audit`, `app.audit.verify()`), so changes to past
entries are detectable; cutting off the newest entries is only detectable against a hash kept elsewhere.

## What the host is responsible for

- Authentication and authorization of admins: Kvesto calls your `authorize` and `identifyRespondent` functions and
  trusts their answers.
- TLS, and the network in front of the server (a reverse proxy, a WAF).
- Database backups and encryption of the disk.
- The HTML sanitizer, if you allow HTML in content blocks.
- Keeping `KVESTO_SECRET` (`sessionSecret`, `signingSecret`, `respondentSecret`), the encryption keys and API keys
  secret. The secrets must be long and random: each use gets its own key derived from them, which does not make a weak
  one stronger.

## Known limits

- `oneResponsePer: "browser"` is best effort: it relies on an id in the browser's storage.
- Rate limits are off in `createApp` unless set (the `kvesto-server` command turns them on), and the default store is
  per process.
- Encryption at rest (`KVESTO_ENCRYPTION_KEYS`) covers answers to `pii` questions, uploaded files, webhook secrets,
  contacts (email addresses, phone numbers and names) and local accounts' two-factor (TOTP) secrets in `users.totp`,
  and only when the repository has `encryption` keys. It does not cover users' emails, other answers, survey
  definitions, comments, the audit log or the secret kept in the `settings` table: those are plain in the database and
  its backups. Without keys, or with `KVESTO_SEALED_FORMAT=1` (what 0.6 reads), the TOTP secrets are plain JSON in the
  database, and those stored before the keys were set stay plain until `reencrypt` runs. A sealed TOTP secret that the
  server has no key for stops the sign-in with an error: it is never read as "no second factor".
- A sealed value's additional data covers its place: the survey, the response and the path of an answer (with the repeat
  index, and the revision and its side in the edit history), the table, row and column of a contact, webhook secret or
  second factor, and the survey and id of a file (not its response). It stops someone with database access but no key
  from moving a value elsewhere. It does not stop them deleting a value or putting back an older one of the same place,
  and someone with a key can forge any value. Values in format 1 (written before 0.7) stay movable, and can replace
  newer ones, until `reencrypt` has moved them and `KVESTO_SEALED_V1=off` (`readV1: false`) refuses that format.
  The server holds the keys, so a compromised server can read everything; end-to-end encryption is not built yet.
