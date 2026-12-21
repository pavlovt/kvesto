<script lang="ts">
  import type { HttpStorageOptions } from "@kvesto/core";
  import { apiError, apiRequest } from "./api.js";
  import { useLabels } from "./labels.js";

  type List = { id: string; name: string; contacts: number; invited: number; started: number; completed: number; unsubscribed: number; rate: number | null };
  let { api, surveyId }: { api: HttpStorageOptions; surveyId: string } = $props();
  const t = useLabels();

  let lists = $state<List[]>([]);
  let error = $state<string | null>(null);
  let notice = $state<string | null>(null);
  let name = $state("");
  let people = $state("");
  let channel = $state<"email" | "sms">("email");
  let subject = $state("");
  let message = $state(t("invitations.defaultMessage"));
  let remind = $state(true);
  let afterDays = $state("3");
  let max = $state("2");
  const path = $derived(`/surveys/${encodeURIComponent(surveyId)}`);

  let seq = 0;
  async function load() {
    const mine = ++seq;
    try {
      const items = (await apiRequest<{ items: List[] }>(api, "GET", `${path}/contact-lists`))?.items ?? [];
      if (mine !== seq) return;
      lists = items;
      error = null;
    } catch (e) {
      if (mine === seq) error = apiError(e, t);
    }
  }
  // Nothing is fetched until the card is opened.
  let open = $state(false);
  $effect(() => {
    void surveyId;
    lists = [];
    notice = null;
    error = null;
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
      error = apiError(e, t);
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
      notice = t("invitations.sendResult", { name: list.name, sent: result!.sent, skipped: result!.skipped, failed: result!.failed });
      error = null;
      await load();
    } catch (e) {
      error = apiError(e, t);
    }
  }
  async function remindNow() {
    try {
      const result = await apiRequest<{ sent: number; failed: number }>(api, "POST", `${path}/reminders`);
      notice = t("invitations.remindersResult", { sent: result!.sent, failed: result!.failed });
      error = null;
      await load();
    } catch (e) {
      error = apiError(e, t);
    }
  }
  async function remove(id: string) {
    try {
      await apiRequest(api, "DELETE", `${path}/contact-lists/${encodeURIComponent(id)}`);
      await load();
    } catch (e) {
      error = apiError(e, t);
    }
  }
  const fieldClass = "kv:font-inherit kv:text-[0.85rem]";
  const percent = (rate: number | null) => (rate === null ? "–" : `${Math.round(rate * 100)}%`);
</script>

<template lang="braceml">
  section.kv-dash-card.kv-dash-invitations class="kv:bg-ui-surface kv:border kv:border-ui-border kv:rounded-lg kv:p-4 kv:mb-4 kv:max-w-[48rem] kv:print:hidden" {
    h2 class="kv:text-[1.05rem] kv:[margin:0_0_0.25rem]" '{t("invitations.invitations")}'
    if !open {
      button.kv-dash-invitations-open type=button class={fieldClass + " kv:cursor-pointer"} onclick={() => (open = true)} '{t("invitations.invitePeopleAndSend")}'
    } else {
      p class="kv:text-ui-muted kv:text-[0.9rem]" '{t("invitations.eachPersonGetsA")}'
      .kv-dash-list-form class="kv:flex kv:flex-col kv:gap-2 kv:items-start" {
        input class={fieldClass} aria-label={t('invitations.listName')} placeholder={t('invitations.listName')} value={name} oninput={(e) => (name = e.currentTarget.value)}
        textarea class={fieldClass} aria-label={t('invitations.people')} rows=4 cols=50 placeholder="ana@example.com, Ana" value={people} oninput={(e) => (people = e.currentTarget.value)}
        button.kv-dash-list-create type=button class={fieldClass + " kv:cursor-pointer"} onclick={create} '{t("invitations.addList")}'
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
            span '{t("invitations.sendBy")}'
            select class={fieldClass} value={channel} onchange={(e) => (channel = e.currentTarget.value as "email" | "sms")} {
              option value=email '{t("invitations.email")}'
              option value=sms '{t("invitations.sms")}'
            }
          }
          if channel === "email" {
            input class={fieldClass} aria-label={t('invitations.subject')} placeholder={t('invitations.subject')} value={subject} oninput={(e) => (subject = e.currentTarget.value)}
          }
          textarea class={fieldClass} aria-label={t('invitations.message')} rows=3 cols=50 value={message} oninput={(e) => (message = e.currentTarget.value)}
          .kv-dash-remind-options class="kv:flex kv:gap-[0.35rem] kv:items-center" {
            label class="kv:flex kv:gap-[0.35rem] kv:items-center" {
              input type=checkbox checked={remind} onchange={(e) => (remind = e.currentTarget.checked)}
              span '{t("invitations.remindThoseWhoHave")}'
            }
            input class={fieldClass + " kv:w-14"} type=number min=1 max=60 aria-label={t('invitations.daysBetweenReminders')} value={afterDays} oninput={(e) => (afterDays = e.currentTarget.value)}
            span '{t("invitations.daysAtMost")}'
            input class={fieldClass + " kv:w-14"} type=number min=1 max=5 aria-label={t('invitations.mostReminders')} value={max} oninput={(e) => (max = e.currentTarget.value)}
            span '{t("invitations.times")}'
          }
        }
        table.kv-dash-lists class="kv:border-collapse kv:text-[0.9rem]" {
          thead > tr {
            th class="kv:text-left kv:pr-3" '{t("invitations.list")}'
            th class="kv:text-right kv:pr-3" '{t("invitations.people")}'
            th class="kv:text-right kv:pr-3" '{t("invitations.invited")}'
            th class="kv:text-right kv:pr-3" '{t("invitations.started")}'
            th class="kv:text-right kv:pr-3" '{t("invitations.completed")}'
            th class="kv:text-right kv:pr-3" '{t("invitations.stopped")}'
            th class="kv:text-right kv:pr-3" '{t("invitations.rate")}'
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
                  button.kv-dash-list-send type=button class={fieldClass + " kv:cursor-pointer"} onclick={() => send(list)} '{t("invitations.sendInvitations")}'
                  button.kv-dash-list-delete type=button class={fieldClass + " kv:cursor-pointer"} onclick={() => remove(list.id)} '{t("invitations.delete")}'
                }
              }
            }
          }
        }
        button.kv-dash-remind type=button class={fieldClass + " kv:cursor-pointer kv:mt-2"} onclick={remindNow} '{t("invitations.sendDueRemindersNow")}'
      }
    }
  }
</template>
