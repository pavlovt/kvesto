# Step 4.6 · Counting as the pages are read (plan)

Plan for step 4.6 of [audit-fix-plan-2026-12-20.md](../audit-fix-plan-2026-12-20.md) (audit G3, section 3.3 of
[audit-2026-12-20.md](../audit-2026-12-20.md)). Written at `main` after steps 4.1 to 4.5. Nothing here is code yet:
the plan is to be approved first, and each step below names its model.

## The problem

The server reads responses page by page (keyset paging, 500 a page), but then keeps every page:

| Route | What it keeps today | Why |
| --- | --- | --- |
| `GET /surveys/{id}/summary` (`routes/results.ts`) | every response, slimmed to id, status, date, masked answers and `meta.quiz` | `summarizeResponses`, `completionStats` and `quizScores` take an array |
| `GET /reports/shared` (`routes/reports.ts`) | every response, with only the answers the report shows (step 4.3), all answers when `where` is set | `buildReport` takes an array |
| `POST /surveys/{id}/quality/recompute` (`routes/review.ts`) | every completed response, whole | `qualityReport` needs the median of all, and compares each response with all others (O(n²) fingerprints) |

Every one of these reduces the responses to counts, sums and a few samples. The fix is an accumulator API in
`@kvesto/core`: `add(response)` per response, `result()` at the end, with the same output as today's function for the
same responses. Today's functions stay, as thin wrappers over the accumulators, so the dashboard, the tests and
anyone using `@kvesto/core` see no change.

Out of scope: the dashboard's own analysis (`Analysis.svelte`: cross-tab, timing, funnel, trend and text analysis run
in the browser on the responses it loaded; it keeps the array functions), `textAnswers` / `analyzeOpenText` (the
texts themselves are the input), the per-submission quality check (step 4.2, bounded at 500), and the CSV export's
two remaining in-memory parts (the column shape pass and `originalAnswers`), which are listed as a follow-up at the end.

## Rules this keeps

- Core stays backend-free and framework-free: the accumulators are plain synchronous objects. No `setImmediate`, no
  fetch, no Node API; the server does the paging and the yielding between pages.
- Same output for the same input. The old functions become wrappers, and a frozen copy of the old code is the test
  oracle (see Tests).
- Step 2.6 (small-count suppression in shared reports) runs once, in `result()`, on the final counts. Nothing is
  suppressed per page: a count is small or not only when every response has been added.
- Additive public API only: new exports, no changed signature, no format change. CHANGELOG gets lines under Added
  (core) and Changed (server: the three routes no longer hold every response), with M93. No version bump (the plan's
  intro: all packages bump at release).

## The API in core

One shape for all of them:

```ts
export interface Accumulator<T> {
  add(response: SurveyResponse): void;
  /** What the function gives for the responses added so far. Can be called at any time and more than once; it changes nothing. */
  result(): T;
}

/** The order the responses come in. The server reads newest first; the array functions are given oldest first. */
export type FeedOrder = "oldest-first" | "newest-first";
```

| New export | Wrapper kept | Notes |
| --- | --- | --- |
| `summaryAccumulator(survey, { sampleSize = 5, locale, order = "oldest-first" })` → `QuestionSummary[]` | `summarizeResponses` | the survey is localized and walked once, at creation |
| `completionAccumulator(survey, { locale })` → `CompletionStats` | `completionStats` | |
| `quizAccumulator()` → `QuizScores \| null` | `quizScores` | |
| `resultsAccumulator(survey, { status, sampleSize, locale, order, quiz })` → `ResultsSummary` | none (new) | what `GET /summary` returns: routes each response to the summary (if its status matches), the completion (always), the quiz scores, `flagged` and `hidden`; the server feeds it masked, re-signed responses |
| `crossTabAccumulator(survey, rowId, columnId, options)` → `CrossTab \| null` | `crossTab` | |
| `timingAccumulator(survey, locale)` → `TimingSummary[]` | `timingSummary` | |
| `funnelAccumulator(survey, locale)` → `FunnelStep[]` | `funnel` | |
| `trendAccumulator(survey, questionId, period)` → `TrendPoint[]` | `metricTrend` | |
| `reportAccumulator(survey, config, minimumOverride)` → `Report` | `buildReport` | applies the report's filter per response (the predicate of `filterResponses`, factored out as `responseMatches(r, filter)`), and `excludeFlagged` |
| `qualityRecount(survey)` (two passes, below) | `qualityReport`, `medianSeconds` | |

