<script lang="ts">
  import type { HttpStorageOptions } from "@kvesto/core";
  import { apiError, apiRequest } from "./api.js";
  import { useLabels } from "./labels.js";

  type Item = { id: string; name: string; limit: number; count: number; full: boolean; action: "end" | "skipToPage" };
  let { api, surveyId, version = 0 }: { api: HttpStorageOptions; surveyId: string; /** Changes when the responses do, to count again. */ version?: number } = $props();
  const t = useLabels();

  let items = $state<Item[]>([]);
  let error = $state<string | null>(null);
  $effect(() => {
    void version;
    apiRequest<{ items: Item[] }>(api, "GET", `/surveys/${encodeURIComponent(surveyId)}/quotas`)
      .then((r) => {
        items = r?.items ?? [];
        error = null;
      })
      .catch((e) => (error = apiError(e, t)));
  });
</script>

<template lang="braceml">
  section.kv-dash-card.kv-dash-quotas class="kv:bg-ui-surface kv:border kv:border-ui-border kv:rounded-lg kv:p-4 kv:mb-4 kv:max-w-[48rem] kv:print:hidden" {
    h2 class="kv:text-[1.05rem] kv:[margin:0_0_0.5rem]" '{t("quota.quotas")}'
    if error {
      p.kv-dash-error class="kv:text-ui-danger" '{error}'
    }
    ul class="kv:list-none kv:m-0 kv:p-0 kv:grid kv:gap-2" {
      each items as q (q.id) {
        li.kv-dash-quota class="kv:grid kv:gap-1 kv:text-[0.9rem]" {
          span.kv-dash-quota-name '{t("quota.progress", { name: q.name, count: q.count, limit: q.limit })}{q.full ? " " + t("quota.full") : ""}'
          progress.kv-dash-quota-bar class="kv:w-full" aria-label="{q.name}" max={q.limit} value={Math.min(q.count, q.limit)}
        }
      }
    }
  }
</template>
