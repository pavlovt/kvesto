<script lang="ts" module>
  import type { HttpStorageOptions } from "@kvesto/core";
  import type { DashboardLabels } from "./locales/en.js";

  export interface AuditLogProps {
    /** The Kvesto server. Its key needs the `audit:read` action. */
    api: HttpStorageOptions;
    /** Entries per page. Default 100. */
    pageSize?: number;
    /** Interface texts; English by default (`@kvesto/dashboard/locales/de` has German). */
    labels?: Partial<DashboardLabels>;
  }

  export interface AuditEntry {
    seq: number;
    at: string;
    actor: string;
    action: string;
    method: string;
    path: string;
    surveyId: string | null;
    status: number;
    ip: string;
    requestId: string;
  }
</script>

<script lang="ts">
  import { untrack } from "svelte";
  import { apiBlob, apiError, apiRequest, saveBlob } from "./api.js";
  import { useLabels } from "./labels.js";

  let { api, pageSize = 100, labels }: AuditLogProps = $props();
  const t = useLabels(() => labels);

  let filter = $state({ actor: "", action: "", surveyId: "", from: "", to: "" });
  let entries = $state<AuditEntry[]>([]);
  let nextAfter = $state<number | undefined>(undefined);
  let loading = $state(false);
  let error = $state<string | null>(null);

  /** The filters as a query string. Dates are whole days in UTC. */
  const query = $derived.by(() => {
    const q = new URLSearchParams();
    for (const key of ["actor", "action", "surveyId"] as const) if (filter[key].trim()) q.set(key, filter[key].trim());
    if (filter.from) q.set("from", filter.from);
    if (filter.to) q.set("to", `${filter.to}T23:59:59.999Z`);
    return q;
  });
  const csvPath = $derived(`/audit.csv${query.size ? `?${query}` : ""}`);

  // The latest request wins: an earlier one that answers late must not show under the newer filter.
  let asked = 0;

  async function load(more = false) {
    const ticket = ++asked;
    loading = true;
    const q = new URLSearchParams(query);
    q.set("limit", String(pageSize));
    if (more && nextAfter !== undefined) q.set("after", String(nextAfter));
    try {
      const page = (await apiRequest<{ items: AuditEntry[]; nextAfter?: number }>(api, "GET", `/audit?${q}`))!;
      if (ticket !== asked) return;
      entries = more ? [...entries, ...page.items] : page.items;
      nextAfter = page.nextAfter;
      error = null;
    } catch (e) {
      if (ticket === asked) error = apiError(e, t);
    } finally {
      if (ticket === asked) loading = false;
    }
  }
  $effect(() => {
    void api;
    untrack(() => load());
  });

  function search(e: SubmitEvent) {
    e.preventDefault();
    load();
  }
  // With headers (a bearer key), the link can't carry them: fetch the file instead.
  async function downloadCsv(e: MouseEvent) {
    if (!api.headers) return;
    e.preventDefault();
    try {
      saveBlob(await apiBlob(api, csvPath, "text/csv"), "audit.csv");
    } catch (err) {
      error = apiError(err, t);
    }
  }
  const base = $derived(api.baseUrl.replace(/\/+$/, ""));
  const when = (iso: string) => iso.replace("T", " ").slice(0, 19);

  // Tailwind classes used more than once (prefixed `kv:`; see dashboard.css).
  const formClass = "kv:flex kv:flex-wrap kv:gap-3 kv:[align-items:end] kv:[margin:0.75rem_0_1rem] kv:text-[0.9rem]";
  const labelClass = "kv:flex kv:flex-col kv:gap-[0.2rem]";
  const cellClass = "kv:border-b kv:border-b-ui-border kv:py-[0.35rem] kv:px-[0.6rem] kv:text-start kv:align-top kv:whitespace-nowrap";
  const fieldClass = "kv:font-inherit kv:text-[0.85rem] kv:cursor-pointer";
</script>

<template lang="braceml">
  section.kv-dash-audit {
    h1 class="kv:text-[1.5rem] kv:[margin:0_0_0.25rem]" '{t("audit.auditLog")}'
    p.kv-dash-muted class="kv:text-ui-muted kv:text-[0.9rem]" '{t("audit.everyAdminRequestWho")}'
    form.kv-dash-form class={formClass} onsubmit={search} {
      label class={labelClass} {
        span '{t("audit.actor")}'
        input class={fieldClass} value={filter.actor} oninput={(e) => (filter.actor = e.currentTarget.value)}
      }
      label class={labelClass} {
        span '{t("audit.action")}'
        input class={fieldClass} placeholder="response:delete" value={filter.action} oninput={(e) => (filter.action = e.currentTarget.value)}
      }
      label class={labelClass} {
        span '{t("audit.survey")}'
        input class={fieldClass} value={filter.surveyId} oninput={(e) => (filter.surveyId = e.currentTarget.value)}
      }
      label class={labelClass} {
        span '{t("audit.from")}'
        input class={fieldClass} type=date value={filter.from} onchange={(e) => (filter.from = e.currentTarget.value)}
      }
      label class={labelClass} {
        span '{t("audit.to")}'
        input class={fieldClass} type=date value={filter.to} onchange={(e) => (filter.to = e.currentTarget.value)}
      }
      button class={fieldClass} type=submit '{t("audit.search")}'
      a.kv-dash-csv class="kv:text-ui-accent kv:self-center" href="{base}{csvPath}" download="audit.csv" onclick={downloadCsv} '{t("audit.downloadCsv")}'
    }
    if error {
      p.kv-dash-error class="kv:text-ui-danger kv:whitespace-pre-wrap" '{error}'
    }
    .kv-dash-table-scroll class="kv:overflow-x-auto kv:max-w-full" > table.kv-dash-table class="kv:border-collapse kv:text-[0.85rem] kv:bg-ui-surface" {
      thead > tr {
        th class={cellClass} scope=col '#'
        th class={cellClass} scope=col '{t("audit.whenUtc")}'
        th class={cellClass} scope=col '{t("audit.actor")}'
        th class={cellClass} scope=col '{t("audit.action")}'
        th class={cellClass} scope=col '{t("audit.request")}'
        th class={cellClass} scope=col '{t("audit.survey")}'
        th class={cellClass} scope=col '{t("audit.status")}'
        th class={cellClass} scope=col '{t("audit.ip")}'
      }
      tbody {
        each entries as entry (entry.seq) {
          tr class={entry.status >= 400 ? 'kv:text-ui-danger' : ''} class:kv-dash-failed={entry.status >= 400} {
            td.kv-dash-num class="{cellClass} kv:tabular-nums" '{entry.seq}'
            td class={cellClass} '{when(entry.at)}'
            td class={cellClass} '{entry.actor}'
            td class={cellClass} '{entry.action}'
            td class={cellClass} title={t('audit.requestId', { id: entry.requestId })} '{entry.method} {entry.path}'
            td class={cellClass} '{entry.surveyId ?? ""}'
            td.kv-dash-num class="{cellClass} kv:tabular-nums" '{entry.status}'
            td class={cellClass} '{entry.ip}'
          }
        } else {
          tr > td class={cellClass} colspan=8 '{loading ? t("audit.loading") : t("audit.noEntriesMatch")}'
        }
      }
    }
    if nextAfter !== undefined {
      p > button.kv-dash-more class={fieldClass} type=button disabled={loading} onclick={() => load(true)} '{t("audit.loadMore")}'
    }
  }
</template>
