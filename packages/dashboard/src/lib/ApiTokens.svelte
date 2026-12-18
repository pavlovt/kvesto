<script lang="ts" module>
  import type { HttpStorageOptions } from "@kvesto/core";
  import type { DashboardLabels } from "./locales/en.js";

  export interface ApiTokensProps {
    /** The Kvesto server. Its key needs the `token:manage` action. */
    api: HttpStorageOptions;
    /** Interface texts; English by default (`@kvesto/dashboard/locales/de` has German). */
    labels?: Partial<DashboardLabels>;
  }

  export interface ApiTokenInfo {
    id: string;
    name: string;
    actions: string[];
    surveyIds: string[] | null;
    expiresAt: string | null;
    createdAt: string;
    lastUsedAt: string | null;
    revokedAt: string | null;
  }
</script>

<script lang="ts">
  import { untrack } from "svelte";
  import { apiError, apiRequest } from "./api.js";
  import { useLabels } from "./labels.js";

  let { api, labels }: ApiTokensProps = $props();
  const t = useLabels(() => labels);

  let tokens = $state<ApiTokenInfo[]>([]);
  let loading = $state(true);
  let error = $state<string | null>(null);
  // The new token's form.
  let name = $state("");
  let role = $state<"owner" | "editor" | "analyst" | "viewer">("viewer");
  let surveys = $state("");
  let days = $state("90");
  /** The token just created: the only time it is shown. */
  let created = $state<{ name: string; token: string } | null>(null);
  /** The token whose Revoke was pressed once, waiting for the second press. */
  let confirming = $state<string | null>(null);

  async function load() {
    loading = true;
    try {
      tokens = (await apiRequest<{ items: ApiTokenInfo[] }>(api, "GET", "/tokens"))!.items;
      error = null;
    } catch (e) {
      error = apiError(e, t);
    } finally {
      loading = false;
    }
  }
  $effect(() => {
    void api;
    untrack(() => load());
  });

  async function create(e: SubmitEvent) {
    e.preventDefault();
    const surveyIds = surveys.split(",").map((s) => s.trim()).filter(Boolean);
    try {
      const reply = (await apiRequest<ApiTokenInfo & { token: string }>(api, "POST", "/tokens", {
        name: name.trim(),
        role,
        ...(surveyIds.length ? { surveyIds } : {}),
        // Empty means the server's default (90 days); only 0 means never.
        ...(String(days).trim() === "" ? {} : { expiresInDays: Number(days) }),
      }))!;
      created = { name: reply.name, token: reply.token };
      name = "";
      surveys = "";
      await load();
    } catch (err) {
      error = apiError(err, t);
    }
  }

  async function revoke(id: string) {
    if (confirming !== id) {
      confirming = id;
      return;
    }
    confirming = null;
    try {
      await apiRequest(api, "DELETE", `/tokens/${encodeURIComponent(id)}`);
      await load();
    } catch (e) {
      error = apiError(e, t);
    }
  }

  const day = (iso: string | null, none: string) => (iso ? iso.slice(0, 10) : none);
  const status = (tok: ApiTokenInfo) =>
    tok.revokedAt ? "revoked" : tok.expiresAt && Date.parse(tok.expiresAt) < Date.now() ? "expired" : "active";
  const statusText = { revoked: "tokens.revoked", expired: "tokens.expired", active: "tokens.active" } as const;

  // Tailwind classes used more than once (prefixed `kv:`; see dashboard.css).
  const formClass = "kv:flex kv:flex-wrap kv:gap-3 kv:[align-items:end] kv:[margin:0.75rem_0_1rem] kv:text-[0.9rem]";
  const labelClass = "kv:flex kv:flex-col kv:gap-[0.2rem]";
  const cellClass = "kv:border-b kv:border-b-ui-border kv:py-[0.35rem] kv:px-[0.6rem] kv:text-start kv:align-top kv:whitespace-nowrap";
  const fieldClass = "kv:font-inherit kv:text-[0.85rem]";
  const buttonClass = "kv:font-inherit kv:text-[0.85rem] kv:cursor-pointer";
</script>

