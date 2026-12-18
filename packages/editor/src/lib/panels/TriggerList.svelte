<script lang="ts">
  import type { Condition, SurveyInput, Trigger, TriggerAction } from "@kvesto/core";

  type SetValue = Extract<TriggerAction, { type: "setValue" }>["value"];
  import { conditionSources } from "../doc/conditions.js";
  import ConditionBuilder from "./ConditionBuilder.svelte";
  import { useLabels } from "../labels.js";
  import type { LabelKey } from "../locales/en.js";

  let {
    survey,
    triggers,
    onchange,
    actions,
  }: {
    survey: SurveyInput;
    /** The host functions that can be called (`createSurvey({ actions })`). With them, the name is picked from a list. */
    actions?: string[];
    triggers: Trigger[];
    /** Called with the new list (undefined when empty). `typing` is true for keystrokes. */
    onchange: (triggers: Trigger[] | undefined, typing: boolean) => void;
  } = $props();
  const t = useLabels();

  // Every question outside repeats may be used or set; computed ones can't be set.
  const sources = $derived(conditionSources(survey, { survey: true }, {}, t));
  const settable = $derived(sources.filter((s) => s.type !== "computed"));
  const pages = $derived(survey.pages.map((p) => p.id));

  const kinds: { type: TriggerAction["type"]; label: LabelKey }[] = [
    { type: "setValue", label: "triggers.setValue" },
    { type: "copyValue", label: "triggers.copyValue" },
    { type: "skipToPage", label: "triggers.skipToPage" },
    { type: "complete", label: "triggers.complete" },
    { type: "call", label: "triggers.call" },
  ];

  // Plain copies: the survey comes in as reactive state, which the document can't clone.
  const set = (next: Trigger[], typing = false) => onchange(next.length ? $state.snapshot(next) : undefined, typing);
  const edit = (i: number, patch: Partial<Trigger>, typing = false) =>
    set(triggers.map((x, j) => (j === i ? { ...x, ...patch } : x)), typing);

  function actionOf(type: TriggerAction["type"]): TriggerAction {
    const first = settable[0]?.id ?? "";
    switch (type) {
      case "setValue":
        return { type, question: first, value: "" };
      case "copyValue":
        return { type, from: sources[0]?.id ?? "", to: settable.at(-1)?.id ?? first };
      case "skipToPage":
        return { type, page: pages.at(-1) ?? "" };
      case "complete":
        return { type };
      case "call":
        return { type, name: actions?.[0] ?? "action" };
    }
  }

  function add() {
    const s = sources.at(-1);
    if (!s) return;
    set([...triggers, { when: { question: s.id, op: "notEmpty" }, action: actionOf("setValue") }]);
  }

  /** The value text typed in for a "set an answer" action, as the answer the target question takes. */
  function parseValue(questionId: string, text: string): SetValue {
    const type = sources.find((s) => s.id === questionId)?.type;
    if (type === "boolean") return text.trim().toLowerCase() === "true";
    if (type === "rating") return Number(text);
    if (type === "multiple-choice" || type === "ranking") {
      return text
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
    }
    return text;
  }
  const valueText = (v: unknown) => (Array.isArray(v) ? v.join(", ") : v === undefined || v === null ? "" : String(v));

  // Tailwind classes used more than once (prefixed `kv:`; see editor.css).
  const controlClass = "kv:font-inherit kv:text-[0.85rem] kv:min-w-0";
</script>

<template lang="braceml">
  .kv-triggers class="kv:grid kv:gap-2" {
    each triggers as trigger, i (i) {
      .kv-trigger class="kv:border kv:border-ui-border kv:rounded-md kv:p-[0.4rem] kv:grid kv:gap-[0.35rem]" {
        ConditionBuilder(
          survey={survey}
          owner={{ survey: true }}
          condition={trigger.when}
          prefix={t('triggers.when')}
          addLabel={t('triggers.setCondition')}
          onchange={(c, typing) => c && edit(i, { when: c as Condition }, typing)}
        )
        .kv-trigger-action class="kv:flex kv:flex-wrap kv:gap-1 kv:items-center kv:text-[0.85rem]" {
          select(
            class={controlClass}
            aria-label={t('triggers.action')}
            value={trigger.action.type}
            onchange={(e) => edit(i, { action: actionOf(e.currentTarget.value as TriggerAction["type"]) })}
          ) {
            each kinds as k (k.type) {
              option value={k.type} '{t(k.label)}'
            }
          }
          if trigger.action.type === "setValue" {
            @const a = trigger.action
            select class={controlClass} aria-label={t('triggers.questionToSet')} value={a.question} onchange={(e) => edit(i, { action: { ...a, question: e.currentTarget.value } })} {
              each settable as s (s.id) {
                option value={s.id} '{s.label}'
              }
            }
            input(
              class={controlClass}
              aria-label={t('triggers.value')}
              placeholder={t('triggers.value')}
              value={valueText(a.value)}
              oninput={(e) => edit(i, { action: { ...a, value: parseValue(a.question, e.currentTarget.value) } }, true)}
            )
          } else if trigger.action.type === "copyValue" {
            @const a = trigger.action
            select class={controlClass} aria-label={t('triggers.copyFrom')} value={a.from} onchange={(e) => edit(i, { action: { ...a, from: e.currentTarget.value } })} {
              each sources as s (s.id) {
                option value={s.id} '{s.label}'
              }
            }
            span '{t("triggers.to")}'
            select class={controlClass} aria-label={t('triggers.copyTo')} value={a.to} onchange={(e) => edit(i, { action: { ...a, to: e.currentTarget.value } })} {
              each settable as s (s.id) {
                option value={s.id} '{s.label}'
              }
            }
          } else if trigger.action.type === "call" {
            @const a = trigger.action
            if actions?.length {
              select class={controlClass} aria-label={t('triggers.functionName')} value={a.name} onchange={(e) => edit(i, { action: { ...a, name: e.currentTarget.value } })} {
                each (actions.includes(a.name) ? actions : [a.name, ...actions]) as name (name) {
                  option value={name} '{actions.includes(name) ? name : t("triggers.notRegistered", { name })}'
                }
              }
            } else {
              input class={controlClass} aria-label={t('triggers.functionName')} value={a.name} onchange={(e) => edit(i, { action: { ...a, name: e.currentTarget.value } })}
            }
            label class="kv:inline-flex kv:items-center kv:gap-1" {
              input type=checkbox checked={a.wait === true} onchange={(e) => edit(i, { action: { ...a, wait: e.currentTarget.checked || undefined } })}
              span '{t("triggers.wait")}'
            }
          } else if trigger.action.type === "skipToPage" {
            @const a = trigger.action
            select class={controlClass} aria-label={t('triggers.page')} value={a.page} onchange={(e) => edit(i, { action: { ...a, page: e.currentTarget.value } })} {
              each pages as p (p) {
                option value={p} '{p}'
              }
            }
          }
          button class={controlClass} type=button aria-label={t('triggers.remove', { n: i + 1 })} onclick={() => set(triggers.filter((_, j) => j !== i))} '×'
        }
      }
    }
    if sources.length {
      button class="{controlClass} kv:[justify-self:start]" type=button onclick={add} '{t("triggers.add")}'
    } else {
      p.kv-trigger-none class="kv:m-0 kv:text-ui-subtle kv:italic kv:text-[0.85rem]" '{t("triggers.none")}'
    }
  }
</template>
