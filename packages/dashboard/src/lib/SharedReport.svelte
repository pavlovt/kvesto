<script lang="ts" module>
  export type SharedReportProps = {
    /** The Kvesto server's address, and the report's token (from the link's `#token=`). */
    baseUrl: string;
    token: string;
    fetch?: typeof fetch;
  };
</script>

<script lang="ts">
  import type { Report } from "@kvesto/core";

  let { baseUrl, token, fetch: doFetch }: SharedReportProps = $props();
  let report = $state<Report | null>(null);
  let error = $state<string | null>(null);

  $effect(() => {
    const run = doFetch ?? globalThis.fetch.bind(globalThis);
    run(`${baseUrl.replace(/\/+$/, "")}/reports/shared`, { headers: { authorization: `Bearer ${token}`, accept: "application/json" } })
      .then(async (res) => {
        if (!res.ok) throw new Error(res.status === 401 ? "This link is not valid any more." : `The report could not be loaded (${res.status}).`);
        report = (await res.json()) as Report;
      })
      .catch((e: Error) => (error = e.message));
  });
  const shown = (n: number | null) => (n === null ? `< ${report?.minimum}` : String(n));
  const share = (count: number | null, answered: number) => (count && answered ? Math.round((count / answered) * 100) : 0);
  const bar = "kv:[background:var(--kv-ui-accent-soft,#eef2ff)] kv:rounded-[999px] kv:h-[0.6rem] kv:overflow-hidden";
  const cardClass = "kv:bg-ui-surface kv:border kv:border-ui-border kv:rounded-lg kv:p-4 kv:mb-4 kv:max-w-[48rem]";
  const h2Class = "kv:text-[1.05rem] kv:[margin:0_0_0.25rem]";
  const cell = "kv:py-[0.35rem] kv:px-3 kv:border-b kv:border-b-ui-border kv:text-end kv:tabular-nums";
</script>

<template lang="braceml">
  if error {
    p.kv-dash-error class="kv:text-ui-danger" '{error}'
  } else if report {
    .kv-dash-report {
      h1 class="kv:text-[1.5rem] kv:[margin:0_0_0.25rem]" '{report.survey.title}'
      p.kv-dash-muted class="kv:text-ui-muted kv:text-[0.9rem]" '{report.base} responses. Groups under {report.minimum} are not shown.'
      if report.suppressed {
        p.kv-dash-suppressed 'Too few responses match this report to show anything.'
      }
      each report.questions as q (q.id) {
        section.kv-dash-card class={cardClass} {
          h2 class={h2Class} '{q.title}'
          p.kv-dash-muted class="kv:text-ui-muted kv:text-[0.9rem]" '{q.answered} answered'
          if q.metric {
            p class="kv:text-[1.6rem] kv:font-bold kv:m-0" '{q.metric.type.toUpperCase()}: {q.metric.score}{q.metric.unit === "%" ? "%" : ""}'
          } else if q.average !== undefined {
            p 'Average: {q.average.toFixed(1)}'
          }
          if q.counts {
            each q.counts as option (option.value) {
              .kv-dash-bar-row class="kv:grid kv:grid-cols-[10rem_1fr_3rem] kv:gap-2 kv:items-center kv:[margin:0.3rem_0]" {
                span '{option.label}'
                .kv-dash-bar class={bar} > .kv-dash-bar-fill class="kv:bg-ui-accent kv:h-full" style="width: {share(option.count, q.answered)}%"
                span.kv-dash-num class="kv:text-end kv:tabular-nums" '{shown(option.count)}'
              }
            }
          }
        }
      }
      each report.crossTabs as t, ti (ti) {
        if "hidden" in t {
          section.kv-dash-card.kv-dash-crosstab class={cardClass} {
            p 'A cross-tab of {t.row} by {t.column} is not shown: too few responses.'
          }
        } else {
          section.kv-dash-card.kv-dash-crosstab class={cardClass} {
            h2 class={h2Class} '{t.row.title} by {t.column.title}'
            table.kv-dash-matrix class="kv:border-collapse" {
              thead > tr {
                th class={cell} ''
                each t.columns as col (col.value) {
                  th class={cell} '{col.label}'
                }
              }
              tbody {
                each t.rows as row, i (row.value) {
                  tr {
                    th class="{cell} kv:text-start kv:font-normal" '{row.label}'
                    each t.cells[i] ?? [] as c, j (j) {
                      td class={cell} '{c.hidden ? `< ${report.minimum}` : c.count}'
                    }
                  }
                }
              }
            }
          }
        }
      }
      if report.funnel {
        section.kv-dash-card class={cardClass} {
          h2 class={h2Class} 'Where people stop'
          each report.funnel as step (step.id) {
            p class="kv:m-0 kv:text-[0.9rem]" '{step.title}: {shown(step.reached)} reached'
          }
        }
      }
      if report.timing {
        section.kv-dash-card class={cardClass} {
          h2 class={h2Class} 'Time spent'
          each report.timing as t (t.kind + t.id) {
            p class="kv:m-0 kv:text-[0.9rem]" '{t.title}: median {t.median} s, mean {t.mean} s'
          }
        }
      }
    }
  } else {
    p.kv-dash-muted class="kv:text-ui-muted" 'Loading…'
  }
</template>
