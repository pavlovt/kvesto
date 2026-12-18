<script lang="ts">
  import type { HttpStorageOptions } from "@kvesto/core";
  import { apiError, apiRequest } from "./api.js";

  type List = { id: string; name: string; contacts: number; invited: number; started: number; completed: number; unsubscribed: number; rate: number | null };
  let { api, surveyId }: { api: HttpStorageOptions; surveyId: string } = $props();

  let lists = $state<List[]>([]);
  let error = $state<string | null>(null);
  let notice = $state<string | null>(null);
  let name = $state("");
  let people = $state("");
  let channel = $state<"email" | "sms">("email");
  let subject = $state("");
  let message = $state("Please take a moment to answer this survey: {link}");
  let remind = $state(true);
  let afterDays = $state("3");
  let max = $state("2");
  const path = `/surveys/${encodeURIComponent(surveyId)}`;

  async function load() {
    try {
      lists = (await apiRequest<{ items: List[] }>(api, "GET", `${path}/contact-lists`))?.items ?? [];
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

  /** One person per line: an email address or a phone number, then an optional name, separated by a comma or a tab. */
  function parse(text: string) {
    return text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [address = "", ...rest] = line.split(/[,\t;]/).map((s) => s.trim());
        return { ...(address.includes("@") ? { email: address } : { phone: address }), ...(rest.join(" ") ? { name: rest.join(" ") } : {}) };
      });
  }
  async function create() {
    if (!name.trim()) return;
    try {
      await apiRequest(api, "POST", `${path}/contact-lists`, { name: name.trim(), contacts: parse(people) });
      name = "";
      people = "";
      notice = null;
      await load();
    } catch (e) {
      error = apiError(e);
    }
  }
  async function send(list: List) {
    try {
      const result = await apiRequest<{ sent: number; skipped: number; failed: number }>(api, "POST", `${path}/contact-lists/${encodeURIComponent(list.id)}/send`, {
        channel,
        ...(channel === "email" && subject.trim() ? { subject: subject.trim() } : {}),
        message,
        ...(remind ? { remind: { afterDays: Number(afterDays) || 3, max: Number(max) || 1 } } : {}),
      });
      notice = `${list.name}: ${result!.sent} sent, ${result!.skipped} skipped, ${result!.failed} failed.`;
      error = null;
      await load();
    } catch (e) {
      error = apiError(e);
    }
  }
  async function remindNow() {
    try {
      const result = await apiRequest<{ sent: number; failed: number }>(api, "POST", `${path}/reminders`);
      notice = `Reminders: ${result!.sent} sent, ${result!.failed} failed.`;
      error = null;
      await load();
    } catch (e) {
      error = apiError(e);
    }
  }
  async function remove(id: string) {
    try {
      await apiRequest(api, "DELETE", `${path}/contact-lists/${encodeURIComponent(id)}`);
      await load();
    } catch (e) {
      error = apiError(e);
    }
  }
  const fieldClass = "kv:font-inherit kv:text-[0.85rem]";
  const percent = (rate: number | null) => (rate === null ? "–" : `${Math.round(rate * 100)}%`);
</script>

