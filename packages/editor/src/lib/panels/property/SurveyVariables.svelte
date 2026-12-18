<script lang="ts">
  import { useLabels } from "../../labels.js";
  import type { DocumentState, SurveyDocument } from "../../doc/document.js";
  import { expressionError } from "../../doc/conditions.js";
  import { fieldClass, buttonClass, h3Class, hintClass, errorClass, type Loose } from "./shared.js";

  let {
    doc,
    docState: view,
  }: {
    doc: SurveyDocument;
    docState: DocumentState;
  } = $props();
  const t = useLabels();
  // Survey variables: named expressions.
  const variables = $derived(((view.survey as Loose).variables ?? []) as { name: string; expr: string }[]);
  const setVariables = (next: { name: string; expr: string }[], key = "") =>
    doc.updateSurvey({ variables: next.length ? next : undefined } as Loose, key ? { mergeKey: key } : {});
  const editVariable = (i: number, patch: Partial<{ name: string; expr: string }>) =>
    setVariables(variables.map((v, j) => (j === i ? { ...v, ...patch } : v)), `survey.variables.${i}`);
  function addVariable() {
    let n = variables.length + 1;
    while (variables.some((v) => v.name === `var${n}`)) n++;
    setVariables([...variables, { name: `var${n}`, expr: "0" }]);
  }
</script>

<template lang="braceml">
  h3 class={h3Class} '{t("props.variables")}'
  p.kv-props-hint class={hintClass} '{t("props.variablesHint")}'
  each variables as v, vi (vi) {
    .kv-props-variable class="kv:grid kv:grid-cols-[6rem_1fr_auto] kv:gap-1 kv:items-center kv:mb-[0.3rem]" {
      input class={fieldClass} aria-label={t('props.variableName')} value={v.name} oninput={(e) => editVariable(vi, { name: e.currentTarget.value })}
      input.kv-props-expr class={fieldClass} aria-label={t('props.variableExpression')} spellcheck=false value={v.expr} oninput={(e) => editVariable(vi, { expr: e.currentTarget.value })}
      button class={buttonClass} type=button aria-label={t('props.removeVariable', { name: v.name })} onclick={() => setVariables(variables.filter((_, j) => j !== vi))} '×'
      if expressionError(v.expr, t) {
        p.kv-props-error class="{errorClass} kv:col-span-full" '{expressionError(v.expr, t)}'
      }
    }
  }
  button class={buttonClass} type=button onclick={addVariable} '{t("props.addAVariable")}'
</template>
