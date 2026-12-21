<script lang="ts">
  import { untrack } from "svelte";
  import { MASKED, responseColumns, responseRow, storedFlags, type HttpStorageOptions, type Survey, type SurveyResponse } from "@kvesto/core";
  import ReviewPanel from "./ReviewPanel.svelte";
  import { useLabels } from "./labels.js";
  import type { DashboardLabels } from "./locales/en.js";

  let {
    survey,
    responses,
    pageSize = 25,
    ondelete,
    api,
    server,
    labels,
  }: {
    survey: Survey;
    responses: SurveyResponse[];
    /** Rows per page. */
    pageSize?: number;
    /** Delete a response for good. Without it, there is no Delete button. */
    ondelete?: (responseId: string) => Promise<void>;
    /** The Kvesto server: with it, a response has a Review panel (status, assignee, tags, notes and approvals). */
    api?: HttpStorageOptions;
    /**
     * A server that pages (M90): the rows are read from it a page at a time (newest first), or all at once when the
     * table is sorted another way. `responses` is then not used.
     */
    server?: {
      total: number;
      page(offset: number, limit: number): Promise<SurveyResponse[]>;
      /** Every response (newest first), or only the newest `limit` of them. */
      all(limit?: number): Promise<SurveyResponse[]>;
    };
    /** Interface texts; English by default (`@kvesto/dashboard/locales/de` has German). */
    labels?: Partial<DashboardLabels>;
  } = $props();
  const t = useLabels(() => labels);
  let reviewing = $state(false);
  /** The most responses read to sort a server's table on a column other than the newest first (M93). */
  const SORT_LIMIT = 1000;

  let sortKey = $state<string>("createdAt");
  let descending = $state(true);
  let page = $state(0);
  // The rows of a server that pages: one page when sorted newest first (the server's order), else all of them.
  const hasServer = untrack(() => !!server);
  const serverPaged = $derived(hasServer && sortKey === "createdAt" && descending);
  let rows = $state.raw<SurveyResponse[]>([]);
  // Whether `rows` is a page or all of them: after the sort changes, the rows of the other kind are not shown while the new ones load.
  let rowsPaged = $state(true);
  let loadError = $state("");
  $effect(() => {
    if (!hasServer) return;
    const paged = serverPaged;
    const at = paged ? page : 0;
    const read = untrack(() => (paged ? server!.page(at * pageSize, pageSize) : server!.all(SORT_LIMIT)));
    let current = true;
    read
      .then((list) => {
        if (!current) return;
        rows = list;
        rowsPaged = paged;
        loadError = "";
      })
      .catch((e) => current && (loadError = e instanceof Error ? e.message : String(e)));
    return () => {
      current = false;
    };
  });
  const list = $derived(hasServer ? (rowsPaged === serverPaged ? rows : []) : responses);
  const total = $derived(hasServer ? server!.total : responses.length);
  // The sort covers only the newest `SORT_LIMIT` responses when there are more: the table says so.
  const sortCut = $derived(hasServer && !serverPaged && total > SORT_LIMIT);
  const num = (n: number) => n.toLocaleString();
  const columns = $derived(responseColumns(survey, list));
  const collator = new Intl.Collator();
  const compareValues = (x: string, y: string) => {
    const nx = Number(x);
    const ny = Number(y);
    const d = x !== "" && y !== "" && !Number.isNaN(nx) && !Number.isNaN(ny) ? nx - ny : collator.compare(x, y);
    return descending ? -d : d;
  };
  const sorted = $derived.by(() => {
    if (sortKey === "createdAt") {
      return [...list].sort((a, b) => compareValues(a.createdAt, b.createdAt));
    }
    const keyed = list.map((r) => ({ response: r, cells: responseRow(survey, columns, r) }));
    keyed.sort((a, b) => compareValues(a.cells[sortKey] ?? "", b.cells[sortKey] ?? ""));
    return keyed;
  });
  const pages = $derived(Math.max(1, Math.ceil((serverPaged ? total : sorted.length) / pageSize)));
  const shown = $derived.by(() => {
    // A page from the server is already the page.
    const start = serverPaged ? 0 : Math.min(page, pages - 1) * pageSize;
    return sorted
      .slice(start, start + pageSize)
      .map((item) => ("cells" in item ? item : { response: item, cells: responseRow(survey, columns, item) }));
  });
  function sortBy(key: string) {
    if (sortKey === key) descending = !descending;
    else {
      sortKey = key;
      descending = key === "createdAt";
    }
    page = 0;
  }
  // One response on its own, for reading or printing.
  let open = $state<string | null>(null);
  const opened = $derived.by(() => {
    if (!open) return null;
    const match = list.find((r) => r.id === open);
    return match ? { response: match, cells: responseRow(survey, columns, match) } : null;
  });
  function printOne() {
    document.documentElement.classList.add("kv-dash-printing-one");
    window.print();
    document.documentElement.classList.remove("kv-dash-printing-one");
  }
  // Delete asks twice: the first press arms the button.
  let confirmDelete = $state(false);
  let deleteError = $state<string | null>(null);
  $effect(() => {
    void open;
    confirmDelete = false;
    deleteError = null;
  });
  async function deleteOne() {
    if (!opened || !ondelete) return;
    if (!confirmDelete) {
      confirmDelete = true;
      return;
    }
    try {
      await ondelete(opened.response.id);
      open = null;
    } catch (e) {
      deleteError = e instanceof Error ? e.message : String(e);
      confirmDelete = false;
    }
  }
  const ariaSort = (key: string) => (sortKey === key ? (descending ? "descending" : "ascending") : "none");
  const when = (iso: string) => iso.replace("T", " ").slice(0, 16);

  // Tailwind classes (prefixed `kv:`; see dashboard.css).
  const cellClass =
    "kv:border-b kv:border-b-ui-border kv:py-[0.35rem] kv:px-[0.6rem] kv:text-start kv:align-top kv:whitespace-nowrap " +
    "kv:max-w-[20rem] kv:overflow-hidden kv:text-ellipsis";
  const sortMarks = { ascending: "kv:after:content-['_▲']", descending: "kv:after:content-['_▼']", none: "" };
  const sortButton = (key: string) =>
    "kv:font-inherit kv:[font-size:inherit] kv:font-semibold! kv:bg-transparent kv:[border:0] kv:p-0 kv:cursor-pointer kv:text-inherit " +
    sortMarks[ariaSort(key)];
  const headButton = "kv:font-inherit kv:text-[0.85rem] kv:cursor-pointer kv:print:hidden";
  const pagerButton = "kv:font-inherit kv:[font-size:inherit] kv:cursor-pointer";
  const srOnly = "kv:absolute kv:w-px kv:h-px kv:overflow-hidden kv:[clip:rect(0_0_0_0)]";