<template lang="braceml">
  section.kv-dash-card.kv-dash-invitations class="kv:bg-ui-surface kv:border kv:border-ui-border kv:rounded-lg kv:p-4 kv:mb-4 kv:max-w-[48rem] kv:print:hidden" {
    h2 class="kv:text-[1.05rem] kv:[margin:0_0_0.25rem]" 'Invitations'
    if !open {
      button.kv-dash-invitations-open type=button class={fieldClass + " kv:cursor-pointer"} onclick={() => (open = true)} 'Invite people and send reminders…'
    } else {
      p class="kv:text-ui-muted kv:text-[0.9rem]" 'Each person gets a personal link that works until they have finished the survey once. The server needs a way to send messages (sendMessage or sendMail).'
      .kv-dash-list-form class="kv:flex kv:flex-col kv:gap-2 kv:items-start" {
        input class={fieldClass} aria-label="List name" placeholder="List name" value={name} oninput={(e) => (name = e.currentTarget.value)}
        textarea class={fieldClass} aria-label="People" rows=4 cols=50 placeholder="ana@example.com, Ana" value={people} oninput={(e) => (people = e.currentTarget.value)}
        button.kv-dash-list-create type=button class={fieldClass + " kv:cursor-pointer"} onclick={create} 'Add list'
      }
      if error {
        p class="kv-dash-error kv:text-ui-danger" '{error}'
      }
      if notice {
        p class="kv-dash-notice kv:text-[0.9rem]" role=status '{notice}'
      }
      if lists.length {
        .kv-dash-send-form class="kv:flex kv:flex-col kv:gap-2 kv:items-start kv:my-3" {
          label class="kv:flex kv:gap-[0.35rem] kv:items-center" {
            span 'Send by'
            select class={fieldClass} value={channel} onchange={(e) => (channel = e.currentTarget.value as "email" | "sms")} {
              option value=email 'Email'
              option value=sms 'SMS'
            }
          }
          if channel === "email" {
            input class={fieldClass} aria-label="Subject" placeholder="Subject" value={subject} oninput={(e) => (subject = e.currentTarget.value)}
          }
          textarea class={fieldClass} aria-label="Message" rows=3 cols=50 value={message} oninput={(e) => (message = e.currentTarget.value)}
          .kv-dash-remind-options class="kv:flex kv:gap-[0.35rem] kv:items-center" {
            label class="kv:flex kv:gap-[0.35rem] kv:items-center" {
              input type=checkbox checked={remind} onchange={(e) => (remind = e.currentTarget.checked)}
              span 'Remind those who have not finished, every'
            }
            input class={fieldClass + " kv:w-14"} type=number min=1 max=60 aria-label="Days between reminders" value={afterDays} oninput={(e) => (afterDays = e.currentTarget.value)}
            span 'days, at most'
            input class={fieldClass + " kv:w-14"} type=number min=1 max=5 aria-label="Most reminders" value={max} oninput={(e) => (max = e.currentTarget.value)}
            span 'times'
          }
        }
        table.kv-dash-lists class="kv:border-collapse kv:text-[0.9rem]" {
          thead > tr {
            th class="kv:text-left kv:pr-3" 'List'
            th class="kv:text-right kv:pr-3" 'People'
            th class="kv:text-right kv:pr-3" 'Invited'
            th class="kv:text-right kv:pr-3" 'Started'
            th class="kv:text-right kv:pr-3" 'Completed'
            th class="kv:text-right kv:pr-3" 'Stopped'
            th class="kv:text-right kv:pr-3" 'Rate'
            th
          }
          tbody {
            each lists as list (list.id) {
              tr.kv-dash-list {
                td class="kv:pr-3" '{list.name}'
                td class="kv:text-right kv:pr-3" '{list.contacts}'
                td class="kv:text-right kv:pr-3" '{list.invited}'
                td class="kv:text-right kv:pr-3" '{list.started}'
                td class="kv:text-right kv:pr-3" '{list.completed}'
                td class="kv:text-right kv:pr-3" '{list.unsubscribed}'
                td.kv-dash-list-rate class="kv:text-right kv:pr-3" '{percent(list.rate)}'
                td class="kv:flex kv:gap-1" {
                  button.kv-dash-list-send type=button class={fieldClass + " kv:cursor-pointer"} onclick={() => send(list)} 'Send invitations'
                  button.kv-dash-list-delete type=button class={fieldClass + " kv:cursor-pointer"} onclick={() => remove(list.id)} 'Delete'
                }
              }
            }
          }
        }
        button.kv-dash-remind type=button class={fieldClass + " kv:cursor-pointer kv:mt-2"} onclick={remindNow} 'Send due reminders now'
      }
    }
  }
</template>
