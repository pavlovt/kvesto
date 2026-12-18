<script lang="ts">
  import { useLabels } from "../../labels.js";
  import { gridCellQuestion, type GridColumn, type Question, type Validator, type Choice } from "@kvesto/core";
  import ChoiceList from "../ChoiceList.svelte";
  import ValidatorList from "../ValidatorList.svelte";
  import { labelClass, checkClass, fieldClass, buttonClass, h4Class, type Loose } from "./shared.js";

  let {
    el,
    set,
    tx,
    textValue,
    dl,
  }: {
    el: Loose;
    set: (key: string, value: unknown) => void;
    tx: (v: unknown) => string;
    textValue: (old: unknown, value: unknown) => unknown;
    dl: string;
  } = $props();
  const t = useLabels();
  const editColumn = (i: number, patch: Loose) => {
    if (!el) return;
    const columns = (el.columns as Loose[]).map((c, j) => {
      if (j !== i) return c;
      const out: Loose = { ...c };
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined || v === "" || v === false) delete out[k];
        else out[k] = v;
      }
      if (out.cellType === "dropdown" && !out.choices) out.choices = [{ value: "a", label: "Option A" }];
      if (out.cellType !== "dropdown") delete out.choices;
      return out;
    });
    set("columns", columns);
  };
  function addColumn() {
    if (!el) return;
    const cols = el.columns as Loose[];
    set("columns", [...cols, { value: `col${cols.length + 1}`, label: `Column ${cols.length + 1}`, cellType: "text" }]);
  }
  const cellTypes = ["text", "number", "dropdown", "boolean"];
</script>

<template lang="braceml">
  if el.type === "grid" {
    h4 class={h4Class} '{t("props.columns")}'
    each el.columns as col, ci (ci) {
      .kv-props-column class="kv:border kv:border-ui-border kv:rounded-md kv:p-[0.4rem] kv:grid kv:gap-[0.3rem]" {
        label class={labelClass} {
          span '{t("props.label")}'
          input class={fieldClass} value={tx(col.label)} oninput={(e) => editColumn(ci, { label: textValue(col.label, e.currentTarget.value) })}
        }
        label class={labelClass} {
          span '{t("props.value")}'
          input class={fieldClass} value={col.value} oninput={(e) => editColumn(ci, { value: e.currentTarget.value })}
        }
        label class={labelClass} {
          span '{t("props.cell")}'
          select class={fieldClass} value={col.cellType} onchange={(e) => editColumn(ci, { cellType: e.currentTarget.value })} {
            each cellTypes as cellType (cellType) {
              option value={cellType} '{cellType}'
            }
          }
        }
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={Boolean(col.required)} onchange={(e) => editColumn(ci, { required: e.currentTarget.checked })}
          span '{t("props.requiredInEachRow")}'
        }
        if col.cellType === "dropdown" {
          ChoiceList defaultLocale={dl} items={col.choices ?? []} onchange={(items) => editColumn(ci, { choices: items })}
        }
        if col.cellType === "text" || col.cellType === "number" {
          ValidatorList(
            defaultLocale={dl}
            question={gridCellQuestion(el as Question, col as GridColumn)}
            items={(col.validators ?? []) as Validator[]}
            onchange={(items) => editColumn(ci, { validators: items })}
          )
        }
        button(
          class={buttonClass}
          type=button
          disabled={el.columns.length <= 1}
          onclick={() => set("columns", (el!.columns as Loose[]).filter((_, j) => j !== ci))}
        ) '{t("props.removeColumn")}'
      }
    }
    button class={buttonClass} type=button onclick={addColumn} '{t("props.addColumn")}'
  }
</template>
