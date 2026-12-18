<script lang="ts" module>
  import type { HttpStorageOptions } from "@kvesto/core";
  import type { DashboardLabels } from "./locales/en.js";

  export type WorkspaceRole = "owner" | "editor" | "analyst" | "viewer";

  export interface MembersProps {
    /** The Kvesto server, called as an owner of the workspace. */
    api: HttpStorageOptions;
    workspaceId: string;
    /** Called after a member's role changed or a member was removed. */
    onchange?: () => void;
    /** Interface texts; English by default (`@kvesto/dashboard/locales/de` has German). */
    labels?: Partial<DashboardLabels>;
  }

  interface Member {
    user: { id: string; email: string | null; name: string | null; disabled: boolean };
    role: WorkspaceRole;
  }
  interface Invitation {
    id: string;
    email: string;
    role: WorkspaceRole;
    expiresAt: string;
    usedAt: string | null;
    revokedAt: string | null;
  }
</script>

<script lang="ts">
  import { untrack } from "svelte";
  import { apiError, apiRequest } from "./api.js";
  import { useLabels } from "./labels.js";

  let { api, workspaceId, onchange, labels }: MembersProps = $props();
  const t = useLabels(() => labels);

  let members = $state<Member[]>([]);
  let invitations = $state<Invitation[]>([]);
  let loading = $state(true);
  let error = $state<string | null>(null);
  let email = $state("");
  let role = $state<WorkspaceRole>("editor");
  /** The invitation just made: its link is shown only now. */
  let created = $state<{ email: string; link: string } | null>(null);
  /** The row whose Remove or Revoke was pressed once, waiting for the second press. */
  let confirming = $state<string | null>(null);

  const base = () => `/workspaces/${encodeURIComponent(workspaceId)}`;

  async function load() {
    try {
      const [m, i] = await Promise.all([
        apiRequest<{ items: Member[] }>(api, "GET", `${base()}/members`),
        apiRequest<{ items: Invitation[] }>(api, "GET", `${base()}/invitations`),
      ]);
      members = m!.items;
      invitations = i!.items;
      error = null;
    } catch (e) {
      error = apiError(e, t);
    } finally {
      loading = false;
    }
  }
  $effect(() => {
    void api;
    void workspaceId;
    untrack(() => load());
  });

  async function setRole(member: Member, select: HTMLSelectElement) {
    try {
      await apiRequest(api, "PUT", `${base()}/members/${encodeURIComponent(member.user.id)}`, { role: select.value });
      await load();
      onchange?.();
    } catch (e) {
      select.value = member.role; // refused: show what is still true
      error = apiError(e, t);
    }
  }

  async function remove(id: string) {
    if (confirming !== id) {
      confirming = id;
      return;
    }
    confirming = null;
    try {
      await apiRequest(api, "DELETE", `${base()}/members/${encodeURIComponent(id)}`);
      await load();
      onchange?.();
    } catch (e) {
      error = apiError(e, t);
    }
  }

  async function invite(e: SubmitEvent) {
    e.preventDefault();
    try {
      const reply = (await apiRequest<{ link: string }>(api, "POST", `${base()}/invitations`, { email: email.trim(), role }))!;
      created = { email: email.trim(), link: reply.link };
      email = "";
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
      await apiRequest(api, "DELETE", `${base()}/invitations/${encodeURIComponent(id)}`);
      await load();
    } catch (e) {
      error = apiError(e, t);
    }
  }

  const who = (m: Member) => m.user.name || m.user.email || m.user.id;
  const status = (i: Invitation) =>
    i.usedAt ? "accepted" : i.revokedAt ? "revoked" : Date.parse(i.expiresAt) < Date.now() ? "expired" : "waiting";
  const statusText = { accepted: "members.accepted", revoked: "members.revoked", expired: "members.expired", waiting: "members.waiting" } as const;

  // Tailwind classes used more than once (prefixed `kv:`; see dashboard.css).
  const labelClass = "kv:flex kv:flex-col kv:gap-[0.2rem]";
  const cellClass = "kv:border-b kv:border-b-ui-border kv:py-[0.35rem] kv:px-[0.6rem] kv:text-start kv:align-top kv:whitespace-nowrap";
  const fieldClass = "kv:font-inherit kv:text-[0.85rem]";
  const buttonClass = "kv:font-inherit kv:text-[0.85rem] kv:cursor-pointer";
  const headingClass = "kv:text-[1.1rem] kv:[margin:1.25rem_0_0.5rem]";
  const tableClass = "kv:border-collapse kv:text-[0.85rem] kv:bg-ui-surface";
  const srClass = "kv:absolute kv:w-px kv:h-px kv:overflow-hidden kv:[clip:rect(0_0_0_0)]";
</script>

