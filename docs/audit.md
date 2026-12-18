# Kvesto Project Analysis & Recommendations Report

> **Closed.** Fixed in M89; what is still open is listed in ROADMAP.md, under "Open items from the audits".

## Executive Summary

**Kvesto** (~55k LOC across 18 packages and 3 apps) has an unusually cohesive, security-conscious architecture: a framework-free and backend-free core (`@kvesto/core`), a single Zod schema driving validation and OpenAPI (`@kvesto/schema`), tri-database support (SQLite, Postgres, MySQL 8), SHA-pinned GitHub Actions, non-root Docker images, and strong security primitives (AES-256-GCM PII encryption, `scrypt`, hash-chained audit logs, SSRF-guarded webhooks, CSV formula defusal).

However, rapid feature expansion through milestones M42–M88 has introduced **sharp boundary omissions, multi-instance concurrency hazards, severe client bundle bloat, and cross-layer contract drift**:

- **Baseline Health:** `pnpm build` (68.1s) and `pnpm typecheck` (21.7s) pass across all 21 workspace units. `pnpm test` fails locally in `@kvesto/server` due to a native `better-sqlite3` ABI mismatch (`NODE_MODULE_VERSION 147` vs active Node `137`).
- **Top Risks Identified:** **7 P0 (Critical)**, **10 P1 (High)**, and **3 grouped P2 (Medium)** findings spanning tenant isolation, multi-instance audit/webhook integrity, non-atomic payment commits, Svelte 5 proxy crashes, a **781 KB** browser bundle, client-side dashboard OOM, and broken `[hidden]` conditional logic in `@kvesto/ui-kits`.

---

## Audit Coverage & Model Allocation

| Track | Scope | Model Tier | Key Yield |
| --- | --- | --- | --- |
| **Baseline** | `pnpm build`, `typecheck`, `test` | Main (`inherit`) | Verified clean build/typecheck; surfaced local `better-sqlite3` ABI mismatch. |
| **Track 1** | Packaging, CI/CD, Docker, Docs | `flash_lite` | Confirmed SHA-pinned Actions & non-root Docker; flagged stale `README.md`/`ROADMAP.md` & `create` exports. |
| **Track 2** | `@kvesto/schema`, `@kvesto/core`, `kvesto` | `pro` | Empirically proved 781 KB Zod bloat, ReDoS `?` bypass, `z.lazy` stack overflow, Markdown C0 XSS, scoring exploit, DOM/media leaks. |
| **Track 3** | `@kvesto/server` (Tri-DB & Threat Model) | `pro` | Found `tokenAuth` cross-workspace escalation, audit PK race, MySQL 64 KB webhook truncation, `reencrypt()` gap, SSRF DNS rebinding, PII `?answer=` oracle. |
| **Track 4** | `@kvesto/editor`, `@kvesto/dashboard`, `apps/*` | `inherit` | Found Svelte 5 `$state` `DataCloneError` crash, dashboard full-dataset client fetch/proxy freeze, `doc.select` preview-wipe churn, `LocalizedText` corruption. |
| **Track 5A** | `import`, `export`, `integrations`, `mcp` | `flash` | Found XLSX zip bomb & dense-array OOM, `piiQuestions` missing `.other`, broken R BOM encoding, 502 retry duplication, MCP prompt-injection & unvalidated args. |
| **Track 5B** | `payments`, `scheduling`, `intercept`, `create`, wrappers, `ui-kits` | `flash` | Found `ui-kits` breaking `[hidden]` & exposing honeypot, premature payment `commit`, `calendly()` failing open without token, React prop drops, Windows `create-kvesto` bug. |
| **Track 6** | Cross-Cutting Synthesis & Roadmap | `pro` | Consolidated findings into 6 systemic root causes and a 3-phase execution roadmap. |

---

## Six Systemic Root Causes

Most individual bugs trace back to six architectural seams where fixing one root cause resolves multiple downstream defects:

