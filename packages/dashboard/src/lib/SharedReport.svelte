<script lang="ts" module>
  import type { DashboardLabels } from "./locales/en.js";

  export type SharedReportProps = {
    /** The Kvesto server's address, and the report's token (from the link's `#token=`). */
    baseUrl: string;
    token: string;
    fetch?: typeof fetch;
    /** Interface texts; English by default (`@kvesto/dashboard/locales/de` has German). */
    labels?: Partial<DashboardLabels>;
  };
</script>

<script lang="ts">
  import type { Report } from "@kvesto/core";
  import { useLabels } from "./labels.js";

  let { baseUrl, token, fetch: doFetch, labels }: SharedReportProps = $props();
  const t = useLabels(() => labels);
  let report = $state<Report | null>(null);
  let error = $state<string | null>(null);

  $effect(() => {
    const run = doFetch ?? globalThis.fetch.bind(globalThis);
    run(`${baseUrl.replace(/\/+$/, "")}/reports/shared`, { headers: { authorization: `Bearer ${token}`, accept: "application/json" } })
      .then(async (res) => {
        if (!res.ok) throw new Error(res.status === 401 ? t("report.linkNotValid") : t("report.couldNotLoad", { status: res.status }));
        report = (await res.json()) as Report;
      })
      .catch((e: Error) => (error = e.message));
  });
  const shown = (n: number | null) => (n === null ? t("report.hiddenFigure") : String(n));
  const share = (count: number | null, answered: number) => (count && answered ? Math.round((count / answered) * 100) : 0);
  const bar = "kv:[background:var(--kv-ui-accent-soft,#eef2ff)] kv:rounded-[999px] kv:h-[0.6rem] kv:overflow-hidden";
  const cardClass = "kv:bg-ui-surface kv:border kv:border-ui-border kv:rounded-lg kv:p-4 kv:mb-4 kv:max-w-[48rem]";
  const h2Class = "kv:text-[1.05rem] kv:[margin:0_0_0.25rem]";
  const cell = "kv:py-[0.35rem] kv:px-3 kv:border-b kv:border-b-ui-border kv:tabular-nums";
</script>

<template lang="braceml">
  if error {
    p.kv-dash-error class="kv:text-ui-danger" '{error}'
  } else if report {
    .kv-dash-report {
      h1 class="kv:text-[1.5rem] kv:[margin:0_0_0.25rem]" '{report.survey.title}'
      if report.base !== undefined {
        p.kv-dash-muted class="kv:text-ui-muted kv:text-[0.9rem]" '{t("report.baseNote", { base: report.base, minimum: report.minimum })}'
      }
      if report.suppressed {
        p.kv-dash-suppressed '{t("report.tooFewResponsesMatch")}'
      }
      each report.questions as q (q.id) {
        section.kv-dash-card class={cardClass} {
          h2 class={h2Class} '{q.title}'
          p.kv-dash-muted class="kv:text-ui-muted kv:text-[0.9rem]" '{t("report.answered", { n: q.answered })}'
          if q.metric {
            p class="kv:text-[1.6rem] kv:font-bold kv:m-0" '{q.metric.type.toUpperCase()}: {q.metric.score}{q.metric.unit === "%" ? "%" : ""}'
          } else if q.average !== undefined {
            p '{t("report.average", { value: q.average.toFixed(1) })}'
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
      each report.crossTabs as ct, ti (ti) {
        if "hidden" in ct {
          section.kv-dash-card.kv-dash-crosstab class={cardClass} {
            p '{t("report.crossTabHidden", { row: ct.row, column: ct.column })}'
          }
        } else {
          section.kv-dash-card.kv-dash-crosstab class={cardClass} {
            h2 class={h2Class} '{t("report.rowByColumn", { row: ct.row.title, column: ct.column.title })}'
            table.kv-dash-matrix class="kv:border-collapse" {
              thead > tr {
                th class="{cell} kv:text-end" ''
                each ct.columns as col (col.value) {
                  th class="{cell} kv:text-end" '{col.label}'
                }
              }
              tbody {
                each ct.rows as row, i (row.value) {
                  tr {
                    th class="{cell} kv:text-start kv:font-normal" '{row.label}'
                    each ct.cells[i] ?? [] as c, j (j) {
                      td class="{cell} kv:text-end" '{c.hidden ? t("report.hiddenFigure") : c.count}'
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
          h2 class={h2Class} '{t("report.wherePeopleStop")}'
          each report.funnel as step (step.id) {
            p class="kv:m-0 kv:text-[0.9rem]" '{t("report.stepReached", { title: step.title, n: shown(step.reached) })}'
          }
        }
      }
      if report.timing {
        section.kv-dash-card class={cardClass} {
          h2 class={h2Class} '{t("report.timeSpent")}'
          each report.timing as tm (tm.kind + tm.id) {
            p class="kv:m-0 kv:text-[0.9rem]" '{t("report.timingLine", { title: tm.title, median: tm.median, mean: tm.mean })}'
          }
        }
      }
    }
  } else {
    p.kv-dash-muted class="kv:text-ui-muted" '{t("report.loading")}'
  }
</template>
