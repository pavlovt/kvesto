# Plan: Kvesto for AI agents (M92)

How easy is it for a model to write a Kvesto survey, fix it when it is wrong, and drive a Kvesto server? The review
that led here found the happy path good and the feedback loop weak. This plan fixes the loop first, then makes the
format cheaper to read. Every step starts with a test that fails, gets a line under `## Unreleased` in CHANGELOG.md
with M92, and needs no version bump (RELEASING.md: all packages get one version at release). Run `pnpm build`,
`pnpm typecheck`, `pnpm lint` and `pnpm test` before a step is called done. The server, MCP, payments, integrations,
editor and dashboard tests need the fnm Node 24 on `PATH` (see the notes on Node 26).

**Model and effort** follow the rule of [audit-fix-plan-2026-12-18.md](audit-fix-plan-2026-12-18.md): Opus where the
step is a design that is costly to undo, Sonnet where the fix is clear, Haiku for edits with no reasoning in them. A
step marked "ask first" changes a public API or behaviour and waits for a decision. "Plan first" gets a written plan
(Opus) that is approved before any code.

## Phase 1 · The feedback loop (a model that gets it wrong is told how to fix it)

| # | Step | Where | Model, effort | Status |
| --- | --- | --- | --- | --- |
| 1.1 | A question, panel, condition, text or `choices` that matches none of its shapes says what is wrong instead of `Invalid input`: the type is unknown (with a did-you-mean and the SurveyJS-style names such as `radio`), `type` is missing, which field of a known type is bad, how a condition is written. Done through the `error` option of the schema's unions, so the CLI, the server's `400`, the editor and MCP all get it | `schema/src/explain.ts`, `schemas.ts`, `schema/test/messages.test.ts`, `kvesto/test/cli.test.ts` | Sonnet, high | Done. The JSON Schema is unchanged; schema 86, kvesto 10 tests and the whole repo pass |
| 1.2 | Precise paths. For a known type the failure is still reported at the element (`pages.0.elements.0: text "q1": visibleIf: …`), because a union keeps only one issue. Add `surveyIssues(error)` to `@kvesto/schema`: it walks the nested issues and returns `{ path, message }` with the real path (`pages.0.elements.0.visibleIf`), and use it in `kvesto validate`, `validate_survey`, the server's `400` (`app.ts`, `routes/surveys.ts`) and the editor. Keep `error.issues` as it is. Ask first: the `issues[].path` of the server's `400` gets longer | `schema/src/`, `kvesto/src/cli.ts`, `mcp/src/index.ts`, `server/src/app.ts`, `routes/surveys.ts`, `editor/src/lib/` | Sonnet, high |Done. Decided: the server's `400` paths are the precise ones. `surveyIssues` is in `schema/src/explain.ts`; schema 93, kvesto 11, mcp 10, server 498 and editor 131 tests pass |
| 1.3 | Unknown properties. Zod drops a key it doesn't know, so `isRequired: true` passes and does nothing. Plan first: the raw document is needed (the parsed survey has lost the key), so the check is a function over the input, `findUnknownKeys(raw)`, that reuses the schema's shapes, reported by `kvesto validate`, `validate_survey` and the editor's Issues tab as a warning with a did-you-mean (`isRequired` → `required`, `choices[].text` → `label`). Ask first: warn only, or let the server refuse (`strict`) with an option | `schema/src/`, `kvesto/src/cli.ts`, `mcp/src/index.ts`, `editor/src/lib/` | Opus, high (plan); Sonnet, high (code) |Done. Decided: warn only (no `strict` option). `findUnknownKeys` is in `schema/src/unknown-keys.ts` |

## Phase 2 · A format that is cheap to read