<template lang="braceml">
  section.kv-dash-tokens {
    h1 class="kv:text-[1.5rem] kv:[margin:0_0_0.25rem]" '{t("tokens.apiTokens")}'
    p.kv-dash-muted class="kv:text-ui-muted kv:text-[0.9rem]" '{t("tokens.tokensLetScriptsAnd")}'
    form.kv-dash-form class={formClass} onsubmit={create} {
      label class={labelClass} {
        span '{t("tokens.name")}'
        input class={fieldClass} required maxlength=100 value={name} oninput={(e) => (name = e.currentTarget.value)}
      }
      label class={labelClass} {
        span '{t("tokens.role")}'
        select class={fieldClass} value={role} onchange={(e) => (role = e.currentTarget.value as typeof role)} {
          option value="viewer" '{t("tokens.viewerReadResults")}'
          option value="analyst" '{t("tokens.analystResultsAndExports")}'
          option value="editor" '{t("tokens.editorSurveysAndResults")}'
          option value="owner" '{t("tokens.ownerEverything")}'
        }
      }
      label class={labelClass} {
        span '{t("tokens.surveys")}'
        input class={fieldClass} placeholder={t('tokens.allSurveysOrIds')} value={surveys} oninput={(e) => (surveys = e.currentTarget.value)}
      }
      label class={labelClass} {
        span '{t("tokens.expiresAfterDays")}'
        input class={fieldClass} type=number min=0 max=3650 title={t('tokens.zeroForNever')} value={days} oninput={(e) => (days = e.currentTarget.value)}
      }
      button class={buttonClass} type=submit disabled={!name.trim()} '{t("tokens.createToken")}'
    }
    if created {
      .kv-dash-new-token(
        class="kv:flex kv:flex-wrap kv:gap-2 kv:items-center kv:border kv:border-ui-warn kv:bg-ui-warn-soft kv:rounded-lg kv:py-[0.6rem] kv:px-[0.8rem] kv:mb-4 kv:max-w-[48rem]"
        role=status
      ) {
        p class="kv:m-0 kv:basis-full" '{t("tokens.copyItNow", { name: created.name })}'
        input.kv-dash-token-value class="kv:[font-family:ui-monospace,monospace] kv:text-[0.85rem] kv:flex-1 kv:min-w-[16rem]" readonly aria-label={t('tokens.newToken')} value={created.token} onfocus={(e) => e.currentTarget.select()}
        button class={buttonClass} type=button onclick={() => (created = null)} '{t("tokens.done")}'
      }
    }
    if error {
      p.kv-dash-error class="kv:text-ui-danger kv:whitespace-pre-wrap" '{error}'
    }
    if loading {
      p.kv-dash-muted class="kv:text-ui-muted kv:text-[0.9rem]" '{t("tokens.loading")}'
    } else {
      .kv-dash-table-scroll class="kv:overflow-x-auto kv:max-w-full" > table.kv-dash-table class="kv:border-collapse kv:text-[0.85rem] kv:bg-ui-surface" {
        thead > tr {
          th class={cellClass} scope=col '{t("tokens.name")}'
          th class={cellClass} scope=col '{t("tokens.can")}'
          th class={cellClass} scope=col '{t("tokens.surveys")}'
          th class={cellClass} scope=col '{t("tokens.expires")}'
          th class={cellClass} scope=col '{t("tokens.lastUsed")}'
          th class={cellClass} scope=col '{t("tokens.status")}'
          th class={cellClass} scope=col > span.kv-dash-sr class="kv:absolute kv:w-px kv:h-px kv:overflow-hidden kv:[clip:rect(0_0_0_0)]" '{t("tokens.revoke")}'
        }
        tbody {
          each tokens as tok (tok.id) {
            tr class={status(tok) !== 'active' ? 'kv:text-ui-muted' : ''} class:kv-dash-partial={status(tok) !== "active"} {
              td class={cellClass} '{tok.name}'
              td.kv-dash-wrap class="kv:border-b kv:border-b-ui-border kv:py-[0.35rem] kv:px-[0.6rem] kv:text-start kv:align-top kv:whitespace-normal kv:max-w-[20rem]" '{tok.actions.join(", ")}'
              td.kv-dash-wrap class="kv:border-b kv:border-b-ui-border kv:py-[0.35rem] kv:px-[0.6rem] kv:text-start kv:align-top kv:whitespace-normal kv:max-w-[20rem]" '{tok.surveyIds ? tok.surveyIds.join(", ") : t("tokens.all")}'
              td class={cellClass} '{day(tok.expiresAt, t("tokens.never"))}'
              td class={cellClass} '{day(tok.lastUsedAt, "–")}'
              td class={cellClass} '{t(statusText[status(tok)])}'
              td class={cellClass} {
                if !tok.revokedAt {
                  button.kv-dash-danger class="{buttonClass} kv:text-ui-danger" type=button aria-label={t('tokens.revokeToken', { name: tok.name })} onclick={() => revoke(tok.id)} '{confirming === tok.id ? t("tokens.reallyRevoke") : t("tokens.revoke")}'
                }
              }
            }
          } else {
            tr > td class={cellClass} colspan=7 '{t("tokens.noTokensYet")}'
          }
        }
      }
    }
  }
</template>
