<script lang="ts">
  import { useLabels } from "../../labels.js";
  import { labelClass, checkClass, fieldClass, num, type Loose } from "./shared.js";

  let {
    el,
    set,
    tx,
    textValue,
    repeatDepth,
  }: {
    el: Loose;
    set: (key: string, value: unknown) => void;
    tx: (v: unknown) => string;
    textValue: (old: unknown, value: unknown) => unknown;
    repeatDepth: number;
  } = $props();
  const t = useLabels();
  const setRepeat = (key: string, value: unknown) => {
    if (!el) return;
    const next: Loose = { ...(el.repeat ?? {}) };
    const v = textValue(next[key], value);
    if (v === undefined || v === "") delete next[key];
    else next[key] = v;
    set("repeat", next);
  };
</script>

<template lang="braceml">
  if el.type === "panel" {
    label.kv-props-check class={checkClass} {
      input(
        type=checkbox
        checked={Boolean(el.repeat)}
        disabled={repeatDepth >= 2 && !el.repeat}
        onchange={(e) => set("repeat", e.currentTarget.checked ? { min: 1 } : undefined)}
      )
      span '{t("props.repeatRespondentsAddItems")}'
    }
    label.kv-props-check class={checkClass} {
      input type=checkbox checked={Boolean(el.randomize)} onchange={(e) => set("randomize", e.currentTarget.checked || undefined)}
      span '{t("props.shuffleItsQuestions")}'
    }
    label class={labelClass} {
      span '{t("props.aBGroup")}'
      input class={fieldClass} value={el.randomGroup ?? ""} placeholder={t('props.panelsWithThisName')} oninput={(e) => set("randomGroup", e.currentTarget.value.trim() || undefined)}
    }
    if el.repeat {
      label class={labelClass} {
        span '{t("props.minItems")}'
        input class={fieldClass} type=number min=0 value={el.repeat.min ?? ""} oninput={(e) => setRepeat("min", num(e.currentTarget.value))}
      }
      label class={labelClass} {
        span '{t("props.maxItems")}'
        input class={fieldClass} type=number min=1 value={el.repeat.max ?? ""} oninput={(e) => setRepeat("max", num(e.currentTarget.value))}
      }
      label class={labelClass} {
        span '{t("props.count")}'
        input class={fieldClass} value={el.repeat.count ?? ""} placeholder={"{n}: follows an answer"} oninput={(e) => setRepeat("count", e.currentTarget.value)}
      }
      label class={labelClass} {
        span '{t("props.repeatFrom")}'
        input class={fieldClass} value={el.repeat.from ?? ""} placeholder={"question id: one item per picked choice"} oninput={(e) => setRepeat("from", e.currentTarget.value)}
      }
      label class={labelClass} {
        span '{t("props.layout")}'
        select class={fieldClass} value={el.repeat.layout ?? "list"} onchange={(e) => setRepeat("layout", e.currentTarget.value === "table" ? "table" : undefined)} {
          option value="list" '{t("props.list")}'
          option value="table" '{t("props.tableOneRowPer")}'
        }
      }
      label class={labelClass} {
        span '{t("props.itemTitle")}'
        input class={fieldClass} value={tx(el.repeat.itemTitle)} placeholder={"Item {n}"} oninput={(e) => setRepeat("itemTitle", e.currentTarget.value)}
      }
      label class={labelClass} {
        span '{t("props.addButton")}'
        input class={fieldClass} value={tx(el.repeat.addLabel)} placeholder={t('props.add')} oninput={(e) => setRepeat("addLabel", e.currentTarget.value)}
      }
    }
  }
</template>
