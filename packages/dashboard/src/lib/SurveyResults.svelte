<script lang="ts" module>
  import type { HttpStorageOptions, Survey, SurveyResponse, SurveyStorage } from "@kvesto/core";

  export type SurveyResultsProps = {
    /** Show the survey's texts in this locale (falling back to its default). Default: the survey's default locale. */
    locale?: string;
    /** The Kvesto server, for admin actions storage has no method for: with it, a response can be deleted. */
    api?: HttpStorageOptions;
    /** Your own analysis of open text answers (M60): sentiment, topics. It never gets answers to `pii` questions. */
    analyzeText?: import("@kvesto/core").AnalyzeText;
    /** The map for location questions (M76). Without one they are listed as text. */
    mapAdapter?: import("@kvesto/core").MapAdapter;
  } & (
    | {
        /** Load the survey and its responses from storage. Needs `loadSurvey` and `listResponses`. */
        storage: Pick<SurveyStorage, "loadSurvey" | "listResponses">;
        surveyId: string;
        survey?: never;
        responses?: never;
      }
    | {
        /** Or pass the data directly. */
        survey: Survey;
        responses: SurveyResponse[];
        storage?: never;
        surveyId?: never;
      }
  );
</script>

<script lang="ts">
  import ResponseTable from "./ResponseTable.svelte";
  import Analysis from "./Analysis.svelte";
  import QuotaProgress from "./QuotaProgress.svelte";
  import SharedReports from "./SharedReports.svelte";
  import Invitations from "./Invitations.svelte";
  import { apiError, apiRequest } from "./api.js";
  import { responsesToDta, responsesToGeoJson, responsesToR, responsesToSav, responsesToXlsx } from "@kvesto/export";
  import { allQuestions, completionStats, filterResponses, isFileUrl, storedFlags, localizeSurvey, responsesToCsv, summarizeResponses, type Condition, type GridCellSummary, type QuestionSummary } from "@kvesto/core";

  let props: SurveyResultsProps = $props();

  let loaded = $state.raw<{ survey: Survey; responses: SurveyResponse[] } | null>(null);
  let error = $state<string | null>(null);
  let loading = $state(false);

  $effect(() => {
    const { storage, surveyId } = props;
    if (!storage || surveyId === undefined) return;
    if (!storage.listResponses) {
      error = "This storage can't list responses.";
      return;
    }
    loading = true;
    // Another survey may be asked for before this one arrives: an answer that comes late is dropped.
    let current = true;
    Promise.all([storage.loadSurvey(surveyId), storage.listResponses(surveyId)])
      .then(([s, r]) => {
        if (!current) return;
        loaded = s ? { survey: s, responses: r } : null;
        error = s ? null : `Survey "${surveyId}" not found.`;
      })
      .catch((e: Error) => current && (error = e.message))
      .finally(() => current && (loading = false));
    return () => {
      current = false;
    };
  });

  const source = $derived(props.survey ?? loaded?.survey ?? null);
  // Every text in the chosen locale, so the markup below only sees plain strings.
  const survey = $derived(source ? localizeSurvey(source, props.locale) : null);
  // Responses deleted here, left out until the next load.
  let deleted = $state<string[]>([]);
  const deletedSet = $derived(new Set(deleted));
  // Test responses (M77) are kept out of every list by the server; with `api` they can be made, shown and deleted here.
  let testResponses = $state.raw<SurveyResponse[]>([]);
  let showTest = $state(false);
  let testCount = $state(10);
  let testBusy = $state(false);
  let testNote = $state("");
  let testError = $state("");
  const all = $derived([...(props.responses ?? loaded?.responses ?? []), ...(showTest ? testResponses : [])].filter((r) => !deletedSet.has(r.id)));
  async function loadTests() {
    const { api } = props;
    if (!api || !source) return;
    const loadedTests: SurveyResponse[] = [];
    for (let offset = 0; ; offset += 500) {
      const page = await apiRequest<{ items: SurveyResponse[]; total: number }>(
        api,
        "GET",
        `/surveys/${encodeURIComponent(source.id)}/responses?test=only&status=all&limit=500&offset=${offset}`,
      );
      loadedTests.push(...(page?.items ?? []));
      if (!page || page.items.length < 500 || loadedTests.length >= page.total) break;
    }
    testResponses = loadedTests;
  }
  async function testAction(action: () => Promise<string>) {
    testBusy = true;
    testError = "";
    try {
      testNote = await action();
    } catch (e) {
      testError = apiError(e);
    } finally {
      testBusy = false;
    }
  }
  const setShowTest = (on: boolean) =>
    testAction(async () => {
      if (on) await loadTests();
      showTest = on;
      return on ? `${testResponses.length} test ${testResponses.length === 1 ? "response is" : "responses are"} included in the results.` : "";
    });
  const fillTests = () =>
    testAction(async () => {
      const { api } = props;
      if (!api || !source) return "";
      const made = await apiRequest<{ created: number }>(api, "POST", `/surveys/${encodeURIComponent(source.id)}/test-responses`, { count: Math.max(1, Math.min(500, Math.round(testCount) || 1)) });
      if (showTest) await loadTests();
      return `Added ${made?.created ?? 0} test responses. They stay out of the results${showTest ? "" : " unless you show them"}.`;
    });
  const deleteTests = () =>
    testAction(async () => {
      const { api } = props;
      if (!api || !source) return "";
      const gone = await apiRequest<{ deleted: number }>(api, "DELETE", `/surveys/${encodeURIComponent(source.id)}/responses?test=true`);
      testResponses = [];
      return `Deleted ${gone?.deleted ?? 0} test responses.`;
    });
  async function deleteResponse(responseId: string) {
    const { api } = props;
    if (!api || !source) return;
    try {
      await apiRequest(api, "DELETE", `/surveys/${encodeURIComponent(source.id)}/responses/${encodeURIComponent(responseId)}`);
    } catch (e) {
      throw new Error(apiError(e));
    }
    deleted = [...deleted, responseId];
  }
  // The review filter (M78): reviews live on the server, so the responses that match are looked up there by id.
  let reviewStatus = $state("");
  let reviewAssignee = $state("");
  let reviewTag = $state("");
  let reviewIds = $state<Set<string> | null>(null);
  let reviewError = $state("");
  const reviewStatuses = $derived(["new", "in-review", "approved", "rejected", ...(source?.settings?.reviewStatuses ?? [])]);
  $effect(() => {
    const { api } = props;
    const surveyId = source?.id;
    const assignee = reviewAssignee.trim();
    const tag = reviewTag.trim();
    const withTests = showTest;
    if (!api || !surveyId || !(reviewStatus || assignee || tag)) {
      reviewIds = null;
      reviewError = "";
      return;
    }
    let stale = false;
    (async () => {
      const found = new Set<string>();
      for (let offset = 0; ; offset += 500) {
        const query = new URLSearchParams({ status: "all", test: withTests ? "include" : "exclude", limit: "500", offset: String(offset) });
        if (reviewStatus) query.set("review", reviewStatus);
        if (assignee) query.set("assignee", assignee);
        if (tag) query.set("tag", tag);
        const page = await apiRequest<{ items: SurveyResponse[]; total: number }>(api, "GET", `/surveys/${encodeURIComponent(surveyId)}/responses?${query}`);
        for (const r of page?.items ?? []) found.add(r.id);
        if (!page || page.items.length < 500 || found.size >= page.total) break;
      }
      if (!stale) {
        reviewIds = found;
        reviewError = "";
      }
    })().catch((e) => {
      if (!stale) reviewError = apiError(e);
    });
    return () => {
      stale = true;
    };
  });
  // Partial responses (saved progress) are left out of the results unless asked for.
  let includePartial = $state(false);
  const partials = $derived(all.filter((r) => r.status === "partial").length);
  // Filters by hidden field value ("" means any).
  let hiddenFilter = $state<Record<string, string>>({});
  const hiddenOf = (r: SurveyResponse) => ((r.meta?.hidden ?? {}) as Record<string, string>);
  const hiddenValues = $derived(
    (source?.hiddenFields ?? []).map((name) => ({
      name,
      values: [...new Set(all.map((r) => hiddenOf(r)[name]).filter((v): v is string => typeof v === "string"))].sort(),
    })),
  );
  // Filters: dates, one answer, and the hidden fields and partial toggle above.
  let from = $state("");
  let to = $state("");
  let answerQuestion = $state("");
  let answerValue = $state("");
  let crossRow = $state("");
  let crossCol = $state("");
  let view = $state<"summary" | "table" | "analysis">("summary");
  /** Questions an answer filter can pick a value for. */
  const filterable = $derived(
    (survey ? summarizeResponses(survey, []) : [])
      .filter((s) => !s.repeat && s.counts)
      .map((s) => ({ id: s.question.id, title: String(s.question.title), options: s.counts! })),
  );
  const where = $derived.by((): Condition | undefined => {
    const q = filterable.find((f) => f.id === answerQuestion);
    if (!q || !answerValue) return undefined;
    const type = survey ? summarizeResponses(survey, []).find((s) => s.question.id === q.id)?.question.type : undefined;
    // Lists contain the value; single answers equal it (booleans and ratings compare as their typed value).
    if (type === "multiple-choice" || type === "tags" || type === "ranking") return { question: q.id, op: "contains", value: answerValue };
    if (type === "boolean") return { question: q.id, op: "eq", value: answerValue === "true" };
    if (type === "rating" || type === "slider") return { question: q.id, op: "eq", value: Number(answerValue) };
    return { question: q.id, op: "eq", value: answerValue };
  });
  // Responses with a quality flag (M79), which can be left out of the results.
  let leaveOutFlagged = $state(false);
  const flaggedCount = $derived(all.filter((r) => r.status !== "partial" && storedFlags(r).length).length);
  const responses = $derived(
    filterResponses(all, {
      status: includePartial ? "all" : "complete",
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      hidden: hiddenFilter,
      ...(where ? { where } : {}),
    }).filter((r) => (!leaveOutFlagged || !storedFlags(r).length) && (!reviewIds || reviewIds.has(r.id))),
  );
  /** The view as a shared report's settings: the filters in force, the chosen cross-tab, the funnel and the times. */
  const reportConfig = $derived({
    status: includePartial ? ("all" as const) : ("complete" as const),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    ...(Object.values(hiddenFilter).some(Boolean) ? { hidden: Object.fromEntries(Object.entries(hiddenFilter).filter(([, v]) => v)) } : {}),
    ...(where ? { where } : {}),
    ...(leaveOutFlagged ? { excludeFlagged: true } : {}),
    ...(crossRow && crossCol && crossRow !== crossCol ? { crossTabs: [{ row: crossRow, column: crossCol }] } : {}),
    funnel: true,
    timing: true,
    ...(props.locale ? { locale: props.locale } : {}),
  });
  const summary = $derived<QuestionSummary[]>(survey ? summarizeResponses(survey, responses) : []);
  const shownSummary = $derived(view === "summary" ? summary : []);
  /** Download the filtered responses (labels in the shown locale). */
  const hasLocations = $derived(!!source && allQuestions(source).some((q) => q.type === "location"));
  /** Shows one location question's answers on the host's map (an action: it mounts the adapter, and again when the answers change). */
  function showMap(node: HTMLElement, param: { features: ReturnType<typeof responsesToGeoJson>["features"] }) {
    let view = props.mapAdapter?.mount(node, { mode: "view", features: param.features });
    return {
      update(next: { features: ReturnType<typeof responsesToGeoJson>["features"] }) {
        view?.destroy();
        view = props.mapAdapter?.mount(node, { mode: "view", features: next.features });
      },
      destroy: () => view?.destroy(),
    };
  }
  function download(kind: "csv" | "xlsx" | "sav" | "dta" | "r" | "geojson") {
    if (!source) return;
    if (kind === "geojson") {
      save(new Blob([JSON.stringify(responsesToGeoJson(source, responses, { locale: props.locale }))], { type: "application/geo+json" }), `${source.id}.geojson`);
      return;
    }
    if (kind === "r") {
      // R needs two files side by side: the data and the script that labels it.
      const { csv, script } = responsesToR(source, responses, { locale: props.locale });
      for (const [name, text, type] of [[`${source.id}.csv`, csv, "text/csv;charset=utf-8"], [`${source.id}.R`, script, "text/plain;charset=utf-8"]] as const) save(new Blob([text], { type }), name);
      return;
    }
    if (kind === "sav" || kind === "dta") {
      const bytes = (kind === "sav" ? responsesToSav : responsesToDta)(source, responses, { locale: props.locale });
      save(new Blob([bytes as BlobPart], { type: "application/octet-stream" }), `${source.id}.${kind}`);
      return;
    }
    const data =
      kind === "csv"
        ? new Blob([responsesToCsv(source, responses, { locale: props.locale })], { type: "text/csv;charset=utf-8" })
        : new Blob([responsesToXlsx(source, responses, { locale: props.locale }) as BlobPart], {
            type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          });
    save(data, `${source.id}-responses.${kind}`);
  }
  function save(data: Blob, name: string) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(data);
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
  }
  const completion = $derived(survey && partials ? completionStats(survey, all) : null);
  // Quiz scores, as the server worked them out.
  const scores = $derived.by(() => {
    if (!survey?.settings?.quiz) return null;
    const list = responses
      .map((r) => r.meta?.quiz as { score?: number; max?: number; passed?: boolean } | undefined)
      .filter((q): q is { score: number; max: number; passed?: boolean } => typeof q?.score === "number" && typeof q?.max === "number");
    if (!list.length) return null;
    const avg = list.reduce((a, q) => a + (q.max ? q.score / q.max : 0), 0) / list.length;
    const withPass = list.filter((q) => q.passed !== undefined);
    const counts = new Map<number, number>();
    for (const q of list) counts.set(q.score, (counts.get(q.score) ?? 0) + 1);
    return {
      n: list.length,
      average: Math.round(avg * 100),
      passRate: withPass.length ? Math.round((withPass.filter((q) => q.passed).length / withPass.length) * 100) : null,
      distribution: [...counts.entries()].sort((a, b) => a[0] - b[0]).map(([score, count]) => ({ score, count })),
    };
  });
  // Panels around a question, as "Outer / Inner"; untitled panels are left out.
  const groupLabel = (item: QuestionSummary | undefined) =>
    item ? item.panels.flatMap((p) => (p.title ? [p.title] : [])).join(" / ") : "";
  // A grid cell column in a few words: the average, the counts, or how many filled it in.
  const cellText = (cell: GridCellSummary) => {
    if (!cell.answered) return "–";
    if (cell.average !== undefined) return `avg ${cell.average.toFixed(1)}`;
    if (cell.counts) return cell.counts.filter((c) => c.count).map((c) => `${c.label} ${c.count}`).join(" · ");
    return `${cell.answered} answered`;
  };
  const pct = (count: number, total: number) => (total ? Math.round((count / total) * 100) : 0);
  // Ranking bars: first place fills the bar, last place leaves it empty.
  const rankScore = (avg: number, n: number) => (n > 1 && avg > 0 ? Math.round(((n - avg) / (n - 1)) * 100) : 0);

  // Tailwind classes used more than once (prefixed `kv:`; see dashboard.css).
  const mutedClass = "kv:text-ui-muted kv:text-[0.9rem]";
  const metricName = { nps: "NPS", csat: "CSAT", ces: "CES (average)", likert: "Agree" } as const;
  const fieldClass = "kv:font-inherit kv:text-[0.85rem]";
  const viewButton = (on: boolean) =>
    "kv:font-inherit kv:text-[0.85rem] kv:cursor-pointer kv:border kv:text-inherit kv:py-[0.2rem] kv:px-[0.6rem] " +
    (on ? "kv:bg-ui-accent-soft kv:border-ui-accent-line" : "kv:bg-ui-surface kv:border-ui-border-strong");
  const cardClass =
    "kv:bg-ui-surface kv:border kv:border-ui-border kv:rounded-lg kv:p-4 kv:mb-4 kv:max-w-[48rem] kv:print:break-inside-avoid kv:print:border-[#999]";
  const h2Class = "kv:text-[1.05rem] kv:[margin:0_0_0.25rem]";
  const barRow = "kv:grid kv:grid-cols-[10rem_1fr_3rem] kv:gap-2 kv:items-center kv:[margin:0.3rem_0]";
  const bar = "kv:[background:var(--kv-ui-accent-soft,#eef2ff)] kv:rounded-[999px] kv:h-[0.6rem] kv:overflow-hidden";
  const num = "kv:text-end kv:tabular-nums";
  const matrixCell = "kv:py-[0.35rem] kv:px-3 kv:border-b kv:border-b-ui-border";
