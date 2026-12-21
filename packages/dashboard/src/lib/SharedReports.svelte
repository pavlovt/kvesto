<script lang="ts">
  import type { HttpStorageOptions, ReportConfig } from "@kvesto/core";
  import { apiError, apiRequest } from "./api.js";
  import { useLabels } from "./labels.js";
  import type { DashboardLabels } from "./locales/en.js";

  type Info = { id: string; name: string; expiresAt: string | null; createdAt: string; revokedAt: string | null };
  let { api, surveyId, config, labels }: { api: HttpStorageOptions; surveyId: string; config: ReportConfig; labels?: Partial<DashboardLabels> } = $props();
  const t = useLabels(() => labels);

  let reports = $state<Info[]>([]);
  let name = $state("");
  let days = $state("30");
  let error = $state<string | null>(null);
  let link = $state<string | null>(null);
  const path = $derived(`/surveys/${encodeURIComponent(surveyId)}/reports`);
  const origin = () => api.baseUrl.replace(/\/+$/, "");

  let seq = 0;
  async function load() {
    const mine = ++seq;
    try {
      const items = (await apiRequest<{ items: Info[] }>(api, "GET", path))?.items ?? [];
      if (mine !== seq) return;
      reports = items;
      error = null;
    } catch (e) {
      if (mine === seq) error = apiError(e, t);
    }
  }
  // Nothing is fetched until the card is opened.
  let open = $state(false);
  $effect(() => {
    void surveyId;
    reports = [];
    link = null;
    error = null;
    if (open) void load();
  });

  async function create() {
    if (!name.trim()) return;
    try {
      const made = await apiRequest<{ token: string }>(api, "POST", path, {
        name: name.trim(),
        config,
        ...(Number(days) > 0 ? { expiresAt: new Date(Date.now() + Number(days) * 86_400_000).toISOString() } : {}),
      });
      // The token goes in the address's fragment, which a browser never sends to a server; /app (self-hosted) shows the report.
      link = `${origin()}/app#report=${made!.token}`;
      name = "";
      error = null;
      await load();
    } catch (e) {
      error = apiError(e, t);
    }
  }
  async function revoke(id: string) {
    try {
      await apiRequest(api, "DELETE", `${path}/${encodeURIComponent(id)}`);
      await load();
    } catch (e) {
      error = apiError(e, t);
    }
  }
  const fieldClass = "kv:font-inherit kv:text-[0.85rem]";
  const label = (r: Info) => (r.revokedAt ? t("reports.revoked", { name: r.name }) : r.expiresAt ? t("reports.until", { name: r.name, date: r.expiresAt.slice(0, 10) }) : r.name);
</script>

<template lang="braceml">
  section.kv-dash-card.kv-dash-share class="kv:bg-ui-surface kv:border kv:border-ui-border kv:rounded-lg kv:p-4 kv:mb-4 kv:max-w-[48rem] kv:print:hidden" {
    h2 class="kv:text-[1.05rem] kv:[margin:0_0_0.25rem]" '{t("reports.shareThisView")}'
    if !open {
      button type=button class="kv-dash-share-open {fieldClass} kv:cursor-pointer" onclick={() => (open = true)} '{t("reports.shareAReadOnly")}'
    } else {
    p class="kv:text-ui-muted kv:text-[0.9rem]" '{t("reports.aReadOnlyLink")}'
    .kv-dash-share-form class="kv:flex kv:flex-wrap kv:gap-2 kv:items-center" {
      input class={fieldClass} aria-label={t('reports.reportName')} placeholder={t('reports.reportName')} value={name} oninput={(e) => (name = e.currentTarget.value)}
      label class="kv:flex kv:gap-[0.35rem] kv:items-center" {
        span '{t("reports.expiresAfterDays")}'
        input class={fieldClass} type=number min=0 aria-label={t('reports.daysUntilItExpires')} value={days} oninput={(e) => (days = e.currentTarget.value)}
      }
      button type=button class="kv-dash-share-create {fieldClass} kv:cursor-pointer" onclick={create} '{t("reports.createLink")}'
    }
    if link {
      p class="kv-dash-share-link kv:break-all kv:text-[0.9rem]" '{t("reports.copyItNow", { link })}'
    }
    if error {
      p class="kv-dash-error kv:text-ui-danger" '{error}'
    }
    ul class="kv:list-none kv:m-0 kv:p-0" {
      each reports as r (r.id) {
        li.kv-dash-share-item class="kv:text-[0.9rem] kv:flex kv:gap-2 kv:items-center" {
          span '{label(r)}'
          if !r.revokedAt {
            button type=button class="kv-dash-share-revoke {fieldClass} kv:cursor-pointer" onclick={() => revoke(r.id)} '{t("reports.revoke")}'
          }
        }
      }
    }
    }
  }
</template>