Names: `…Accumulator` rather than `createSummary` / `createReport`, because `createReport` is already a route and a
store method in the server, and the noun style matches the existing streaming helper `csvWriter`.

Files: the summary's per-type accumulation goes into a new `packages/core/src/summary-stream.ts` (summary.ts is
already 478 lines), and `summarizeResponses` in `summary.ts` becomes the wrapper. The others live next to their
functions (`crosstab.ts`, `report.ts`, `quality.ts`). Exports are added to `src/index.ts`.

## How each figure is counted

`n` is the number of responses, `Q` the questions, `k` the sample size.

| Figure | Kept while adding | Memory | Exact? |
| --- | --- | --- | --- |
| `answered`, option counts (choice, dropdown, boolean, rating, tags, image-choice, hotspot) | a count per option | O(options) | yes |
| matrix and card-sort cells | a count per row × column | O(rows × columns) | yes |
| grid | per row: `answered`; per row × column: `answered`, a number sum and count, option counts | O(rows × columns × options) | yes |
| ranking | per choice: sum of positions, how many ranked it, first places | O(choices) | yes (integers) |
| constant-sum | per choice: sum of shares; the number of records | O(choices) | yes in oldest-first order (see floats) |
| MaxDiff | per choice: shown, best, worst | O(choices) | yes |
| averages (rating, slider, text and comment with a number mask, computed, grid number columns) | sum and count | O(1) | see floats |
| rating `metric` (NPS, CSAT, CES, Likert) | a count per numeric value given (a `Map`, not the option tally, because a stored number outside the scale or not whole still counts in `nums` today) | O(distinct values) | yes; `ratingMetric` gets a twin that takes the counts, and the old one calls it |
| samples, `otherTexts`, files, custom tags, location, barcode, multi-text | the newest `k` values (see "Samples") | O(k) | yes |
| `fileCount` | a count | O(1) | yes |
| completion (`started`, `completed`, `reached`) | per response: the furthest question and `resolveLogic` once, then `count[i]++` for every question it reached and was shown | O(Q) | yes |
| quiz scores | `n`, the sum of `score / max`, pass counts, a count per score | O(distinct scores) | yes in oldest-first order |
| `flagged` | a count | O(1) | yes |
| `hidden` (values per hidden field) | a set per field | O(distinct values) | yes; see "What stays O(n)" |
| cross-tab | the count matrix and `base` | O(rows × columns) | yes; percentages, expected counts, the z tests and chi-square are all computed from the matrix in `result()`, as today |
| funnel | a count per furthest page, summed from the end in `result()`; the total for the first `previous` | O(pages) | yes |
| trend | per period: a count per value | O(periods × values) | yes |
| timing mean, median, p90 | per page and question: a count per distinct time (`Map<number, number>`), sorted in `result()`; percentiles read by rank from the cumulative counts with today's interpolation | O(distinct times) | yes |
| quality median | the same kind of histogram of `totalSeconds` | O(distinct totals) | yes |
| quality duplicates | the fingerprints of the responses inside one duplicate window (below) | O(responses per window) | yes |

### Samples

Today a sample is `values.slice(-k).reverse()` over the values in input order (oldest first, the items of a repeating
panel in item order), so it is the newest `k`, newest first. One helper, `tail(k, order)`, keeps them: each response
pushes its own values in item order; in `oldest-first` it is a ring buffer of the last `k`, reversed in `result()`; in
`newest-first` it takes each response's values from the last item backwards and stops at `k`. Both give exactly
today's list. Formatting (`formatLocation`, the barcode text, the multi-text join) stays as today, on the kept values.