</script>

<template lang="braceml">
  if loading {
    p.kv-dash-muted class={mutedClass} 'Loading…'
  } else if error {
    p.kv-dash-error class="kv:text-ui-danger kv:whitespace-pre-wrap" '{error}'
  } else if survey {
    .kv-dash-results {
      h1 class="kv:text-[1.5rem] kv:[margin:0_0_0.25rem]" '{survey.title}'
      p.kv-dash-muted class={mutedClass} '{responses.length} responses'
      .kv-dash-filters class="kv:flex kv:flex-wrap kv:gap-3 kv:[margin:0_0_1rem] kv:text-[0.9rem] kv:print:hidden" {
        .kv-dash-views class="kv:flex kv:gap-1" role=group aria-label="View" {
          button type=button class={viewButton(view === 'summary')} aria-pressed={view === "summary"} onclick={() => (view = "summary")} 'Summary'
          button type=button class={viewButton(view === 'table')} aria-pressed={view === "table"} onclick={() => (view = "table")} 'Table'
          button type=button class={viewButton(view === 'analysis')} aria-pressed={view === "analysis"} onclick={() => (view = "analysis")} 'Analysis'
        }
        .kv-dash-exports class="kv:flex kv:gap-1" {
          button type=button class="{fieldClass} kv:cursor-pointer" onclick={() => download("csv")} 'CSV'
          button type=button class="{fieldClass} kv:cursor-pointer" onclick={() => download("xlsx")} 'Excel'
          button.kv-dash-export-sav type=button class="{fieldClass} kv:cursor-pointer" onclick={() => download("sav")} 'SPSS'
          button.kv-dash-export-dta type=button class="{fieldClass} kv:cursor-pointer" onclick={() => download("dta")} 'Stata'
          button.kv-dash-export-r type=button class="{fieldClass} kv:cursor-pointer" onclick={() => download("r")} 'R'
          if hasLocations {
            button.kv-dash-export-geojson type=button class="{fieldClass} kv:cursor-pointer" onclick={() => download("geojson")} 'GeoJSON'
          }
          button type=button class="{fieldClass} kv:cursor-pointer" onclick={() => window.print()} 'Print'
        }
        label class="kv:flex kv:gap-[0.35rem] kv:items-center" {
          span 'From'
          input class={fieldClass} type=date value={from} onchange={(e) => (from = e.currentTarget.value)}
        }
        label class="kv:flex kv:gap-[0.35rem] kv:items-center" {
          span 'To'
          input class={fieldClass} type=date value={to} onchange={(e) => (to = e.currentTarget.value)}
        }
        if filterable.length {
          label class="kv:flex kv:gap-[0.35rem] kv:items-center" {
            span 'Answer'
            select class={fieldClass} aria-label="Question to filter by" value={answerQuestion} onchange={(e) => ((answerQuestion = e.currentTarget.value), (answerValue = ""))} {
              option value="" 'Any question'
              each filterable as f (f.id) {
                option value={f.id} '{f.title}'
              }
            }
          }
          if answerQuestion {
            select class={fieldClass} aria-label="Answer to filter by" value={answerValue} onchange={(e) => (answerValue = e.currentTarget.value)} {
              option value="" 'Any answer'
              each filterable.find((f) => f.id === answerQuestion)?.options ?? [] as o (o.value) {
                option value={o.value} '{o.label}'
              }
            }
          }
        }
        if props.api {
          .kv-dash-review-filter class="kv:flex kv:flex-wrap kv:gap-[0.35rem] kv:items-center" role=group aria-label="Review filter" {
            label class="kv:flex kv:gap-[0.35rem] kv:items-center" {
              span 'Review'
              select.kv-dash-filter-status class={fieldClass} value={reviewStatus} onchange={(e) => (reviewStatus = e.currentTarget.value)} {
                option value="" 'Any status'
                each reviewStatuses as status (status) {
                  option value={status} '{status}'
                }
              }
            }
            label class="kv:flex kv:gap-[0.35rem] kv:items-center" {
              span 'Assigned to'
              input.kv-dash-filter-assignee class={fieldClass} placeholder="id or email" value={reviewAssignee} onchange={(e) => (reviewAssignee = e.currentTarget.value)}
            }
            label class="kv:flex kv:gap-[0.35rem] kv:items-center" {
              span 'Tag'
              input.kv-dash-filter-tag class={fieldClass} value={reviewTag} onchange={(e) => (reviewTag = e.currentTarget.value)}
            }
            if reviewError {
              span.kv-dash-error role=alert class="kv:text-ui-danger" '{reviewError}'
            }
          }
        }
        if flaggedCount {
          label.kv-dash-toggle class="kv:flex kv:gap-[0.35rem] kv:items-center" {
            input.kv-dash-leave-out type=checkbox checked={leaveOutFlagged} onchange={(e) => (leaveOutFlagged = e.currentTarget.checked)}
            span 'Leave out {flaggedCount} flagged {flaggedCount === 1 ? "response" : "responses"}'
          }
        }
        if hiddenValues.some((h) => h.values.length) {
          each hiddenValues as h (h.name) {
            label class="kv:flex kv:gap-[0.35rem] kv:items-center" {
              span '{h.name}'
              select class={fieldClass} value={hiddenFilter[h.name] ?? ""} onchange={(e) => (hiddenFilter = { ...hiddenFilter, [h.name]: e.currentTarget.value })} {
                option value="" 'Any'
                each h.values as v (v) {
                  option value={v} '{v}'
                }
              }
            }
          }
        }
      }
      if props.api {
        .kv-dash-test class="kv:flex kv:flex-wrap kv:gap-2 kv:items-center kv:text-[0.9rem] kv:mb-4 kv:print:hidden" {
          label.kv-dash-toggle class="kv:flex kv:gap-[0.35rem] kv:items-center" {
            input.kv-dash-show-test type=checkbox checked={showTest} disabled={testBusy} onchange={(e) => setShowTest(e.currentTarget.checked)}
            span 'Show test responses'
          }
          label class="kv:flex kv:gap-[0.35rem] kv:items-center" {
            span 'Test responses to add'
            input.kv-dash-test-count class={fieldClass} type=number min=1 max=500 value={testCount} oninput={(e) => (testCount = Number(e.currentTarget.value))}
          }
          button.kv-dash-fill-test type=button class="{fieldClass} kv:cursor-pointer" disabled={testBusy} onclick={fillTests} 'Fill with test data'
          button.kv-dash-delete-test type=button class="{fieldClass} kv:cursor-pointer" disabled={testBusy} onclick={deleteTests} 'Delete test responses'
          if testNote {
            span.kv-dash-muted class={mutedClass} '{testNote}'
          }
          if testError {
            span.kv-dash-error role=alert class="kv:text-ui-danger" '{testError}'
          }
        }
      }
      if view === "analysis" {
        Analysis survey={survey} responses={responses} locale={props.locale} analyzeText={props.analyzeText} bind:rowId={crossRow} bind:colId={crossCol}
      }
      if view === "table" {
        ResponseTable survey={survey} responses={responses} ondelete={props.api ? deleteResponse : undefined} api={props.api}
      }
      if view === "summary" && scores {
        section.kv-dash-card.kv-dash-scores class={cardClass} {
          h2 class={h2Class} 'Scores'
          p 'Average {scores.average}% over {scores.n} scored {scores.n === 1 ? "response" : "responses"}{scores.passRate !== null ? `, ${scores.passRate}% passed` : ""}.'
          each scores.distribution as d (d.score) {
            .kv-dash-bar-row class={barRow} {
              span.kv-dash-bar-label '{d.score} {d.score === 1 ? "point" : "points"}'
              .kv-dash-bar class={bar} > .kv-dash-bar-fill class="kv:bg-ui-accent kv:h-full" style="width: {pct(d.count, scores.n)}%"
              span.kv-dash-num class={num} '{d.count}'
            }
          }
        }
      }
      if view === "summary" && completion {
        section.kv-dash-card.kv-dash-completion class={cardClass} {
          h2 class={h2Class} 'Completion'
          p '{completion.completed} of {completion.started} started responses were completed ({pct(completion.completed, completion.started)}%).'
          label.kv-dash-toggle class="kv:flex kv:gap-[0.4rem] kv:items-center kv:text-[0.9rem]" {
            input type=checkbox checked={includePartial} onchange={(e) => (includePartial = e.currentTarget.checked)}
            span 'Include the {partials} partial {partials === 1 ? "response" : "responses"} in the results'
          }
          h3 class="kv:text-[0.95rem] kv:[margin:0.75rem_0_0.25rem]" 'Where people stop'
          ul.kv-dash-dropoff class="kv:list-none kv:m-0 kv:p-0" {
            each completion.reached as q (q.id) {
              li.kv-dash-bar-row class={barRow} {
                span.kv-dash-bar-label '{q.title}'
                .kv-dash-bar class={bar} > .kv-dash-bar-fill class="kv:bg-ui-accent kv:h-full" style="width: {pct(q.count, completion.started)}%"
                span.kv-dash-num class={num} title="Reached by {q.count} of {completion.started}" '{q.count}'
              }
            }
          }
        }
      }
      each shownSummary as item, i (item.question.id) {
        if groupLabel(item) && groupLabel(item) !== groupLabel(shownSummary[i - 1]) {
          p.kv-dash-group class="kv:font-bold kv:text-[0.95rem] kv:text-ui-text-2 kv:[margin:1.25rem_0_0.5rem] kv:max-w-[48rem]" '{groupLabel(item)}'
        }
        section.kv-dash-card class={cardClass} {
          h2 class={h2Class} '{item.question.title}'
          p.kv-dash-muted class={mutedClass} '{item.answered} answered{item.repeat ? " (counting every item)" : ""}'
          if item.metric {
            p.kv-dash-metric class="kv:text-[1.6rem] kv:font-bold kv:m-0" '{metricName[item.metric.type]}: {item.metric.score}{item.metric.unit === "%" ? "%" : ""}'
            p.kv-dash-muted class={mutedClass} '{item.metric.parts.map((part) => `${part.key} ${part.percent}%`).join(" · ")}'
          } else if item.average !== undefined {
            p 'Average: {item.average.toFixed(1)}'
          }
          if item.counts {
            each item.counts as option (option.value) {
              .kv-dash-bar-row class={barRow} {
                span.kv-dash-bar-label '{option.label}'
                .kv-dash-bar class={bar} > .kv-dash-bar-fill class="kv:bg-ui-accent kv:h-full" style="width: {pct(option.count, item.answered)}%"
                span.kv-dash-num class={num} '{option.count}'
              }
            }
          }
          if item.matrix {
            .kv-dash-matrix-scroll class="kv:overflow-x-auto" > table.kv-dash-matrix class="kv:border-collapse" {
              thead > tr {
                th class={matrixCell} ''
                each item.matrix[0]?.counts ?? [] as col (col.value) {
                  th.kv-dash-num class="{matrixCell} {num}" '{col.label}'
                }
              }
              tbody {
                each item.matrix as row (row.value) {
                  tr {
                    th class="{matrixCell} kv:text-start kv:font-normal" '{row.label}'
                    each row.counts as cell (cell.value) {
                      td.kv-dash-num.kv-dash-heat class="{matrixCell} {num} kv:[background:color-mix(in_srgb,var(--kv-ui-accent,#2563eb)_calc(var(--share)_*_0.5),transparent)]" style="--share: {pct(cell.count, row.answered)}%" title="{pct(cell.count, row.answered)}%" '{cell.count}'
                    }
                  }
                }
              }
            }
          }
          if item.grid {
            .kv-dash-matrix-scroll class="kv:overflow-x-auto" > table.kv-dash-matrix class="kv:border-collapse" {
              thead > tr {
                th class={matrixCell} ''
                each item.question.type === "grid" ? item.question.columns : [] as col (col.value) {
                  th class={matrixCell} '{col.label}'
                }
              }
              tbody {
                each item.grid as row (row.value) {
                  tr {
                    th class="{matrixCell} kv:text-start kv:font-normal" '{row.label}'
                    each row.columns as cell (cell.value) {
                      td class={matrixCell} '{cellText(cell)}'
                    }
                  }
                }
              }
            }
          }
          if item.ranking {
            p.kv-dash-muted class={mutedClass} 'Average position, best first'
            each item.ranking as option (option.value) {
              .kv-dash-bar-row class={barRow} {
                span.kv-dash-bar-label '{option.label}'
                .kv-dash-bar class={bar} > .kv-dash-bar-fill class="kv:bg-ui-accent kv:h-full" style="width: {rankScore(option.averageRank, item.ranking.length)}%"
                span.kv-dash-num class={num} title="Ranked first {option.firstPlace}×" '{option.averageRank ? option.averageRank.toFixed(1) : "–"}'
              }
            }
          }
          if item.shares {
            p.kv-dash-muted class={mutedClass} 'Average share of the total, largest first'
            each item.shares as option (option.value) {
              .kv-dash-bar-row class={barRow} {
                span.kv-dash-bar-label '{option.label}'
                .kv-dash-bar class={bar} > .kv-dash-bar-fill class="kv:bg-ui-accent kv:h-full" style="width: {Math.min(100, Math.round(option.percent))}%"
                span.kv-dash-num class={num} '{Math.round(option.average * 10) / 10}'
              }
            }
          }
          if item.maxdiff {
            p.kv-dash-muted class={mutedClass} 'Best-worst score (best minus worst, over the times shown), highest first'
            each item.maxdiff as option (option.value) {
              .kv-dash-bar-row class={barRow} {
                span.kv-dash-bar-label '{option.label}'
                .kv-dash-bar class={bar} > .kv-dash-bar-fill class="kv:bg-ui-accent kv:h-full" style="width: {Math.round((option.score + 1) * 50)}%"
                span.kv-dash-num class={num} title="Best {option.best}×, worst {option.worst}×, shown {option.shown}×" '{option.shown ? option.score.toFixed(2) : "–"}'
              }
            }
          }
          if item.files {
            p.kv-dash-muted class={mutedClass} '{item.fileCount} {item.fileCount === 1 ? "file" : "files"}, latest first'
            ul {
              each item.files as file {
                li {
                  // A stored answer can hold any link: show only http(s), data: and relative ones as links.
                  if isFileUrl(file.url) {
                    if file.type.startsWith("image/") {
                      img.kv-dash-thumb class="kv:block kv:max-w-[12rem] kv:max-h-[5rem] kv:border kv:border-ui-border kv:rounded-[0.25rem] kv:mb-[0.2rem] kv:bg-[#fff]" src={file.url} alt={file.name} loading=lazy
                    } else if file.type.startsWith("audio/") {
                      audio.kv-dash-player class="kv:block kv:w-[min(100%,20rem)] kv:mb-[0.2rem]" src={file.url} controls preload=none aria-label={file.name}
                    } else if file.type.startsWith("video/") {
                      // A respondent's own recording comes with no captions to offer.
                      /* svelte-ignore a11y_media_has_caption */
                      video.kv-dash-player class="kv:block kv:w-[min(100%,20rem)] kv:max-h-48 kv:mb-[0.2rem] kv:rounded-[0.25rem] kv:bg-[#000]" src={file.url} controls preload=none aria-label={file.name}
                    }
                    a href={file.url} download={file.name} target=_blank rel=noopener '{file.name}'
                  } else {
                    span '{file.name}'
                  }
                }
              }
            }
          }
          if props.mapAdapter && item.question.type === "location" {
            .kv-dash-map class="kv:h-72 kv:w-full kv:border kv:border-ui-border kv:rounded-[0.25rem] kv:mb-2" use:showMap={{ features: responsesToGeoJson(source!, responses, { questionId: item.question.id, locale: props.locale }).features }}
          }
          if item.otherTexts {
            p class="kv:m-0 kv:mt-2 kv:text-[0.85rem] kv:opacity-70" 'Typed into "Other"'
            ul.kv-other-texts {
              each item.otherTexts as text {
                li '{text}'
              }
            }
          }
          if item.samples {
            ul {
              each item.samples as sample {
                li '{sample}'
              }
            }
          }
        }
      }
      if props.api && source?.quotas?.length {
        QuotaProgress api={props.api} surveyId={source.id} version={responses.length}
      }
      if props.api && source {
        SharedReports api={props.api} surveyId={source.id} config={reportConfig}
      }
      if props.api && source {
        Invitations api={props.api} surveyId={source.id}
      }
    }
  }
</template>
