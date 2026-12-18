<script lang="ts">
  import { textOf, withText, type Choice, type Condition, type SurveyInput } from "@kvesto/core";
  import type { ConditionOwner } from "../doc/conditions.js";
  import ConditionBuilder from "./ConditionBuilder.svelte";
  import { useLabels } from "../labels.js";
  import type { LabelKey } from "../locales/en.js";

  let {
    items,
    onchange,
    noun = "option",
    min = 1,
    images = false,
    exclusive = false,
    pinned = false,
    defaultLocale = "en",
    scores = false,
    survey,
    owner,
  }: {
    items: (Choice & { imageUrl?: string })[];
    onchange: (items: (Choice & { imageUrl?: string })[]) => void;
    /** Also offer "None of the above" per entry (multiple choice). */
    exclusive?: boolean;
    /** Also offer "keep in place" per entry (when the choices are shuffled or sorted). */
    pinned?: boolean;
    /** Also edit an image URL per entry (image choices). */
    images?: boolean;
    /** Also edit what picking an entry scores (a quiz). */
    scores?: boolean;
    /**
     * With both, each entry can be offered (`visibleIf`) or made selectable (`enableIf`) only while a condition holds.
     * `owner` is what the condition may refer to: the question the entries belong to.
     */
    survey?: SurveyInput;
    owner?: ConditionOwner;
    /** Labels may be translated: the field edits this locale's text and keeps the others. */
    defaultLocale?: string;
    /** What one entry is called, for button labels ("option", "row", "column"). */
    noun?: string;
    /** Fewest entries; remove buttons are disabled below it. */
    min?: number;
  } = $props();
  const t = useLabels();
  /** What one entry is called on screen: the noun is an English name, also used for the ids and default texts of new entries. */
  const word = $derived(["option", "field", "card", "group", "row", "column"].includes(noun) ? t(`choices.noun.${noun}` as LabelKey) : noun);

  /** A snapshot of the entry with the patch applied; a key patched to undefined is removed. */
  function patched(c: Choice & { imageUrl?: string }, patch: Partial<Choice & { imageUrl: string }>) {
    const next: Record<string, unknown> = { ...$state.snapshot(c), ...patch };
    for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
    return next as Choice & { imageUrl?: string };
  }
  const edit = (i: number, patch: Partial<Choice & { imageUrl: string }>) => onchange(items.map((c, j) => (j === i ? patched(c, patch) : c)));
  const num = (s: string) => (s.trim() === "" || Number.isNaN(Number(s)) ? undefined : Number(s));
  const remove = (i: number) => onchange(items.filter((_, j) => j !== i));
  const move = (i: number, d: number) => {
    const next = [...items];
    const [c] = next.splice(i, 1);
    next.splice(i + d, 0, c!);
    onchange(next);
  };
  function add() {
    const values = new Set(items.map((c) => c.value));
    let n = items.length + 1;
    while (values.has(`${noun}${n}`)) n++;
    const label = `${noun[0]!.toUpperCase()}${noun.slice(1)} ${n}`;
    onchange([...items, { value: `${noun}${n}`, label, ...(images ? { imageUrl: "https://example.com/image.png" } : {}) }]);
  }

  // Tailwind classes used more than once (prefixed `kv:`; see editor.css).
  const field = "kv:font-inherit kv:text-[0.85rem] kv:py-[0.2rem] kv:px-[0.35rem] kv:min-w-0";
  const rowButton = "kv:font-inherit kv:text-[0.8rem] kv:cursor-pointer";
</script>

<template lang="braceml">
  .kv-choices class="kv:grid kv:gap-[0.3rem]" {
    each items as item, i (i) {
      .kv-choice-row class="kv:grid kv:grid-cols-[1fr_6rem_auto_auto_auto] kv:gap-1" {
        input.kv-choice-label(
          class={field}
          value={textOf(item.label, defaultLocale, defaultLocale)}
          aria-label={t('choices.label', { noun: word, n: i + 1 })}
          oninput={(e) => edit(i, { label: (withText(item.label, defaultLocale, e.currentTarget.value, defaultLocale) ?? "") as string })}
        )
        input.kv-choice-value(
          class={field}
          value={item.value}
          aria-label={t('choices.value', { noun: word, n: i + 1 })}
          oninput={(e) => edit(i, { value: e.currentTarget.value })}
        )
        button type=button class={rowButton} title={t('choices.moveUp')} aria-label={t('choices.moveUpLabel', { noun: word, n: i + 1 })} disabled={i === 0} onclick={() => move(i, -1)} '↑'
        button(
          type=button
          class={rowButton}
          title={t('choices.moveDown')}
          aria-label={t('choices.moveDownLabel', { noun: word, n: i + 1 })}
          disabled={i === items.length - 1}
          onclick={() => move(i, 1)}
        ) '↓'
        button type=button class={rowButton} title={t('choices.remove')} aria-label={t('choices.removeLabel', { noun: word, n: i + 1 })} disabled={items.length <= min} onclick={() => remove(i)} '×'
        if exclusive {
          label.kv-choice-exclusive class="kv:col-span-full kv:flex kv:items-center kv:gap-[0.4rem] kv:text-[0.8rem]" {
            input type=checkbox checked={Boolean(item.exclusive)} aria-label={t('choices.excludesLabel', { noun: word, n: i + 1 })} onchange={(e) => edit(i, { exclusive: e.currentTarget.checked || undefined })}
            span '{t("choices.exclusive")}'
          }
        }
        if pinned {
          label.kv-choice-pinned class="kv:col-span-full kv:flex kv:items-center kv:gap-[0.4rem] kv:text-[0.8rem]" {
            input type=checkbox checked={Boolean(item.pinned)} aria-label={t('choices.keepsLabel', { noun: word, n: i + 1 })} onchange={(e) => edit(i, { pinned: e.currentTarget.checked || undefined })}
            span '{t("choices.pinned")}'
          }
        }
        if scores {
          label.kv-choice-score class="kv:col-span-full kv:flex kv:items-center kv:gap-[0.4rem] kv:text-[0.8rem]" {
            span '{t("choices.score")}'
            input class={field} type=number value={item.score ?? ""} aria-label={t('choices.scoreLabel', { noun: word, n: i + 1 })} oninput={(e) => edit(i, { score: num(e.currentTarget.value) })}
          }
        }
        if survey && owner {
          details.kv-choice-conditions class="kv:col-span-full kv:text-[0.8rem]" open={Boolean(item.visibleIf || item.enableIf)} {
            summary '{t("choices.conditions")}'
            ConditionBuilder(
              survey={survey}
              owner={owner}
              condition={item.visibleIf as Condition | undefined}
              prefix={t('choices.offeredWhen')}
              addLabel={t('choices.offerOnly')}
              onchange={(c) => edit(i, { visibleIf: c })}
            )
            ConditionBuilder(
              survey={survey}
              owner={owner}
              condition={item.enableIf as Condition | undefined}
              prefix={t('choices.selectableWhen')}
              addLabel={t('choices.makeSelectable')}
              onchange={(c) => edit(i, { enableIf: c })}
            )
          }
        }
        if images {
          input.kv-choice-image(
            class="{field} kv:col-span-full"
            value={item.imageUrl ?? ""}
            placeholder={t('choices.imageUrl')}
            aria-label={t('choices.imageUrlLabel', { noun: word, n: i + 1 })}
            oninput={(e) => edit(i, { imageUrl: e.currentTarget.value })}
          )
        }
      }
    }
    button.kv-choice-add type=button class="{rowButton} kv:[justify-self:start]" onclick={add} '{t("choices.add", { noun: word })}'
  }
</template>
