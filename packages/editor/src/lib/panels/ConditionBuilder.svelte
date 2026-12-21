<script lang="ts">
  import type { Comparison, Condition, ConditionOperator, ConditionValue, SurveyInput } from "@kvesto/core";
  import {
    addTo,
    choicesOf,
    comparisonFor,
    conditionSources,
    describeCondition,
    expressionError,
    expressionFor,
    groupItems,
    invalidReferences,
    isGroup,
    operatorLabel,
    operatorsFor,
    setAt,
    switchGroup,
    toggleNot,
    valueKind,
    withOperator,
    type ConditionOwner,
    type ConditionPath,
    type ConditionSource,
  } from "../doc/conditions.js";
  import { useLabels } from "../labels.js";

  let {
    survey,
    owner,
    condition,
    onchange,
    prefix,
    addLabel,
  }: {
    survey: SurveyInput;
    /** The question, panel or page the condition belongs to: decides which questions it may use. */
    owner: ConditionOwner;
    condition: Condition | undefined;
    /** Called with the new condition (undefined removes it). `typing` is true for keystrokes in a value field. */
    onchange: (condition: Condition | undefined, typing: boolean) => void;
    /** Words before the plain-language summary. */
    prefix?: string;
    addLabel?: string;
  } = $props();
  const t = useLabels();
  const prefixText = $derived(prefix ?? t("conditions.shownWhen"));
  const addText = $derived(addLabel ?? t("conditions.addCondition"));

  const sources = $derived(conditionSources(survey, owner, {}, t));
  const byId = $derived(new Map(sources.map((s) => [s.id, s])));
  const bad = $derived(condition ? invalidReferences(survey, owner, condition) : []);
  const fresh = (): Comparison | null => {
    const s = sources.at(-1);
    return s ? comparisonFor(s) : null;
  };

  const put = (path: ConditionPath, node: Condition | undefined, typing = false) =>
    onchange(setAt(condition, path, node), typing);
  function addRule(path: ConditionPath, at: Condition) {
    const c = fresh();
    if (c) put(path, addTo(at, c));
  }
  function addGroup(path: ConditionPath, at: Condition) {
    const c = fresh();
    if (c) put(path, addTo(at, { any: [c] }));
  }
  function start() {
    const c = fresh();
    if (c) onchange(c, false);
  }
  const addExpression = (path: ConditionPath, at: Condition) => put(path, addTo(at, expressionFor(sources.at(-1))));

  const sourceOf = (c: Comparison): ConditionSource | undefined => {
    const s = byId.get(c.question);
    return s && (s.scope ?? undefined) === (c.scope ?? undefined) ? s : undefined;
  };
  const pickQuestion = (path: ConditionPath, c: Comparison, id: string) => {
    const s = byId.get(id);
    if (s) put(path, comparisonFor(s, c));
  };
  const setValue = (path: ConditionPath, c: Comparison, value: Comparison["value"], typing = false) =>
    put(path, value === undefined ? (({ value: _drop, ...rest }) => rest)(c) : { ...c, value }, typing);
  const list = (c: Comparison): ConditionValue[] => (Array.isArray(c.value) ? c.value : c.value === undefined ? [] : [c.value]);
  const toggleChoice = (path: ConditionPath, c: Comparison, v: string, on: boolean) => {
    const now = list(c).filter((x) => x !== v);
    setValue(path, c, on ? [...now, v] : now);
  };
  const parseList = (text: string, numbers: boolean): ConditionValue[] =>
    text
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => (numbers ? Number(s) : s))
      .filter((v) => !(typeof v === "number" && Number.isNaN(v)));
  const quoted = (ids: string[]) => ids.map((id) => `"${id}"`).join(", ");
  const parseNumber = (text: string): number | undefined => (text.trim() === "" || Number.isNaN(Number(text)) ? undefined : Number(text));

  // Tailwind classes used more than once (prefixed `kv:`; see editor.css).
  const fieldClass = "kv:font-inherit kv:text-[0.85rem] kv:py-[0.15rem] kv:px-[0.3rem] kv:min-w-0 kv:max-w-full";
  const buttonClass = "kv:font-inherit kv:text-[0.85rem] kv:cursor-pointer";
  const rowClass = "kv:flex kv:flex-wrap kv:gap-1 kv:items-center";
  const errorClass = "kv:m-0 kv:text-ui-danger";
</script>

