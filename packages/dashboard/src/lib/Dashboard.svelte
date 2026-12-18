<script lang="ts" module>
  import type { HttpStorageOptions, ResultsStorage, SurveyStorage } from "@kvesto/core";
  import type { DashboardLabels } from "./locales/en.js";

  export interface DashboardProps {
    /** Your own analysis of open text answers (M60): sentiment, topics. It never gets answers to `pii` questions. */
    analyzeText?: import("@kvesto/core").AnalyzeText;
    /**
     * Needs `listSurveys`, `loadSurvey` and `listResponses` (all bundled adapters have them). With `loadSummary` and
     * `listResponsesPage` as well (`httpStorage` has them), the server summarizes the responses and pages the table.
     */
    storage: Pick<SurveyStorage, "listSurveys" | "loadSurvey" | "listResponses"> & Partial<ResultsStorage>;
    /** Open this survey's results first instead of the list. */
    surveyId?: string;
    /** Show survey texts in this locale. Default: each survey's default locale. */
    locale?: string;
    /** The dashboard's look: "light" (default), "dark", or "auto" to follow the device. A menu changes it, and the choice is remembered in this browser. */
    theme?: "light" | "dark" | "auto";
    /**
     * The Kvesto server behind an `httpStorage` (pass the same options). With it, the dashboard also manages
     * API tokens (needs `token:manage`), shows the audit log (needs `audit:read`) and can delete responses.
     */
    api?: HttpStorageOptions;
    /** The map for location questions (M76). Without one they are listed as text. */
    mapAdapter?: import("@kvesto/core").MapAdapter;
    /** The section shown first. All but "surveys" need `api`. */
    section?: "surveys" | "workspaces" | "members" | "tokens" | "audit";
    /**
     * The workspace chosen first (M85). When `api` calls the server as a signed-in user, the dashboard has a
     * workspace switcher and "Workspaces" and "Members" sections; in a chosen workspace it reads the surveys
     * through `api` (with `x-kvesto-workspace`) instead of `storage`.
     */
    workspaceId?: string;
    /** Called when another workspace is chosen; "" means all of them. */
    onworkspace?: (workspaceId: string) => void;
    /** Interface texts; missing keys fall back to English. See @kvesto/dashboard/locales/de. */
    labels?: Partial<DashboardLabels>;
  }
</script>

<script lang="ts">
  import { untrack } from "svelte";
  import { httpStorage } from "@kvesto/core";
  import SurveyList from "./SurveyList.svelte";
  import SurveyResults from "./SurveyResults.svelte";
  import ApiTokens from "./ApiTokens.svelte";
  import AuditLog from "./AuditLog.svelte";
  import Members from "./Members.svelte";
  import Workspaces, { type WorkspaceInfo } from "./Workspaces.svelte";
  import { apiRequest } from "./api.js";
  import { useLabels } from "./labels.js";

  let { storage, surveyId, locale, theme = "light", api, analyzeText, mapAdapter, section: first = "surveys", workspaceId, onworkspace, labels }: DashboardProps = $props();
  const t = useLabels(() => labels);
  // svelte-ignore state_referenced_locally
  let section = $state(first);

  // The signed-in user's workspaces. Stays null with an API key or token, which has no user: nothing changes then.
  let workspaces = $state<WorkspaceInfo[] | null>(null);
  // svelte-ignore state_referenced_locally
  let current = $state(workspaceId ?? "");
  const owns = (id: string) => workspaces?.some((w) => w.id === id && w.role === "owner") ?? false;

  async function loadWorkspaces() {
    try {
      workspaces = api ? (await apiRequest<{ workspaces: WorkspaceInfo[] }>(api, "GET", "/me"))!.workspaces : null;
    } catch {
      workspaces = null;
    }
    // Left or removed from the chosen workspace.
    if (workspaces && current && !workspaces.some((w) => w.id === current)) pick("");
    else if (section === "members" && !owns(current)) section = "workspaces";
  }
  $effect(() => {
    void api;
    untrack(() => loadWorkspaces());
  });

  function pick(id: string) {
    current = id;
    selected = null;
    if (section === "members" && !owns(id)) section = "workspaces";
    onworkspace?.(id);
  }

  async function created(id: string) {
    await loadWorkspaces();
    pick(id);
  }

  // In a chosen workspace every call names it; otherwise `api` and `storage` are used as given.
  const scoped = $derived.by(() => {
    if (!api || !current) return api;
    const given = api.headers;
    const id = current;
    return { ...api, headers: async () => ({ ...(typeof given === "function" ? await given() : given), "x-kvesto-workspace": id }) };
  });
  const surveys = $derived(scoped && current ? httpStorage(scoped) : storage);
  // The menu's choice is remembered in this browser; `theme` is the default until one is made.
  const themeKey = "kvesto-dashboard-theme";
  function savedTheme(): typeof theme | undefined {
    try {
      const value = localStorage.getItem(themeKey);
      return value === "light" || value === "dark" || value === "auto" ? value : undefined;
    } catch {
      return undefined; // no localStorage (server rendering, blocked storage)
    }
  }
  function setTheme(value: NonNullable<typeof theme>) {
    uiTheme = value;
    try {
      localStorage.setItem(themeKey, value);
    } catch {
      // not remembered, but the change still applies
    }
  }
  // svelte-ignore state_referenced_locally
  let uiTheme = $state(savedTheme() ?? theme);

  // svelte-ignore state_referenced_locally
  let selected = $state<string | null>(surveyId ?? null);

  // Tailwind classes (prefixed `kv:`; see dashboard.css).
  const sectionButton = (on: boolean) =>
    "kv:font-inherit kv:text-[0.9rem] kv:cursor-pointer kv:border kv:text-inherit kv:py-1 kv:px-3 " +
    (on ? "kv:bg-ui-accent-soft kv:border-ui-accent-line" : "kv:bg-ui-surface kv:border-ui-border-strong");