| # | Step | Where | Model, effort | Status |
| --- | --- | --- | --- | --- |
| 2.1 | Shrink the JSON Schema (677 KB pretty, 165 KB minified, about 170k tokens): the answer-value union is written out 76 times and the GeoJSON shape 76 times. Emit shared definitions as `$ref` (Zod's `reused: "ref"`, or by hand for these two), serve it minified, and keep `json-schema.test.ts` (Ajv) green. Done when the file is a fraction of its size and every survey the tests accept still validates | `schema/src/json-schema.ts`, `schema/scripts/write-json-schema.mjs`, `schema/test/json-schema.test.ts` | Sonnet, medium |Done. 46 KB minified (127 KB pretty), with `ItemAnswerValue` and `LocationAnswer` as named definitions (`.meta({ id })`), `reused: "ref"` and small or once-used generated definitions written in place; the file is minified |
| 2.2 | `survey_format` takes an optional `type` (one question type, or `condition`, `settings`) and returns only that part with the shared definitions it needs, so an agent can ask for the one thing it is writing. Optional argument, so the tool stays compatible. After 2.1 | `mcp/src/index.ts`, its README and test | Sonnet, medium |Done. Custom `x-` types have no part of their own; the unknown-type error lists the valid ones without a did-you-mean (`closest` isn't exported) |
| 2.3 | Put the explanations in the schema. 4 of about 1,540 properties have a `description`, while `schemas.ts` has 294 doc comments that never reach the JSON Schema, OpenAPI or MCP. Add `.meta({ description })` to the fields a model writes most (`questionBase`, `choices`, `visibleIf`, `validators`, `settings`, and each type's own fields), in the words of the doc comments and with an example value where the format isn't obvious. A test fails if a question type's own field has none. The size of the schema grows: after 2.1 | `schema/src/schemas.ts`, `schema/test/` | Sonnet, high |Done. 69 KB minified. `schema/test/descriptions.test.ts` fails when a question type's field has no description (also checked in the JSON Schema). Sub-objects such as `repeat`, triggers and masks are not covered yet |
| 2.4 | A one-page format reference for models: every question type with its required fields and one minimal example, the condition shapes, and the five mistakes models make (SurveyJS names, `isRequired`, text where `{ "label" }` goes, conditions written as strings, ids with spaces). Generated from the schema and a small examples file, so it can't drift, and each example is validated in a test. Published as `docs/guide/format.md` | `docs/guide/format.md`, `schema/scripts/`, `schema/test/` | Sonnet, high |Done. `schema/scripts/format-doc.mjs` and `format-examples.mjs`, written by the schema build; `schema/test/format-doc.test.ts`; the page is registered in `apps/docs/src/lib/pages.ts` |

## Phase 3 · Where an agent finds things

| # | Step | Where | Model, effort | Status |
| --- | --- | --- | --- | --- |
| 3.1 | `llms.txt` (an index with a line per page) and `llms-full.txt` (the guides in one file) on the docs site, and every page also served as raw Markdown at its URL plus `.md`. Built from `docs/guide` and the package READMEs at build time, the way the site is already prerendered. Needs 2.4 for its first entry | `apps/docs/src/routes/`, `apps/docs/src/lib/pages.ts`, `apps/docs/test/` | Sonnet, medium |Done. `apps/docs/src/lib/llms.ts` and the routes `llms.txt`, `llms-full.txt`, `[page].md`; `apps/docs/test/llms.test.mjs` |
| 3.2 | `create-kvesto` writes an `AGENTS.md` into each project it makes (a short one: what the project is, `npx kvesto validate`, the link to the format page and the common mistakes) | `create/templates/`, `create/test/` | Sonnet, low |Done. `packages/create/templates/AGENTS.md`, written by `scaffold`; the test also checks its mistakes against the headings of `docs/guide/format.md` |
| 3.3 | MCP: an `examples` tool (or resource) that returns a valid survey for a use case (feedback, NPS, quiz, registration), each one checked by a test against `SurveySchema`, and the server's `instructions` text pointing at `survey_format` with a `type`. Prompts and resources stay on the roadmap (M73) | `mcp/src/index.ts`, `create/templates/example/`, `mcp/test/` | Sonnet, medium |Done. A tool `survey_examples` (`mcp/src/examples.ts`): the `customer-feedback`, `nps` and `event-registration` templates of core plus a quiz written there. `create/templates/example/` is untouched |
| 3.4 | Try `@kvesto/mcp` with a real MCP client against a running server (the one thing the roadmap lists as not done), with a model writing a survey from a sentence, and record where it gets stuck. Needs you: a client configured with a token | | Opus, medium (reading the transcript); you run the client | |

## Order

1.2 first, since it finishes what 1.1 started and is small. 2.1 before 2.2 and 2.3 (they change the same file and 2.3
makes it bigger). 1.3 waits for its two questions. 2.4 before 3.1. 3.4 last, because its findings decide what else is
worth doing; add them here as new rows.
