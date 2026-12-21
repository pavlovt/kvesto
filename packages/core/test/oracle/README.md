# Test oracle (step 4.6)

Frozen copies of `src/summary.ts`, `src/crosstab.ts`, `src/report.ts`, `src/quality.ts` and `filterResponses` from
`src/table.ts`, as they were before the accumulators of step 4.6 replaced their bodies. Only the import paths were
changed. They are not exported and not built: the property tests (`test/*-stream.test.ts`) compare the new code with
them. Don't edit them, except to follow a deliberate change of output (then say so in the commit).

The server's summary loop of `GET /surveys/{id}/summary` before step 4.6 is copied as `resultsSummary` in
`results.ts`.