</script>

<template lang="braceml">
  .kv-dashboard(
    class="kv:relative kv:bg-ui-bg kv:text-ui-fg kv:[color-scheme:var(--kv-ui-scheme,only_light)]"
    data-kv-ui-theme={uiTheme}
  ) {
    select.kv-dash-ui-theme(
      class="kv:absolute kv:top-0 kv:end-0 kv:font-inherit kv:text-[0.85rem]"
      aria-label={t('dashboard.dashboardTheme')}
      value={uiTheme}
      onchange={(e) => setTheme(e.currentTarget.value as typeof uiTheme)}
    ) {
      option value="light" '{t("dashboard.light")}'
      option value="dark" '{t("dashboard.dark")}'
      option value="auto" '{t("dashboard.auto")}'
    }
    if api {
      nav.kv-dash-sections class="kv:flex kv:flex-wrap kv:gap-1 kv:[margin:0_0_1rem]" aria-label={t('dashboard.dashboard')} {
        if workspaces {
          select.kv-dash-workspace class="kv:font-inherit kv:text-[0.9rem] kv:me-2" aria-label={t('dashboard.workspace')} value={current} onchange={(e) => pick(e.currentTarget.value)} {
            option value="" '{t("dashboard.allMySurveys")}'
            each workspaces as w (w.id) {
              option value={w.id} selected={w.id === current} '{w.name}'
            }
          }
        }
        button type=button class={sectionButton(section === 'surveys')} aria-pressed={section === "surveys"} onclick={() => (section = "surveys")} '{t("dashboard.surveys")}'
        if workspaces {
          button type=button class={sectionButton(section === 'workspaces')} aria-pressed={section === "workspaces"} onclick={() => (section = "workspaces")} '{t("dashboard.workspaces")}'
          if owns(current) {
            button type=button class={sectionButton(section === 'members')} aria-pressed={section === "members"} onclick={() => (section = "members")} '{t("dashboard.members")}'
          }
        }
        button type=button class={sectionButton(section === 'tokens')} aria-pressed={section === "tokens"} onclick={() => (section = "tokens")} '{t("dashboard.apiTokens")}'
        button type=button class={sectionButton(section === 'audit')} aria-pressed={section === "audit"} onclick={() => (section = "audit")} '{t("dashboard.auditLog")}'
      }
    }
    // Everything below starts afresh in another workspace.
    key current {
      if scoped && section === "tokens" {
        ApiTokens api={scoped}
      } else if scoped && section === "audit" {
        AuditLog api={scoped}
      } else if scoped && section === "workspaces" {
        Workspaces api={scoped} current={current} onopen={(id) => { section = "surveys"; pick(id); }} oncreate={created}
      } else if scoped && section === "members" && current {
        Members api={scoped} workspaceId={current} onchange={loadWorkspaces}
      } else if selected {
        p > button.kv-dash-back(
          type=button
          class="kv:font-inherit kv:[font-size:inherit] kv:text-ui-accent kv:bg-transparent kv:[border:0] kv:p-0 kv:cursor-pointer"
          onclick={() => (selected = null)}
        ) '{t("dashboard.allSurveys")}'
        SurveyResults storage={surveys} surveyId={selected} locale={locale} api={scoped} analyzeText={analyzeText} mapAdapter={mapAdapter}
      } else {
        h1 class="kv:text-[1.5rem] kv:[margin:0_0_0.75rem]" '{t("dashboard.surveys")}'
        SurveyList storage={surveys} onselect={(id) => (selected = id)}
      }
    }
  }
</template>