Two quirks are kept on purpose: `sampleSize` 0 means "all" today (`slice(-0)` is the whole array), and a negative one
drops the oldest. Both keep every value (O(n)) and are only reachable through `summarizeResponses` or by passing them;
`buildReport` passes 0 today, so the report accumulator gets an internal "no samples" switch instead and keeps none.

### Floats

A sum added in another order can differ in its last bit. In `oldest-first` order (every wrapper) the sums are added in
today's order, so the wrappers are bit-for-bit the same. The server will feed newest first, so its unrounded averages
(and constant-sum shares, quiz `average` before rounding, timing means before rounding) can differ from today's by
about 1e-15 relative, and only for numbers that aren't whole (whole numbers add exactly up to 2^53). Rounded outputs
could flip only on an exact .x5 boundary. Decision taken: accept it (no compensated summation, no reversed feed); the
tests compare those fields with a tolerance on the newest-first path.

### Custom question types

`QuestionTypeDefinition.summarize(question, values)` takes every value of the question at once. Decision taken: a
custom type with `summarize` keeps its values (O(answers to that question), in today's order), so its output is the
same; one without `summarize` gets a tail like text. An incremental hook (`summary?(question) => { add(value), result() }`)
would make it O(1) but is a public addition: left for later, see "Owner decisions". On the server today no custom type
is registered unless the host registers one, so this costs nothing by default.

## What stays O(n), and the bounds

- Per summary: O(Q × options + Q × k), plus the distinct hidden values and the values of custom types with `summarize`.
- Per report: O(Q × options + cross-tab cells + distinct times per page and question). Nothing per response.
- Per recount: O(distinct totals + the fingerprints of one duplicate window + the ids flagged duplicate).

The medians and percentiles stay exact. A histogram holds one entry per distinct value, never more than one per
response, so it is never worse than today's sorted array and is usually far smaller: the runner rounds times to 0.1 s
(`model.ts`), so a page's times rarely have more than a few thousand distinct values. A hostile client can send unique
floats, which brings it back to O(n) for that page, the same as today. A fixed-size sample (reservoir) or a sketch
(KLL, t-digest) would bound it but makes the figures approximate and, for a reservoir, random; decision taken: not
now, exact histograms, and revisit only if a measurement shows a problem.

The `hidden` lists are O(distinct values) and they are also in the response body, so a hidden field carrying a unique
id per respondent makes both O(n). Unchanged by this step; see "Owner decisions".

## Quality recount in two passes

Today `qualityReport` takes the median of all completed responses first, then flags each one, comparing it with every
other one for duplicates. `qualityRecount(survey)` keeps the two steps apart:

1. **Pass 1, `add(r)`**: the histogram of `totalSeconds` (for the median, with today's minimum of 5), and the
   duplicate check. It needs the responses newest first by time (the server's order). It keeps the fingerprints of
   the responses read in the last `duplicateWindowMinutes` (default 60) in a `Map<fingerprint, {id, at}[]>`. Reading
   an older response `o` at time `t`: every kept entry with the same fingerprint and `at - t <= window` is a
   duplicate of `o` (the later one is flagged, as today); an entry with the same `at` also makes `o` a duplicate (today's
   `<=` flags both of two equal times); entries with `at - t > window` are dropped. A response with no answers is
   never flagged, a partial one is skipped, and a `createdAt` that does not parse never matches (today `NaN <= x` is
   false). Out of pass 1 come the median and the set of ids flagged duplicate.
2. **`finish()`** returns `{ median, check(r) }`, and pass 2 calls `check(r)` per response: `qualityFlags` with the median
   and a new optional `QualityContext.duplicate?: boolean` (an additive field; `others` keeps working).

The full fingerprint string is kept, not a hash, so a collision can't flag a response; the memory is the fingerprints
of one window. A survey with a very wide window (a year) goes back towards O(n) memory, but no longer O(n²) time.

The wrapper `qualityReport(survey, responses)` sorts a copy by `Date.parse(createdAt)` (then id) for pass 1, and
builds its `Map` in the input order, so it returns exactly what it returns today. `medianSeconds` becomes a wrapper over
the histogram.

The route reads twice: pass 1 over every completed response, then pass 2 again page by page, writing `meta.quality` as
it goes. Pass 2 skips responses newer than the first one pass 1 read (a response that came in between was checked at
submission and has no place in the pass-1 window), so `checked` and `flagged` are over the same set. A response edited
or deleted between the passes is checked as it is then (or skipped); this is the same race the route has today between
reading and writing. Pass 1 asserts that times don't increase (the stored `createdAt` is the server's own ISO time on
every path that writes responses: checked in step 4.6d before relying on it); an out-of-order row makes the route fall
back to the in-memory `qualityReport` for that run and log a warning, so a wrong order never gives wrong flags.

## How the server feeds it

The keyset cursor already exists in all three dialects: `listResponsesPage(surveyId, { limit, offset, after, ...filter })`
pages by `(createdAt desc, id desc)` in `repository.ts` (SQLite) and `shared/repository.ts` (Postgres and MySQL), on
the `responses_survey_id_idx (survey_id, created_at)` index. So no repository method, no migration and no MySQL
snapshot change is needed. One helper replaces the four copies of the loop:

```ts
// src/app-helpers.ts
/** The responses of a survey a page at a time, newest first, letting other requests run between pages. */
export async function* responsePages(repo: Repository, surveyId: string, filter: ResponseFilter, pageSize = 500): AsyncGenerator<SurveyResponse[]>
```

- `GET /summary`: `resultsAccumulator(survey, { status: filter.status, sampleSize: 5, locale, order: "newest-first", quiz })`,
  every status read (the completion counts partial ones), each response masked and re-signed and then added; nothing
  kept. The `read.reverse()` goes. The ten-second `memo` and its key stay as they are.
- `GET /reports/shared`: `reportAccumulator(survey, config, minimum)`, each page added. `reportReader` (step 4.3) is
  no longer needed, since the accumulator keeps no answers; it is removed with its test, and a test that the report
  equals `buildReport` over the same responses takes its place. The 15-second `memo` stays.
- `POST /quality/recompute`: the two passes above.
- The CSV export keeps its own `pull` stream (it already streams); its shape pass may use the helper.

A repository that isn't one of the three (a host's own `Repository`) only needs `listResponsesPage` with `after`, which
the interface already requires.

## Tests

1. **Oracle.** Before any change, today's `summary.ts`, `report.ts`, `crosstab.ts` and `quality.ts` are copied, as
   they are, into `packages/core/test/oracle/` (not exported, not built), so the old behaviour stays available after
   the wrappers replace it.
2. **Property tests** (`fast-check`, already a dev dependency of core) in `packages/core/test/summary-stream.test.ts`,
   `report-stream.test.ts`, `quality-stream.test.ts`:
   - surveys: a fixed set covering every question type, `other`, grid `addRows`, nested repeating panels, metric
     ratings, quiz settings, hidden fields, `visibleIf`, several pages, a custom type with and without `summarize`;
   - responses: `generateResponses(survey, { count, seed })` mixed with arbitrary values (wrong types, `""`, `null`,
     unknown choice values, out-of-range and non-whole numbers, empty arrays), random status, `createdAt` with ties,
     with values exactly one window apart, and invalid dates, random `meta.timings`, `meta.quiz`, `meta.quality`;
   - for each function: the wrapper deep-equals the oracle (exact); the accumulator fed newest first equals the oracle
     (exact, except the unrounded float fields listed under "Floats", within 1e-9 relative); `result()` after a prefix
     equals the oracle over that prefix; `result()` twice gives the same;
   - reports: counts near the minimum on purpose, so the suppression of step 2.6 is exercised; cross-tabs with hidden
     cells and totals.
3. **Existing tests** stay green with no change: `summary.test.ts`, `report.test.ts`, `report-suppression.test.ts`,
   `crosstab.test.ts`, `quality.test.ts`, the server's `api.test.ts`, `reports.test.ts`, `quality.test.ts`.
4. **Server.** In `api.test.ts`: the summary of 1,201 responses (three pages, with partial ones and a filter) equals
   `summarizeResponses` + `completionStats` + `quizScores` over the same responses; the recompute over 1,201 with
   duplicates across a page boundary and two at the same time gives the flags `qualityReport` gives; a response added
   between the passes is not counted. `responsePages` gets a test at 0, 500, 501 and with ties in `createdAt`, on
   SQLite and pglite (MySQL needs no snapshot change, since no SQL changes).
5. **Memory.** One measurement, reported in the step's status and not committed: heap after the summary and the report
   of 100,000 generated responses, before and after. Expected: from hundreds of MB to a few MB.

## Risks

- Equivalence in a corner nobody tested: the oracle and the generated garbage values are the guard; the old functions
  stay as wrappers, so the dashboard and library users run the new code too, and any difference shows in their tests.
- The float order on the server path (above): differences in the last bit of unrounded averages.
- The output order of lists must come from the survey or an explicit sort, never from the order a `Map` was filled
  in: checked per figure (`hidden` is sorted, `distribution` sorted by score, trend periods sorted, ranking and MaxDiff
  sorted with a stable sort over the choices in survey order).
- Quality: the two passes see a moving table (edits, deletes, new responses); handled as above, never worse than today.
- The window map in the recount grows with the window; a wide window on a busy survey brings memory back to O(n).
- `hidden` and custom `summarize` stay O(n) (owner decisions).
- Response time: same reads for the summary and the report; the recount reads twice but loses the O(n²) comparison.

## Order of work

| # | Work | Model, effort |
| --- | --- | --- |
| 4.6a | Oracle copy; `Accumulator`, `tail`, `summaryAccumulator` with every question type, `summarizeResponses` as wrapper, `ratingMetric` over counts; property tests for the summary | Opus, medium (it sets the pattern; the per-type port is mechanical, the sample order and float rules are not) |
| 4.6b | `completionAccumulator`, `quizAccumulator`, `crossTabAccumulator`, `timingAccumulator`, `funnelAccumulator`, `trendAccumulator` with their wrappers; `resultsAccumulator`; tests | Sonnet, medium |
| 4.6c | `responseMatches` factored out of `filterResponses`; `reportAccumulator` with the 2.6 suppression applied in `result()` unchanged; `buildReport` as wrapper; tests near the minimum | Opus, medium |
| 4.6d | `qualityRecount` (histogram median, the window of fingerprints, `QualityContext.duplicate`); `qualityReport` and `medianSeconds` as wrappers; check that every write path stores the server's `createdAt`; tests with ties and window edges | Opus, high |
| 4.6e | Server: `responsePages`; the summary, report and recompute routes on the accumulators; `reportReader` removed; server tests; the memory measurement; CHANGELOG lines (Added, Changed, M93) | Sonnet, medium |
| 4.6f | Follow-up, optional: the CSV export's shape pass as a union of keys (`columnShape` per response is small but kept for every response), and `originalAnswers` read per page instead of as one map | Sonnet, medium |

4.6a comes first (the others reuse `tail`, the counts and the oracle). 4.6b, 4.6c and 4.6d can then go in any order;
4.6c needs 4.6a and the cross-tab, timing and funnel parts of 4.6b. 4.6e needs all of them. Each step runs
`pnpm build`, `pnpm typecheck`, `pnpm lint` and `pnpm test` before it is called done.

## Owner decisions

None of these blocks the plan; each has a default that keeps today's behaviour.

1. **Hidden-field values in the summary** are kept and returned whole (O(distinct values), also in the response body).
   Cap them (say 1,000 per field, with a `truncated` flag in `ResultsSummary`)? That changes the API. Default: no cap.
2. **An incremental summary hook for custom question types** (a public addition to `QuestionTypeDefinition`). Default:
   not added; a custom type with `summarize` keeps its values.
3. **Approximate percentiles** (a sketch with a fixed size) instead of exact histograms. Default: exact; only if a
   measurement shows the histograms too big.

Taken by default (say if any is wrong): the `…Accumulator` names; the server feeds newest first and accepts last-bit
float differences in unrounded averages; no repository or SQL change (the keyset cursor is enough); `reportReader`
removed; the recount reads the table twice and falls back to the in-memory path if the order is ever wrong.