<template lang="braceml">
  snippet valueField(c: Comparison, s: ConditionSource, path: ConditionPath) {
    @const kind = valueKind(s, c.op)
    if kind === "choice" {
      select.kv-cond-value class={fieldClass} aria-label={t('conditions.value')} value={String(c.value ?? "")} onchange={(e) => setValue(path, c, e.currentTarget.value)} {
        each choicesOf(s, survey.defaultLocale) as o (o.value) {
          option value={o.value} '{o.label}'
        }
      }
    } else if kind === "choices" {
      .kv-cond-choices class="kv:flex kv:flex-wrap kv:gap-y-[0.15rem] kv:gap-x-[0.6rem]" role=group aria-label={t('conditions.values')} {
        each choicesOf(s, survey.defaultLocale) as o (o.value) {
          label class="kv:flex kv:gap-1 kv:items-center" {
            input(
              type=checkbox
              checked={list(c).includes(o.value)}
              onchange={(e) => toggleChoice(path, c, o.value, e.currentTarget.checked)}
            )
            span '{o.label}'
          }
        }
      }
    } else if kind === "boolean" {
      select.kv-cond-value class={fieldClass} aria-label={t('conditions.value')} value={c.value === false ? "false" : "true"} onchange={(e) => setValue(path, c, e.currentTarget.value === "true")} {
        option value="true" '{s.question.labelTrue ?? t("conditions.yes")}'
        option value="false" '{s.question.labelFalse ?? t("conditions.no")}'
      }
    } else if kind === "number" {
      input.kv-cond-value(
        class={fieldClass}
        type=number
        aria-label={t('conditions.value')}
        value={typeof c.value === "number" ? c.value : ""}
        oninput={(e) => setValue(path, c, parseNumber(e.currentTarget.value) ?? c.value, true)}
      )
    } else if kind === "date" {
      input.kv-cond-value class={fieldClass} type=date aria-label={t('conditions.value')} value={String(c.value ?? "")} oninput={(e) => setValue(path, c, e.currentTarget.value, true)}
    } else if kind === "text" {
      input.kv-cond-value class={fieldClass} aria-label={t('conditions.value')} value={String(c.value ?? "")} oninput={(e) => setValue(path, c, e.currentTarget.value, true)}
    } else if kind === "numbers" || kind === "texts" {
      input.kv-cond-value(
        class={fieldClass}
        aria-label={t('conditions.valuesSeparated')}
        placeholder="a, b, c"
        value={list(c).join(", ")}
        onchange={(e) => setValue(path, c, parseList(e.currentTarget.value, kind === "numbers"))}
      )
    }
  }

  snippet node(c: Condition, path: ConditionPath) {
    if "not" in c {
      .kv-cond-not class="kv:[border-left:3px_solid_var(--kv-ui-danger-line,#fca5a5)] kv:[padding:0.2rem_0_0.2rem_0.5rem] kv:grid kv:gap-[0.3rem]" {
        .kv-cond-head class={rowClass} {
          strong '{t("conditions.negate")}'
          button class={buttonClass} type=button title={t('conditions.removeNotTitle')} onclick={() => put(path, c.not)} '{t("conditions.removeNot")}'
        }
        @render node(c.not, [...path, "not"])
      }
    } else if isGroup(c) {
      .kv-cond-group class="kv:[border-left:3px_solid_var(--kv-ui-accent-line,#bfdbfe)] kv:[padding:0.2rem_0_0.2rem_0.5rem] kv:grid kv:gap-[0.3rem]" {
        .kv-cond-head class={rowClass} {
          select(
            class={fieldClass}
            aria-label={t('conditions.groupType')}
            value={"all" in c ? "all" : "any"}
            onchange={(e) => put(path, switchGroup(c, e.currentTarget.value as "all" | "any"))}
          ) {
            option value="all" '{t("conditions.allTrue")}'
            option value="any" '{t("conditions.anyTrue")}'
          }
          button class={buttonClass} type=button title={t('conditions.negateGroup')} onclick={() => put(path, toggleNot(c))} '{t("conditions.negate")}'
          button class={buttonClass} type=button title={t('conditions.removeGroupTitle')} aria-label={t('conditions.removeGroup')} onclick={() => put(path, undefined)} '×'
        }
        each groupItems(c) as child, i (i) {
          @render node(child, [...path, i])
        }
        .kv-cond-actions class={rowClass} {
          button class={buttonClass} type=button onclick={() => addRule(path, c)} '{t("conditions.addRule")}'
          button class={buttonClass} type=button onclick={() => addGroup(path, c)} '{t("conditions.addGroup")}'
          button class={buttonClass} type=button onclick={() => addExpression(path, c)} '{t("conditions.addExpression")}'
        }
      }
    } else if "expr" in c {
      @const error = expressionError(c.expr, t)
      .kv-cond-rule.kv-cond-expr class={rowClass} class:kv-cond-rule--bad={!!error} {
        input.kv-cond-expr-input(
          class={`${fieldClass} kv:flex-[1_1_14rem] kv:[font-family:ui-monospace,monospace]!`}
          aria-label={t('conditions.expression')}
          spellcheck=false
          placeholder={"{age} >= 18 and {role} = 'dev'"}
          value={c.expr}
          oninput={(e) => put(path, { expr: e.currentTarget.value }, true)}
        )
        button class={buttonClass} type=button title={t('conditions.negateExpression')} onclick={() => put(path, toggleNot(c))} '{t("conditions.negate")}'
        button class={buttonClass} type=button title={t('conditions.removeExpressionTitle')} aria-label={t('conditions.removeExpression')} onclick={() => put(path, undefined)} '×'
        if error {
          p.kv-cond-error class="{errorClass} kv:basis-full" role=alert '{error}'
        }
      }
    } else {
      @const s = sourceOf(c)
      .kv-cond-rule class={rowClass} class:kv-cond-rule--bad={!s} {
        select.kv-cond-question class={`${fieldClass} ${s ? '' : 'kv:[border-color:var(--kv-ui-danger,#dc2626)]'}`} aria-label={t('conditions.question')} value={s ? s.id : ""} onchange={(e) => pickQuestion(path, c, e.currentTarget.value)} {
          if !s {
            option value="" disabled '{t("conditions.cantUse", { id: c.question })}'
          }
          each sources as src (src.id) {
            option value={src.id} '{src.label}{src.scope === "parent" ? " " + t("conditions.itemAround") : src.scope ? " " + t("conditions.sameItem") : ""}'
          }
        }
        if s && s.type === "matrix" {
          select.kv-cond-row class={fieldClass} aria-label={t('conditions.row')} value={c.row ?? ""} onchange={(e) => put(path, { ...c, row: e.currentTarget.value })} {
            each s.question.rows ?? [] as r (r.value) {
              option value={r.value} '{r.label}'
            }
          }
        }
        if s {
          select.kv-cond-op(
            class={fieldClass}
            aria-label={t('conditions.operator')}
            value={c.op}
            onchange={(e) => put(path, withOperator(s, c, e.currentTarget.value as ConditionOperator))}
          ) {
            each operatorsFor(s) as op (op) {
              option value={op} '{operatorLabel(op, t)}'
            }
          }
          @render valueField(c, s, path)
        }
        button class={buttonClass} type=button title={t('conditions.negateRule')} onclick={() => put(path, toggleNot(c))} '{t("conditions.negate")}'
        button class={buttonClass} type=button title={t('conditions.removeRuleTitle')} aria-label={t('conditions.removeRule')} onclick={() => put(path, undefined)} '×'
      }
    }
  }

  .kv-cond class="kv:grid kv:gap-[0.35rem] kv:text-[0.85rem]" {
    if !condition {
      if sources.length {
        .kv-cond-actions class={rowClass} {
          button.kv-cond-start class={`${buttonClass} kv:[justify-self:start]`} type=button onclick={start} '{addText}'
          button class={buttonClass} type=button onclick={() => onchange(expressionFor(sources.at(-1)), false)} '{t("conditions.writeExpression")}'
        }
      } else {
        p.kv-cond-none class="kv:m-0 kv:text-ui-subtle kv:italic" '{t("conditions.none")}'
      }
    } else {
      p.kv-cond-summary class="kv:m-0 kv:text-ui-text-2" {
        strong '{prefixText}'
        ' {describeCondition(survey, condition, t)}'
      }
      if bad.length {
        p.kv-cond-error class={errorClass} '{t("conditions.badReference", { ids: quoted(bad) })}'
      }
      @render node(condition, [])
      .kv-cond-actions class={rowClass} {
        if !isGroup(condition) {
          button class={buttonClass} type=button disabled={!sources.length} onclick={() => addRule([], condition!)} '{t("conditions.addRule")}'
          button class={buttonClass} type=button disabled={!sources.length} onclick={() => addGroup([], condition!)} '{t("conditions.addGroup")}'
          button class={buttonClass} type=button onclick={() => addExpression([], condition!)} '{t("conditions.addExpression")}'
        }
        button.kv-cond-clear class={`${buttonClass} kv:[justify-self:start]`} type=button onclick={() => onchange(undefined, false)} '{t("conditions.remove")}'
      }
    }
  }
</template>
