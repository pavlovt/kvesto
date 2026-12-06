<script lang="ts">
  import type { HttpStorageOptions, ReportConfig } from "@kvesto/core";
  import { apiError, apiRequest } from "./api.js";

  type Info = { id: string; name: string; expiresAt: string | null; createdAt: string; revokedAt: string | null };
  let { api, surveyId, config }: { api: HttpStorageOptions; surveyId: string; config: ReportConfig } = $props();

  let reports = $state<Info[]>([]);
  let name = $state("");
  let days = $state("30");
  let error = $state<string | null>(null);
  let link = $state<string | null>(null);
  const path = `/surveys/${encodeURIComponent(surveyId)}/reports`;
  const origin = () => api.baseUrl.replace(/\/+$/, "");

  async function load() {
    try {
      reports = (await apiRequest<{ items: Info[] }>(api, "GET", path))?.items ?? [];
      error = null;
    } catch (e) {
      error = apiError(e);
    }
  }
  // Nothing is fetched until the card is opened.
  let open = $state(false);
  $effect(() => {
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
      error = apiError(e);
    }
  }
  async function revoke(id: string) {
    try {
      await apiRequest(api, "DELETE", `${path}/${encodeURIComponent(id)}`);
      await load();
    } catch (e) {
      error = apiError(e);
    }
  }
  const fieldClass = "kv:font-inherit kv:text-[0.85rem]";
  const label = (r: Info) => (r.revokedAt ? `${r.name} (revoked)` : r.expiresAt ? `${r.name} (until ${r.expiresAt.slice(0, 10)})` : r.name);
</script>

<template lang="braceml">
  section.kv-dash-card.kv-dash-share class="kv:bg-ui-surface kv:border kv:border-ui-border kv:rounded-lg kv:p-4 kv:mb-4 kv:max-w-[48rem] kv:print:hidden" {
    h2 class="kv:text-[1.05rem] kv:[margin:0_0_0.25rem]" 'Share this view'
    if !open {
      button type=button class="kv-dash-share-open {fieldClass} kv:cursor-pointer" onclick={() => (open = true)} 'Share a read-only report…'
    } else {
    p class="kv:text-ui-muted kv:text-[0.9rem]" 'A read-only link with counts only: no answers, texts or personal data, and nothing for a group under the survey minimum. It uses the dates and filters chosen above.'
    .kv-dash-share-form class="kv:flex kv:flex-wrap kv:gap-2 kv:items-center" {
      input class={fieldClass} aria-label="Report name" placeholder="Report name" value={name} oninput={(e) => (name = e.currentTarget.value)}
      label class="kv:flex kv:gap-[0.35rem] kv:items-center" {
        span 'Expires after days'
        input class={fieldClass} type=number min=0 aria-label="Days until it expires" value={days} oninput={(e) => (days = e.currentTarget.value)}
      }
      button type=button class="kv-dash-share-create {fieldClass} kv:cursor-pointer" onclick={create} 'Create link'
    }
    if link {
      p class="kv-dash-share-link kv:break-all kv:text-[0.9rem]" 'Copy it now, it is not shown again: {link}'
    }
    if error {
      p class="kv-dash-error kv:text-ui-danger" '{error}'
    }
    ul class="kv:list-none kv:m-0 kv:p-0" {
      each reports as r (r.id) {
        li.kv-dash-share-item class="kv:text-[0.9rem] kv:flex kv:gap-2 kv:items-center" {
          span '{label(r)}'
          if !r.revokedAt {
            button type=button class="kv-dash-share-revoke {fieldClass} kv:cursor-pointer" onclick={() => revoke(r.id)} 'Revoke'
          }
        }
      }
    }
    }
  }
</template>