```mermaid
flowchart LR
    R1["1. Single-Surface Barrel Exports<br/>(schema -> core -> kvesto)"] --> E1["781 KB bundle, 697 KB ESM,<br/>heavy editor re-validation"]
    R2["2. Client-Heavy Data Processing<br/>(httpStorage.listResponses)"] --> E2["Dashboard & MCP OOM/freeze<br/>on 10k+ responses"]
    R3["3. Tenant & PII Boundary Gaps<br/>(tokenAuth, privacy.ts)"] --> E3["Cross-workspace takeover,<br/>.other PII leaks, ?answer= oracle"]
    R4["4. Premature verifyAnswers.commit<br/>& Volatile Stores"] --> E4["Burned payments/bookings on error,<br/>lost state on restart"]
    R5["5. Tri-DB ~90% Duplication<br/>& Single-Process Guards"] --> E5["MySQL 64 KB truncation, audit PK race,<br/>duplicate HA webhooks"]
    R6["6. Cross-Layer Contract Drift<br/>(Schema / Core / UI / Wrappers)"] --> E6["DataCloneError, broken [hidden],<br/>React prop drops, repeat drift"]
```

---

## Prioritized Weak Points Catalog

### P0 — Critical

#### 1. Cross-workspace privilege escalation in `tokenAuth`
- **Where:** [tokens.ts](../packages/server/src/tokens.ts#L123-L135), [app.ts](../packages/server/src/app.ts#L1047-L1094)
- **Threat Model:** Contradicts [threat-model.md](threat-model.md#L29) (*"`tokenAuth` takes hashed, scoped, expiring tokens"*).
- **Issue:** `tokenAuth` enforces tenant isolation only when `surveyId` is present. On `/workspaces/:workspaceId/members` and `/workspaces/:workspaceId/invitations`, `surveyId` is `undefined`, and `c.req.param("workspaceId")` is never checked against `found.workspaceId`. Any user who creates a personal workspace and mints an `owner` token can manage or take over **any other workspace on the server**.
- **Fix:** Reject requests whenever `c.req.param("workspaceId")` (or workspace header/query) does not equal `found.workspaceId`, and enforce `workspaceOf(c)` inside workspace route handlers as defense-in-depth.

#### 2. Multi-instance audit hash-chain race & silent entry loss
- **Where:** [audit.ts](../packages/server/src/audit.ts#L76-L94), [app.ts](../packages/server/src/app.ts#L608-L627)
- **Threat Model:** Contradicts [threat-model.md](threat-model.md#L35-L36).
- **Issue:** `createAuditLog` serializes `auditTail()` + `appendAudit()` with an in-process JS Promise queue. On multi-instance Postgres/MySQL deployments, concurrent replicas compute the same `seq`, collide on `audit_log.seq` primary key, and `app.ts:624-626` catches and **silently drops** the audit entry.
- **Fix:** Move tail-read, hash chaining, and insert into a single atomic repository transaction (`BEGIN IMMEDIATE` on SQLite, `pg_advisory_xact_lock` on Postgres, row lock on MySQL).

#### 3. Non-atomic `verifyAnswers.commit`, missing `paid` check, & volatile payment/booking stores
- **Where:** [app.ts](../packages/server/src/app.ts#L1355-L1364), [app.ts](../packages/server/src/app.ts#L1553-L1565), [payments/src/index.ts](../packages/payments/src/index.ts#L40-L53), [payments/src/index.ts](../packages/payments/src/index.ts#L400-L421), [scheduling/src/index.ts](../packages/scheduling/src/index.ts#L147-L194)
- **Issue:**
  - `verified()` executes `commit()` **before** `repo.saveResponse()`. If saving fails (`QuotaFullError`, `SurveyFullError`, DB error), the customer's payment/booking is permanently burned.
  - `allowEdit: true` updates re-run `verified()` and fail with `"This payment was already used."`
  - `memoryPaymentStore.claim()` checks `!p || p.claimed` but omits `p.status === "paid"`, allowing a concurrently refunded payment to be claimed.
  - Both `@kvesto/payments` and `@kvesto/scheduling` default to in-memory `Map` stores with no Drizzle-backed durable store in `@kvesto/server`.
- **Fix:** Check `status === "paid"` atomically in `claim()`; commit *after* `saveResponse()` (or inside the same DB transaction with compensating rollback); skip re-claiming unchanged IDs on `allowEdit`; ship Drizzle-backed durable stores in `@kvesto/server` and warn loudly on in-memory stores in production.

#### 4. Svelte 5 deep-proxy `$state` causes `DataCloneError` crashes in Editor
- **Where:** [SurveyEditor.svelte](../packages/editor/src/lib/SurveyEditor.svelte#L108), [document.ts](../packages/editor/src/lib/doc/document.ts#L53), [PropertyPanel.svelte](../packages/editor/src/lib/panels/PropertyPanel.svelte#L132-L209), [ThemePanel.svelte](../packages/editor/src/lib/panels/ThemePanel.svelte#L23)
- **Issue:** `let docState = $state(doc.state)` deeply proxies immutable `SurveyDocument` snapshots. When panels shallow-copy arrays/objects from `view.survey` and pass them back to `doc.updateSurvey` / `doc.updateElement`, Svelte 5 `Proxy` objects enter `doc.current.survey`, causing the next `structuredClone(this.current.survey)` to throw `DataCloneError`.
- **Fix:** Change `SurveyEditor.svelte:108` to `let docState = $state.raw(doc.state)`.

#### 5. Browser bundle bloat & tree-shaking failure (`kvesto.min.js` = 781 KB; tree-shaken ESM = 697 KB)
- **Where:** [schemas.ts](../packages/schema/src/schemas.ts#L15), [schemas.ts](../packages/schema/src/schemas.ts#L2336), [core/src/index.ts](../packages/core/src/index.ts#L1-L147), [i18n.ts](../packages/core/src/i18n.ts#L209-L655), [browser-entry.ts](../packages/kvesto/scripts/browser-entry.ts#L2)
- **Issue:** Empirically measured via esbuild metafile:
  - `import { z } from "zod"` + `export { z }` pulls **264 KB** of `zod/v4/locales/*` (40+ language packs) and **~45 KB** of JSON Schema processors into every client bundle.
  - `i18n.ts` eagerly bundles **~73 KB** of 12+ locale packs.
  - `browser-entry.ts` (`export * from "@kvesto/core"`) pulls **~56 KB** of analytics, linting, diffing, templates, and export code into the respondent `<script>` bundle.
- **Fix:** Use named imports from `"zod"` (or `zod/v4-mini`) and move `surveyJsonSchema()` to `@kvesto/schema/json-schema` (~310–380 KB saved immediately); split `@kvesto/core` into `@kvesto/core/runner`, `@kvesto/core/analytics`, and optional `@kvesto/core/locales/*`; narrow `browser-entry.ts` to runner exports.

#### 6. Dashboard downloads & deep-proxies all responses client-side
- **Where:** [SurveyResults.svelte](../packages/dashboard/src/lib/SurveyResults.svelte#L43-L62), [SurveyResults.svelte](../packages/dashboard/src/lib/SurveyResults.svelte#L156-L164), [ResponseTable.svelte](../packages/dashboard/src/lib/ResponseTable.svelte#L24-L39), [http.ts](../packages/core/src/adapters/http.ts#L114-L124)
- **Issue:** For 10k+ responses, `listResponses` executes 20+ sequential HTTP fetches, wraps all full payloads in deep Svelte `$state` proxies, formats every row eagerly in `ResponseTable` (even though only 25 render), sorts with uncached `localeCompare`, and repeats full-payload pagination solely to collect review-filter IDs.
- **Fix:** Short-term: switch to `$state.raw`, cached `Intl.Collator`, lazy visible-row formatting, and a `Set` for `deleted`. Medium-term: add server-side summary/crosstab endpoints and server-paginated table/review queries when `api` is configured.

#### 7. `@kvesto/ui-kits` breaks `[hidden]` conditional logic, exposes honeypot, & omits new question types
- **Where:** [ui-kits/src/index.ts](../packages/ui-kits/src/index.ts#L18-L126)
- **Issue:**
  - Unconditional `grid` / `inline-flex` on `.kv-question`, `.kv-panel`, `.kv-block`, `.kv-repeat`, and `BUTTONS` overrides browser `[hidden]`, keeping conditionally hidden questions/panels/buttons **visible**.
  - Missing `kv-hp` leaves the anti-spam honeypot input visible; missing `kv-location-map` height collapses maps to `0px`; `BUTTONS` clobbers `.kv-hotspot-region` overlays; all 4 M55 research question types (`constant-sum`, `hotspot`, `card-sort`, `maxdiff`), `recording`, `phone`, and `mask` are unstyled.
- **Fix:** Guard display utilities with `[&:not([hidden])]:grid` / `[&:not([hidden])]:inline-flex`, exclude `.kv-hotspot-region` from `BUTTONS`, add `kv-hp` + all remaining core classes, and expand [kits.test.ts](../packages/ui-kits/test/kits.test.ts) to cover every core question type.

---

### P1 — High

#### 8. PII leakage via `<id>.other`, `?answer=` inference oracle, & unmasked `respondentId`/`meta.hidden`
- **Where:** [privacy.ts](../packages/core/src/privacy.ts#L8-L36), [app.ts](../packages/server/src/app.ts#L1860-L1879), [integrations/src/index.ts](../packages/integrations/src/index.ts#L73), [mcp/src/index.ts](../packages/mcp/src/index.ts#L212-L229)
- **Issue:** `piiQuestions()` omits `${el.id}.other` for `pii: true` choice questions, leaking respondent-typed "Other" text verbatim across API responses, CSVs, webhooks, `@kvesto/integrations`, and `@kvesto/mcp`. Additionally, callers without `response:read-pii` can probe exact PII values via `?answer=<pii_q>:<guess>` before masking runs, and `respondentId` / `meta.hidden` remain unmasked.
- **Fix:** Include `otherKey(el.id)` in `piiQuestions()`; reject `?answer=` filters targeting `pii` questions when `!canReadPii`; mask/omit `respondentId` when `!canReadPii`.

#### 9. OIDC `email_verified`/`sub` gaps & global audit log exposed to any workspace owner
- **Where:** [serve.ts](../packages/server/src/serve.ts#L140-L145), [oidc.ts](../packages/server/src/oidc.ts#L191-L199), [workspaces.ts](../packages/server/src/workspaces.ts#L479-L498), [tokens.ts](../packages/server/src/tokens.ts#L122)
- **Issue:** OIDC sign-in never checks `claims.email_verified === true` or validates non-empty `typeof claims.sub === "string"`. Separately, `"audit:read"` is included in `ROLE_ACTIONS.owner` without restricting it to `siteRole`, allowing any workspace owner to read the **global** `/audit` and `/audit.csv` logs across all workspaces.
- **Fix:** Enforce `email_verified === true` and non-empty string `sub` in `oidc.ts`/`serve.ts`; restrict `"audit:read"` to `siteRole` alongside `"user:manage"` (or scope `/audit` by workspace).

#### 10. Validation & quiz scoring exploits + client/server parity gaps
- **Where:** [validate.ts](../packages/core/src/validate.ts#L182-L187), [scoring.ts](../packages/core/src/scoring.ts#L54-L74), [model.ts](../packages/core/src/model.ts#L326-L328), [model.ts](../packages/core/src/model.ts#L503-L523), [app.ts](../packages/server/src/app.ts#L1548)
- **Issue:**
  - Duplicate values in `multiple-choice`, multi `image-choice`, and multi `matrix` are accepted (`["a","a"]` beats `correctAnswer: ["a","b"]` and multiplies assessment scores arbitrarily).
  - Sending `meta: { timedOut: true }` on timed surveys forces `partial = true` on the server, bypassing all `required` fields and `consent: true` while saving `status: "complete"`.
  - `resetIf` and `defaultExpr` are completely ignored inside repeating panels; `enableIf`, `defaultExpr`, repeat `disabledQuestions`, and `unavailablePick` drift between client and server.
- **Fix:** Reject duplicate picks in `validate.ts` and deduplicate in `scoring.ts`; verify elapsed time via signed `start` token before honoring `timedOut` (and never bypass `consent`); apply `resetIf`/`defaultExpr` inside repeat panels and unify `disabledQuestions`/`unavailablePick` across client and server.

#### 11. ReDoS bypasses, `z.lazy` stack overflow, & `Object.prototype` lookup
- **Where:** [regex.ts](../packages/schema/src/regex.ts#L26-L37), [schemas.ts](../packages/schema/src/schemas.ts#L119-L127), [expression.ts](../packages/core/src/expression.ts#L214-L218), [logic.ts](../packages/core/src/logic.ts#L44-L47), [validate.ts](../packages/core/src/validate.ts#L335)
- **Issue:**
  - `quantifierAt` ignores `?`: `(?:a?a?a?)+` passes `regexRisk` and hangs on 20 chars; polynomial `\d*\d*\d*\d*\d*x` takes 3s on 200 chars (limit is 2000).
  - `SurveySchema.safeParse` hits an uncaught `RangeError: Maximum call stack size exceeded` on deeply nested `Condition`/`RepeatItem` because `superRefine` limit checks run *after* `z.lazy`.
  - Unguarded property lookups (`answers[name]`, `c.value in value`) resolve `Object.prototype` properties (`constructor`, `toString`).
- **Fix:** Handle `?` and adjacent unbounded quantifiers in `regexRisk`; run limit checks in `z.preprocess` before recursive Zod schemas; use `Object.hasOwn` everywhere in `expression.ts`, `logic.ts`, and `validate.ts`.

#### 12. MySQL 64 KB webhook truncation, `reencrypt()` skipping revisions, & DB concurrency races
- **Where:** [mysql/schema.ts](../packages/server/src/mysql/schema.ts#L163), [repository.ts](../packages/server/src/repository.ts#L542-L590), [webhooks.ts](../packages/server/src/webhooks.ts#L141-L147), [app.ts](../packages/server/src/app.ts#L1969-L2017)
- **Issue:**
  - MySQL `webhook_deliveries.payload` uses `TEXT` (64 KB max) for up to 1 MB responses, silently dropping webhooks (`ER_DATA_TOO_LONG`).
  - `reencrypt()` ignores `response_revisions.before`/`after`, breaking key rotation & `answers_as=original`, and loads all responses into RAM.
  - Multi-instance webhook polling lacks `FOR UPDATE SKIP LOCKED` (sending duplicates); `decideResponse` concurrent approvals can skip approval steps; `editAnswers`, `acceptInvitation`, `createWorkspace`, and `signIn` have non-transactional TOCTOU races; SQLite write transactions omit `{ behavior: "immediate" }`; MySQL `locks` risks gap-lock deadlocks.
- **Fix:** Migrate MySQL `payload` to `LONGTEXT`; batch-reencrypt `response_revisions` alongside `responses`/`files`; lease webhook deliveries with `SKIP LOCKED`; wrap state transitions in locked transactions.

#### 13. SSRF DNS-rebinding in `choiceSource`, DoS/OOM vectors, & shutdown/pool stability
- **Where:** [app.ts](../packages/server/src/app.ts#L841-L862), [app.ts](../packages/server/src/app.ts#L1753-L1763), [abuse.ts](../packages/server/src/abuse.ts#L75-L87), [serve.ts](../packages/server/src/serve.ts#L195-L211), [pg/db.ts](../packages/server/src/pg/db.ts#L15-L24)
- **Issue:**
  - `choiceSource` calls `guardOutboundUrl()` then plain `fetch()` (DNS rebinding) and buffers unbounded `res.text()` before checking 2 MB.
  - Public `/quota-check` and `/choice-sources/:name` lack `bodyLimit`; `body.meta` has no depth limit; public `/reports/shared` is unthrottled and buffers all responses in RAM; global email lockout throttles admins from any IP; `clientAddress` picks spoofable `forwarded[0]` when `trustProxy > forwarded.length`; `scrypt` has no concurrency cap.
  - `serve.ts` omits `server.closeIdleConnections()`, stalling shutdown 10s until `process.exit(1)` skips `audit.flush()`/`closeDatabase()`; `createPostgresDb` lacks `pool.on("error", ...)`, crashing Node on idle disconnect.
- **Fix:** Add `getGuarded()` with pinned DNS + streaming cap; apply default global `tooLarge()` + `meta` limits + `/reports/shared` throttling; cap `scrypt` concurrency; fix `clientAddress`; call `closeIdleConnections()` and attach `pool.on("error")`.

#### 14. Invitation single-use bypass, anonymity de-anonymization, & quiz score leak on resume
- **Where:** [app.ts](../packages/server/src/app.ts#L525-L536), [app.ts](../packages/server/src/app.ts#L1566), [app.ts](../packages/server/src/app.ts#L1715-L1721), [invitations.ts](../packages/server/src/invitations.ts#L203-L205)
- **Issue:** Starting partial responses leaves `respondentKey = null`, allowing multiple completions by omitting `X-Kvesto-Invite` on `PATCH`. When `anonymous: true`, `markCompleted` still writes `survey_invites.response_id = saved.id`, linking the contact's PII to the anonymous response. `POST .../resume` returns raw `found.response` without `forRespondent()`, disclosing unreleased manual quiz scores.
- **Fix:** Bind `respondentKey` on partial invite starts; omit `response_id` on `anonymous: true` surveys; wrap `resumeResponse` in `forRespondent()`.

#### 15. XLSX zip bomb / dense-array OOM in `@kvesto/import` & broken R export in `@kvesto/export`
- **Where:** [import/src/read.ts](../packages/import/src/read.ts#L14-L54), [import/src/read.ts](../packages/import/src/read.ts#L72-L99), [export/src/stats.ts](../packages/export/src/stats.ts#L147-L183), [export/src/stats.ts](../packages/export/src/stats.ts#L460-L477)
- **Issue:** `inflate()` reads the full `DecompressionStream` before checking `MAX_IMPORT_BYTES`, `unzip()` enforces no cumulative cap across entries, and `sheetRows()` allocates dense arrays for arbitrary `<row r="1000000000"><c r="ZZZZZZ1">`. In `@kvesto/export`, `responsesToR` writes a UTF-8 BOM alongside `fileEncoding = "UTF-8"` (instead of `"UTF-8-BOM"`), breaking every generated R script (`data[["id"]]` fails on `ï..id`), and `Writer` allocates a separate `Uint8Array`/`DataView` per cell.
- **Fix:** Stream-cap `inflate()` per entry and cumulatively; bound row/col indices; switch R export to `"UTF-8-BOM"` + explicit `colClasses`; buffer `Writer` in 64 KB chunks.

#### 16. Markdown link XSS, `ChoicesSchema` type lie, & Core DOM/Media leaks
- **Where:** [markdown.ts](../packages/core/src/markdown.ts#L18-L21), [schemas.ts](../packages/schema/src/schemas.ts#L315-L321), [render-location.ts](../packages/core/src/render-location.ts#L75), [render-recording.ts](../packages/core/src/render-recording.ts#L107-L153), [element.ts](../packages/core/src/element.ts#L68-L89), [render.ts](../packages/core/src/render.ts#L1546-L1655)
- **Issue:**
  - `isSafeHref` only calls `.trim()`, allowing C0-prefixed `[click](\u0001javascript:...)` XSS links (unlike `files.ts:26`).
  - `ChoicesSchema` casts `{ list }` as `Choice[]` without transforming, throwing `TypeError` in `validateAnswer`/`pipeText` on raw `SurveySchema.parse` output.
  - `MapAdapter.destroy()` is never called; `<kvesto-survey>` never calls `model.dispose()`; `renderRecording` leaks `MediaStream` on error/unmount; `renderGrid` wipes user input on Add/Remove row; `renderMatrix`/`renderRating` don't sync checked state on `refresh`.
- **Fix:** Reuse `files.ts:26` control-char stripping in `isSafeHref`; separate `ResolvedSurvey` or transform `choiceLists`; add `QuestionView.destroy?()` and wire `map.destroy()`, recording cleanup, and `model.dispose()`; sync DOM values incrementally in `renderGrid`/`renderMatrix`/`renderRating`.

#### 17. Editor UX churn, Framework Wrapper bugs, & Extension fragility
- **Where:** [SurveyEditor.svelte](../packages/editor/src/lib/SurveyEditor.svelte#L117-L173), [PropertyPanel.svelte](../packages/editor/src/lib/panels/PropertyPanel.svelte#L20-L21), [react/src/index.ts](../packages/react/src/index.ts#L24-L71), [scheduling/src/index.ts](../packages/scheduling/src/index.ts#L42-L62), [intercept/src/index.ts](../packages/intercept/src/index.ts#L70-L198), [create/src/cli.ts](../packages/create/src/cli.ts#L12-L56)
- **Issue:**
  - Every `doc.select` click re-serializes JSON, re-validates Zod, re-lints, fires `onchange`, and destroys/remounts `SurveyPreview` (wiping typed answers); `PropertyPanel` corrupts `LocalizedText` to `[object Object]` and contradicts `document.ts`/`positions.ts` on repeat depth.
  - `@kvesto/react` `<Survey>` drops `classes`, `recorder`, `kiosk`, `seed`, `challenge`, `answered` onto `<div>` and double-creates models in StrictMode; all 3 wrappers leak `timeLimit` timers during SSR.
  - `calendly()` fails open when `token` is missing (`return true`) and drops `team.calendly.com` `postMessage` due to hardcoded `origin`; `@kvesto/intercept` crashes on sandboxed `localStorage` and doesn't cancel `delaySeconds` on SPA route changes; `create-kvesto` breaks `git commit` on Windows (`shell: true`) and its `embed + docker` Dockerfile never builds/serves Vite.
- **Fix:** Separate `selected` from `currentSurvey` in `SurveyEditor.svelte`; exhaustively type-check React `MODEL_KEYS`/`RENDER_KEYS` and guard SSR timers; fail closed in `calendly()` and derive origin from validated `frame.src`; wrap `localStorage` and cancel timers on `page()`/`identify()` in `intercept`; drop `shell: true` for `git` in `create-kvesto`.

---

### P2 — Medium (Grouped)

18. **Tri-DB duplication & dialect/schema drift:** ~5,000+ LOC copy-pasted across SQLite/Postgres/MySQL; SQLite boolean JSON filter returns `"1"` instead of `"true"` ([repository.ts](../packages/server/src/repository.ts#L224)); `deleteSurvey` orphans `contacts`/`survey_invites` PII; missing DB indexes (`webhook_deliveries`, `surveys.workspace_id`, `api_tokens`, `quota_hits`, `response_revisions`); `PropertyPanel.svelte` (1,542 LOC) omits `signature`, `layout`, `quality`, `reportMinimum`, `reviewStatuses`, `responseEdits`; `migrateSurvey` coerces `NaN`/`0`/`-1`/arrays; `theme.ts` allows `url(...)` exfiltration + global `@layer properties` leak; `MAX_EXPRESSION_DEPTH` rejects 4 nested parens/iifs.
19. **Integration, MCP, & Interop hardening:** `@kvesto/integrations` 502 retries duplicate already-succeeded Google Sheets/Slack targets and lack `fetch` timeouts/redirect guards; `@kvesto/mcp` returns untrusted response text without prompt-injection framing, skips runtime `inputSchema` validation, and uses offset pagination instead of `nextCursor`; `safeCell` misses leading space/newline before `= + - @`; `?draft=true` skips audit logging and gets CORS `*`; default `"kvesto-respondent"` secret; OIDC routes missing from `/openapi.json`; `FILE_URL` unanchored.
20. **Docs, Packaging, & Local DX:** [README.md](../README.md#L13) still describes Kvesto as an *"early skeleton... features are minimal"* despite M42–M88; [ROADMAP.md](../ROADMAP.md#L7-L9) status header lags implementation; [CHANGELOG.md](../CHANGELOG.md#L5) lists only 9 of 18 packages; [packages/create/package.json](../packages/create/package.json) lacks `exports`; standalone [apps/dashboard](../apps/dashboard/src/routes/+page.svelte#L8) omits `api`; conflicting Tailwind utilities (`kv:text-end` + `kv:text-start`) in `Analysis.svelte` and `SharedReport.svelte`; a11y gaps (3 inputs inside 1 `<label>` in `Invitations.svelte`, recording live-region 4×/sec spam).

---

## Phased Improvement Roadmap

### Phase A · Security & Correctness Hotfixes (1–3 Days)
1. **Tenant & PII lockdown:** Enforce `workspaceId` in `tokenAuth`, restrict `/audit*` to `siteRole`, check `email_verified` & `sub` in OIDC, add `${el.id}.other` to `piiQuestions()`, block `?answer=` on `pii` questions without `response:read-pii`, omit `survey_invites.response_id` on `anonymous: true`, and wrap `resumeResponse` in `forRespondent()`.
2. **Exploit patches:** Strip C0 controls in `markdown.ts` `isSafeHref`, guard `Object.hasOwn` in expression/logic/validation, reject duplicate picks in multi-choice/matrix/image-choice & deduplicate in `scoring.ts`, and remove unverified `timedOut` validation bypass.
3. **Crash & default fixes:** Switch `SurveyEditor.svelte` to `$state.raw(doc.state)`, fix `[hidden]` + `kv-hp` + `.kv-hotspot-region` in `@kvesto/ui-kits`, fix `@kvesto/react` `<Survey>` prop forwarding, fail closed in `calendly()`, fix `responsesToR` `UTF-8-BOM`, bound `@kvesto/import` zip/row sizes, add `server.closeIdleConnections()` + `pool.on("error")`, and migrate MySQL `webhook_deliveries.payload` to `LONGTEXT`.

### Phase B · High-Leverage Reliability, Bundle & UX Fixes (1–2 Weeks)
1. **Slash browser bundle by >70%:** Replace `import { z } from "zod"` / `export { z }` with named imports (`zod/v4-mini` or selective classic imports), move `surveyJsonSchema()` to `@kvesto/schema/json-schema`, split `@kvesto/core` runner vs analytics/authoring + lazy locale packs, and narrow `kvesto` `browser-entry.ts`.
2. **Schema, Core & Wrapper polish:** Run depth limits in `z.preprocess` before `z.lazy`, fix `regex.ts` `?` & polynomial rules, fix `ChoicesSchema` `{ list }` type contract, add `QuestionView.destroy?()` (fixing `MapAdapter`, `MediaStream`, `<kvesto-survey>`, payment polling, Calendly listener leaks), fix `renderGrid`/`renderMatrix`/`renderRating` DOM sync, and fix SSR timer leaks across React/Vue/Svelte.
3. **Server & Editor hardening:** Add `getGuarded()` for `choiceSource`, global default `bodyLimit` + `meta` limits + `scrypt` concurrency cap, batch `response_revisions` in `reencrypt()`, fix `decideResponse`/`editAnswers`/`acceptInvitation` races & SQLite `BEGIN IMMEDIATE`, decouple `doc.select` from preview remount in `SurveyEditor.svelte`, add `$effect` abort guards, fix `create-kvesto` Windows `git` & `embed + docker`, and update `README.md`/`ROADMAP.md`/`CHANGELOG.md`.

### Phase C · Strategic Architectural Refactors (3–6+ Weeks)
1. **Tri-DB Repository Consolidation:** Extract a shared Drizzle repository core parameterized by a thin dialect adapter (locking, JSON predicates, column codecs) to eliminate ~5,000+ LOC of copy-paste drift across SQLite, Postgres, and MySQL.
2. **Server-Side Dashboard Aggregation & Streaming Exports:** Add `GET /surveys/:id/summary` and server-paginated/filtered response queries for `@kvesto/dashboard` and `@kvesto/mcp`, plus streaming CSV/XLSX/audit exports and streaming `audit.verify()`.
3. **Horizontal Scaling Primitives:** Move audit hash-chain sequencing into DB-locked transactions, claim webhooks via `FOR UPDATE SKIP LOCKED`, and provide a shared Postgres/Redis `RateLimitStore` option.
4. **Transactional Verification & Durable Extension Stores:** Redesign `verifyAnswers` so `commit()` runs inside/after response persistence with compensating rollback, and ship Drizzle-backed `PaymentStore` and `BookingStore` adapters with webhook event-ID deduplication.
