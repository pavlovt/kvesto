<script lang="ts">
  import { analyzeOpenText, crossTab, crossTabQuestions, funnel, metricTrend, textAnswers, textFrequencies, textQuestions, timingSummary, allQuestions, type AnalyzeText, type TextAnalysis, type Survey, type SurveyResponse, type TrendPeriod } from "@kvesto/core";

  let { survey, responses, locale, analyzeText, rowId = $bindable(""), colId = $bindable("") }: { survey: Survey; responses: SurveyResponse[]; locale?: string; analyzeText?: AnalyzeText; rowId?: string; colId?: string } = $props();

  const questions = $derived(crossTabQuestions(survey, locale));
  let period = $state<TrendPeriod>("week");
  const table = $derived(rowId && colId && rowId !== colId ? crossTab(survey, responses, rowId, colId, { locale }) : null);
  const timings = $derived(timingSummary(survey, responses, locale));
  const steps = $derived(funnel(survey, responses, locale));
  const scored = $derived(allQuestions(survey).filter((q) => q.type === "rating" && q.metric));
  let trendId = $state("");
  const trend = $derived(trendId || scored[0]?.id ? metricTrend(survey, responses, trendId || scored[0]!.id, period) : []);
  // Open text (M60): the words and phrases people use, and the host's own analysis on request.
  const textQs = $derived(textQuestions(survey, locale).filter((q) => !q.pii));
  let textId = $state("");
  const activeText = $derived(textId || textQs[0]?.id || "");
  const frequencies = $derived(activeText ? textFrequencies(textAnswers(survey, responses, activeText), { locale: locale ?? survey.defaultLocale, limit: 12 }) : null);
  let analysis = $state<TextAnalysis | null>(null);
  let analysing = $state(false);
  let analysisError = $state<string | null>(null);
  $effect(() => {
    void activeText;
    analysis = null;
    analysisError = null;
  });
  async function analyse() {
    if (!analyzeText || !activeText) return;
    analysing = true;
    analysisError = null;
    try {
      analysis = await analyzeOpenText(survey, responses, activeText, analyzeText, { locale });
    } catch (e) {
      analysisError = e instanceof Error ? e.message : String(e);
    } finally {
      analysing = false;
    }
  }
  const pctText = (p: number) => (p < 0.001 ? "< 0.001" : p.toFixed(3));
  const fieldClass = "kv:font-inherit kv:text-[0.85rem]";
  const cardClass = "kv:bg-ui-surface kv:border kv:border-ui-border kv:rounded-lg kv:p-4 kv:mb-4 kv:max-w-[48rem] kv:print:break-inside-avoid";
  const h2Class = "kv:text-[1.05rem] kv:[margin:0_0_0.25rem]";
  const cell = "kv:py-[0.35rem] kv:px-3 kv:border-b kv:border-b-ui-border kv:text-end kv:tabular-nums";
  const cellStart = "kv:py-[0.35rem] kv:px-3 kv:border-b kv:border-b-ui-border kv:text-start kv:tabular-nums";
  const mark = (differs?: "higher" | "lower") => (differs === "higher" ? " ▲" : differs === "lower" ? " ▼" : "");
</script>

