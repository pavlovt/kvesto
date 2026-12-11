<script lang="ts" module>
  import type { HttpStorageOptions } from "@kvesto/core";

  export interface WorkspaceInfo {
    id: string;
    name: string;
    slug: string;
    createdAt: string;
    role: "owner" | "editor" | "analyst" | "viewer";
  }

  export interface WorkspacesProps {
    /** The Kvesto server, called as a signed-in user. */
    api: HttpStorageOptions;
    /** The workspace in use, marked in the list. */
    current?: string;
    /** Called by a workspace's Open button. Without it there is no button. */
    onopen?: (workspaceId: string) => void;
    /** Called with the new workspace after creating one. */
    oncreate?: (workspaceId: string) => void;
  }
</script>

<script lang="ts">
  import { untrack } from "svelte";
  import { apiError, apiRequest } from "./api.js";

  let { api, current, onopen, oncreate }: WorkspacesProps = $props();

  let workspaces = $state<WorkspaceInfo[]>([]);
  let loading = $state(true);
  let error = $state<string | null>(null);
  let name = $state("");

  async function load() {
    loading = true;
    try {
      workspaces = (await apiRequest<{ items: WorkspaceInfo[] }>(api, "GET", "/workspaces"))!.items;
      error = null;
    } catch (e) {
      error = apiError(e);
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
    try {
      const made = (await apiRequest<{ id: string }>(api, "POST", "/workspaces", { name: name.trim() }))!;
      name = "";
      await load();
      oncreate?.(made.id);
    } catch (err) {
      error = apiError(err);
    }
  }

  // Tailwind classes used more than once (prefixed `kv:`; see dashboard.css).
  const cellClass = "kv:border-b kv:border-b-ui-border kv:py-[0.35rem] kv:px-[0.6rem] kv:text-start kv:align-top kv:whitespace-nowrap";
  const buttonClass = "kv:font-inherit kv:text-[0.85rem] kv:cursor-pointer";
</script>

<template lang="braceml">
  section.kv-dash-workspaces {
    h1 class="kv:text-[1.5rem] kv:[margin:0_0_0.25rem]" 'Workspaces'
    p.kv-dash-muted class="kv:text-ui-muted kv:text-[0.9rem]" 'A survey made in a workspace is seen and edited by its members only.'
    form.kv-dash-form class="kv:flex kv:flex-wrap kv:gap-3 kv:[align-items:end] kv:[margin:0.75rem_0_1rem] kv:text-[0.9rem]" onsubmit={create} {
      label class="kv:flex kv:flex-col kv:gap-[0.2rem]" {
        span 'Name'
        input class="kv:font-inherit kv:text-[0.85rem]" required maxlength=100 value={name} oninput={(e) => (name = e.currentTarget.value)}
      }
      button class={buttonClass} type=submit disabled={!name.trim()} 'Create workspace'
    }
    if error {
      p.kv-dash-error class="kv:text-ui-danger kv:whitespace-pre-wrap" '{error}'
    }
    if loading {
      p.kv-dash-muted class="kv:text-ui-muted kv:text-[0.9rem]" 'Loading…'
    } else {
      .kv-dash-table-scroll class="kv:overflow-x-auto kv:max-w-full" > table.kv-dash-table class="kv:border-collapse kv:text-[0.85rem] kv:bg-ui-surface" {
        thead > tr {
          th class={cellClass} scope=col 'Name'
          th class={cellClass} scope=col 'Your role'
          th class={cellClass} scope=col 'Created'
          th class={cellClass} scope=col > span.kv-dash-sr class="kv:absolute kv:w-px kv:h-px kv:overflow-hidden kv:[clip:rect(0_0_0_0)]" 'Open'
        }
        tbody {
          each workspaces as w (w.id) {
            tr {
              td class={cellClass} '{w.name}'
              td class={cellClass} '{w.role}'
              td class={cellClass} '{w.createdAt.slice(0, 10)}'
              td class={cellClass} {
                if w.id === current {
                  span.kv-dash-muted class="kv:text-ui-muted" 'Current'
                } else if onopen {
                  button class={buttonClass} type=button aria-label="Open {w.name}" onclick={() => onopen(w.id)} 'Open'
                }
              }
            }
          } else {
            tr > td class={cellClass} colspan=4 'No workspaces yet.'
          }
        }
      }
    }
  }
</template>