</script>

<template lang="braceml">
  // Masked personal data (a pii question) shows as a marker, not as text.
  snippet cell(text: string | undefined) {
    if text === MASKED {
      span.kv-dash-redacted(
        class="kv:inline-block kv:text-[0.75rem] kv:italic kv:py-0 kv:px-[0.35rem] kv:rounded-[0.25rem] kv:bg-ui-hover kv:text-ui-muted"
        title={t('table.personalDataMaskedFor')}
      ) '{t("table.redacted")}'
    } else {
      '{text}'
    }
  }
  .kv-dash-table-wrap {
    if loadError {
      p.kv-dash-error class="kv:text-ui-danger" role=alert '{loadError}'
    }
    if sortCut {
      p.kv-dash-sort-limit.kv-dash-muted role=status '{t("table.sortLimited", { limit: num(SORT_LIMIT), total: num(total) })}'
    }
    if !total {
      p.kv-dash-muted '{t("table.noResponsesMatch")}'
    } else {
      .kv-dash-table-scroll class="kv:overflow-x-auto kv:max-w-full" {
        table.kv-dash-table class="kv:border-collapse kv:text-[0.85rem] kv:bg-ui-surface" {
          thead > tr {
            th class={cellClass} scope=col > span.kv-dash-sr class={srOnly} '{t("table.open")}'
            th class={cellClass} scope=col aria-sort={ariaSort("createdAt")} > button type=button class={sortButton('createdAt')} onclick={() => sortBy("createdAt")} '{t("table.submitted")}'
            each columns as col (col.key) {
              th class={cellClass} scope=col aria-sort={ariaSort(col.key)} > button type=button class={sortButton(col.key)} onclick={() => sortBy(col.key)} '{col.label}'
            }
          }
          tbody {
            each shown as row (row.response.id) {
              tr class={row.response.status === 'partial' ? 'kv:text-ui-muted' : ''} class:kv-dash-partial={row.response.status === "partial"} {
                td class={cellClass} > button.kv-dash-open(
                  type=button
                  class="kv:font-inherit kv:text-[0.8rem] kv:cursor-pointer"
                  aria-label={t('table.openResponse', { id: row.response.id })}
                  onclick={() => (open = row.response.id)}
                ) '{t("table.view")}'
                td.kv-dash-when class="{cellClass} kv:tabular-nums" '{when(row.response.createdAt)}{row.response.status === "partial" ? " " + t("table.partial") : ""}'
                each columns as col (col.key) {
                  td class={cellClass} {
                    @render cell(row.cells[col.key])
                  }
                }
              }
            }
          }
        }
      }
      if opened {
        section.kv-dash-detail(
          class="kv:mt-4 kv:border kv:border-ui-border kv:rounded-lg kv:py-3 kv:px-4 kv:max-w-[48rem] kv:bg-ui-surface"
          aria-label={t('table.response', { id: opened.response.id })}
        ) {
          .kv-dash-detail-head class="kv:flex kv:gap-2 kv:items-center" {
            h2 class="kv:text-[1rem] kv:[margin:0_auto_0_0]" '{t("table.responseAt", { when: when(opened.response.createdAt) })}'
            if api {
              button.kv-dash-review-toggle type=button class={headButton} aria-pressed={reviewing} onclick={() => (reviewing = !reviewing)} '{t("table.review")}'
            }
            button type=button class={headButton} onclick={printOne} '{t("table.print")}'
            if ondelete {
              button.kv-dash-delete type=button class="{headButton} kv:text-ui-danger" onclick={deleteOne} '{confirmDelete ? t("table.reallyDelete") : t("table.delete")}'
            }
            button type=button class={headButton} onclick={() => (open = null)} '{t("table.close")}'
          }
          if storedFlags(opened.response).length {
            p.kv-dash-flags class="kv:m-0 kv:mt-1 kv:text-[0.9rem]" '{t("table.qualityFlags", { flags: storedFlags(opened.response).join(", ") })}'
          }
          dl {
            each columns as col (col.key) {
              if opened.cells[col.key] {
                dt class="kv:font-semibold kv:mt-2" '{col.label}'
                dd class="kv:[margin:0.1rem_0_0] kv:whitespace-pre-wrap" {
                  @render cell(opened.cells[col.key])
                }
              }
            }
          }
          if api && reviewing {
            ReviewPanel api={api} survey={survey} responseId={opened.response.id}
          }
          if deleteError {
            p.kv-dash-error class="kv:text-ui-danger" '{t("table.couldNotDelete", { message: deleteError })}'
          }
        }
      }
      if pages > 1 {
        nav.kv-dash-pager class="kv:flex kv:gap-3 kv:items-center kv:mt-2 kv:text-[0.9rem]" aria-label={t('table.pages')} {
          button type=button class={pagerButton} disabled={page === 0} onclick={() => (page = Math.max(0, page - 1))} '{t("table.previous")}'
          span '{t("table.pageOf", { page: Math.min(page, pages - 1) + 1, pages })}'
          button type=button class={pagerButton} disabled={page >= pages - 1} onclick={() => (page = Math.min(pages - 1, page + 1))} '{t("table.next")}'
        }
      }
    }
  }
</template>