<template lang="braceml">
  .kv-dash-analysis {
    section.kv-dash-card.kv-dash-crosstab class={cardClass} {
      h2 class={h2Class} 'Cross-tab'
      p class="kv:text-ui-muted kv:text-[0.9rem]" 'Rows are percentages of the row. ▲ ▼ mark a column whose share is higher or lower than in the other columns (95% level).'
      .kv-dash-crosstab-pick class="kv:flex kv:flex-wrap kv:gap-3 kv:mb-2" {
        label class="kv:flex kv:gap-[0.35rem] kv:items-center" {
          span 'Rows'
          select class={fieldClass} aria-label="Rows" value={rowId} onchange={(e) => (rowId = e.currentTarget.value)} {
            option value="" 'Pick a question'
            each questions as q (q.id) {
              option value={q.id} '{q.title}'
            }
          }
        }
        label class="kv:flex kv:gap-[0.35rem] kv:items-center" {
          span 'Columns'
          select class={fieldClass} aria-label="Columns" value={colId} onchange={(e) => (colId = e.currentTarget.value)} {
            option value="" 'Pick a question'
            each questions as q (q.id) {
              option value={q.id} '{q.title}'
            }
          }
        }
      }
      if table {
        p.kv-dash-base class="kv:text-ui-muted kv:text-[0.9rem]" 'Base: {table.base} {table.base === 1 ? "response" : "responses"} that answered both.'
        .kv-dash-matrix-scroll class="kv:overflow-x-auto" > table.kv-dash-matrix class="kv:border-collapse" {
          thead > tr {
            th class={cell} ''
            each table.columns as col (col.value) {
              th class={cell} '{col.label}'
            }
            th class={cell} 'Total'
          }
          tbody {
            each table.rows as row, i (row.value) {
              tr {
                th class="{cellStart} kv:font-normal" '{row.label}'
                each table.cells[i] ?? [] as c, j (j) {
                  td.kv-dash-num class={cell} title="{c.count} (expected {c.expected}){c.p !== undefined ? `, p = ${pctText(c.p)}` : ''}" '{c.rowPercent}%{mark(c.differs)}'
                }
                td.kv-dash-num class={cell} '{table.rowTotals[i]}'
              }
            }
          }
        }
        if table.chiSquare {
          p.kv-dash-chi class="kv:text-[0.9rem]" 'Chi-square {table.chiSquare.statistic.toFixed(2)}, {table.chiSquare.df} degrees of freedom, p = {pctText(table.chiSquare.p)}{table.chiSquare.p < 0.05 ? " (the questions are related)" : " (no relation shown)"}.{table.chiSquare.smallCells ? ` ${table.chiSquare.smallCells} cells expect fewer than 5 answers: read it with care.` : ""}'
        } else if table.base {
          p class="kv:text-ui-muted kv:text-[0.9rem]" 'No significance test: a question allows several answers, or a question has only one answer given.'
        }
      }
    }
    if textQs.length {
      section.kv-dash-card.kv-dash-text class={cardClass} {
        h2 class={h2Class} 'Open text'
        select class={fieldClass} aria-label="Text question" value={activeText} onchange={(e) => (textId = e.currentTarget.value)} {
          each textQs as q (q.id) {
            option value={q.id} '{q.title}'
          }
        }
        if frequencies && frequencies.n {
          p class="kv:text-ui-muted kv:text-[0.9rem]" '{frequencies.n} answers. Most used words:'
          ul.kv-dash-words class="kv:list-none kv:m-0 kv:p-0 kv:flex kv:flex-wrap kv:gap-2" {
            each frequencies.words as w (w.term) {
              li.kv-dash-word class="kv:text-[0.9rem]" '{w.term} ({w.count})'
            }
          }
          if frequencies.phrases.length {
            p class="kv:text-ui-muted kv:text-[0.9rem] kv:mb-0" 'Phrases:'
            ul.kv-dash-phrases class="kv:list-none kv:m-0 kv:p-0 kv:flex kv:flex-wrap kv:gap-2" {
              each frequencies.phrases as w (w.term) {
                li.kv-dash-phrase class="kv:text-[0.9rem]" '{w.term} ({w.count})'
              }
            }
          }
        } else {
          p class="kv:text-ui-muted kv:text-[0.9rem]" 'No text answers yet.'
        }
        if analyzeText {
          button.kv-dash-analyse type=button class="{fieldClass} kv:cursor-pointer" disabled={analysing} onclick={analyse} '{analysing ? "Analysing…" : "Analyse with your tool"}'
        }
        if analysisError {
          p.kv-dash-error class="kv:text-ui-danger" '{analysisError}'
        }
        if analysis {
          .kv-dash-analysis-result class="kv:mt-2 kv:text-[0.9rem]" {
            if analysis.sentiment {
              p.kv-dash-sentiment class="kv:m-0" 'Positive {analysis.sentiment.positive}, neutral {analysis.sentiment.neutral}, negative {analysis.sentiment.negative}'
            }
            if analysis.topics {
              ul.kv-dash-topics class="kv:list-none kv:m-0 kv:p-0" {
                each analysis.topics as t (t.label) {
                  li '{t.label} ({t.count})'
                }
              }
            }
            if analysis.notes {
              each analysis.notes as n (n) {
                p class="kv:m-0" '{n}'
              }
            }
          }
        }
      }
    }
    section.kv-dash-card.kv-dash-funnel class={cardClass} {
      h2 class={h2Class} 'Where people stop'
      each steps as step (step.id) {
        p class="kv:m-0 kv:text-[0.9rem]" '{step.title}: {step.reached} reached{step.dropPercent ? `, ${step.dropPercent}% left before it` : ""}'
      }
    }
    if timings.length {
      section.kv-dash-card.kv-dash-timing class={cardClass} {
        h2 class={h2Class} 'Time spent'
        .kv-dash-matrix-scroll class="kv:overflow-x-auto" > table.kv-dash-matrix class="kv:border-collapse" {
          thead > tr {
            th class={cellStart} ''
            th class={cell} 'Answers'
            th class={cell} 'Median s'
            th class={cell} 'Mean s'
            th class={cell} '90th % s'
          }
          tbody {
            each timings as t (t.kind + t.id) {
              tr {
                th class="{cellStart} kv:font-normal" '{t.kind === "page" ? "Page: " : ""}{t.title}'
                td class={cell} '{t.n}'
                td class={cell} '{t.median}'
                td class={cell} '{t.mean}'
                td class={cell} '{t.p90}'
              }
            }
          }
        }
      }
    }
    if scored.length {
      section.kv-dash-card.kv-dash-trend class={cardClass} {
        h2 class={h2Class} 'Score over time'
        .kv-dash-crosstab-pick class="kv:flex kv:flex-wrap kv:gap-3 kv:mb-2" {
          select class={fieldClass} aria-label="Question" value={trendId || scored[0]?.id} onchange={(e) => (trendId = e.currentTarget.value)} {
            each scored as q (q.id) {
              option value={q.id} '{q.title}'
            }
          }
          select class={fieldClass} aria-label="Period" value={period} onchange={(e) => (period = e.currentTarget.value as TrendPeriod)} {
            option value="day" 'By day'
            option value="week" 'By week'
            option value="month" 'By month'
          }
        }
        if trend.length {
          ul class="kv:list-none kv:m-0 kv:p-0" {
            each trend as point (point.period) {
              li class="kv:text-[0.9rem]" '{point.period}: {point.metric.score}{point.metric.unit === "%" ? "%" : ""} ({point.n} {point.n === 1 ? "answer" : "answers"})'
            }
          }
        } else {
          p class="kv:text-ui-muted kv:text-[0.9rem]" 'No answers yet.'
        }
      }
    }
  }
</template>