<template lang="braceml">
  section.kv-dash-members {
    h1 class="kv:text-[1.5rem] kv:[margin:0_0_0.25rem]" '{t("members.members")}'
    if error {
      p.kv-dash-error class="kv:text-ui-danger kv:whitespace-pre-wrap" '{error}'
    }
    if loading {
      p.kv-dash-muted class="kv:text-ui-muted kv:text-[0.9rem]" '{t("members.loading")}'
    } else {
      .kv-dash-table-scroll class="kv:overflow-x-auto kv:max-w-full" > table.kv-dash-table.kv-dash-member-list class={tableClass} {
        thead > tr {
          th class={cellClass} scope=col '{t("members.name")}'
          th class={cellClass} scope=col '{t("members.email")}'
          th class={cellClass} scope=col '{t("members.role")}'
          th class={cellClass} scope=col > span.kv-dash-sr class={srClass} '{t("members.remove")}'
        }
        tbody {
          each members as m (m.user.id) {
            tr {
              td class={cellClass} '{who(m)}{m.user.disabled ? " " + t("members.disabled") : ""}'
              td class={cellClass} '{m.user.email ?? "–"}'
              td class={cellClass} > select class={fieldClass} aria-label={t('members.roleOf', { name: who(m) })} value={m.role} onchange={(e) => setRole(m, e.currentTarget)} {
                option value="viewer" '{t("members.viewer")}'
                option value="analyst" '{t("members.analyst")}'
                option value="editor" '{t("members.editor")}'
                option value="owner" '{t("members.owner")}'
              }
              td class={cellClass} > button.kv-dash-danger class="{buttonClass} kv:text-ui-danger" type=button aria-label={t('members.removeMember', { name: who(m) })} onclick={() => remove(m.user.id)} '{confirming === m.user.id ? t("members.reallyRemove") : t("members.remove")}'
            }
          } else {
            tr > td class={cellClass} colspan=4 '{t("members.noMembers")}'
          }
        }
      }

      h2 class={headingClass} '{t("members.inviteSomeone")}'
      form.kv-dash-form class="kv:flex kv:flex-wrap kv:gap-3 kv:[align-items:end] kv:[margin:0_0_1rem] kv:text-[0.9rem]" onsubmit={invite} {
        label class={labelClass} {
          span '{t("members.email")}'
          input class={fieldClass} type=email required maxlength=200 value={email} oninput={(e) => (email = e.currentTarget.value)}
        }
        label class={labelClass} {
          span '{t("members.role")}'
          select class={fieldClass} value={role} onchange={(e) => (role = e.currentTarget.value as WorkspaceRole)} {
            option value="viewer" '{t("members.viewerReadResults")}'
            option value="analyst" '{t("members.analystResultsAndExports")}'
            option value="editor" '{t("members.editorSurveysAndResults")}'
            option value="owner" '{t("members.ownerEverything")}'
          }
        }
        button class={buttonClass} type=submit disabled={!email.trim()} '{t("members.invite")}'
      }
      if created {
        .kv-dash-new-token(
          class="kv:flex kv:flex-wrap kv:gap-2 kv:items-center kv:border kv:border-ui-warn kv:bg-ui-warn-soft kv:rounded-lg kv:py-[0.6rem] kv:px-[0.8rem] kv:mb-4 kv:max-w-[48rem]"
          role=status
        ) {
          p class="kv:m-0 kv:basis-full" '{t("members.sendThisLink", { email: created.email })}'
          input.kv-dash-invite-link class="kv:[font-family:ui-monospace,monospace] kv:text-[0.85rem] kv:flex-1 kv:min-w-[16rem]" readonly aria-label={t('members.invitationLink')} value={created.link} onfocus={(e) => e.currentTarget.select()}
          button class={buttonClass} type=button onclick={() => (created = null)} '{t("members.done")}'
        }
      }

      h2 class={headingClass} '{t("members.invitations")}'
      .kv-dash-table-scroll class="kv:overflow-x-auto kv:max-w-full" > table.kv-dash-table.kv-dash-invitation-list class={tableClass} {
        thead > tr {
          th class={cellClass} scope=col '{t("members.email")}'
          th class={cellClass} scope=col '{t("members.role")}'
          th class={cellClass} scope=col '{t("members.expires")}'
          th class={cellClass} scope=col '{t("members.status")}'
          th class={cellClass} scope=col > span.kv-dash-sr class={srClass} '{t("members.revoke")}'
        }
        tbody {
          each invitations as i (i.id) {
            tr {
              td class={cellClass} '{i.email}'
              td class={cellClass} '{i.role}'
              td class={cellClass} '{i.expiresAt.slice(0, 10)}'
              td class={cellClass} '{t(statusText[status(i)])}'
              td class={cellClass} {
                if status(i) === "waiting" {
                  button.kv-dash-danger class="{buttonClass} kv:text-ui-danger" type=button aria-label={t('members.revokeInvitation', { email: i.email })} onclick={() => revoke(i.id)} '{confirming === i.id ? t("members.reallyRevoke") : t("members.revoke")}'
                }
              }
            }
          } else {
            tr > td class={cellClass} colspan=5 '{t("members.noInvitations")}'
          }
        }
      }
    }
  }
</template>
