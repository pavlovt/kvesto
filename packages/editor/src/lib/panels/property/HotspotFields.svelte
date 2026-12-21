<script lang="ts">
  import { useLabels } from "../../labels.js";
  import { labelClass, checkClass, fieldClass, buttonClass, h4Class, num, type Loose } from "./shared.js";

  let {
    el,
    set,
    tx,
    textValue,
  }: {
    el: Loose;
    set: (key: string, value: unknown) => void;
    tx: (v: unknown) => string;
    textValue: (old: unknown, value: unknown) => unknown;
  } = $props();
  const t = useLabels();
  const editRegion = (i: number, patch: Loose) => {
    if (!el) return;
    set("regions", (el.regions as Loose[]).map((r, j) => (j === i ? { ...r, ...patch } : r)));
  };
  function addRegion() {
    if (!el) return;
    const regions = el.regions as Loose[];
    set("regions", [...regions, { shape: "rect", value: `area${regions.length + 1}`, label: `Area ${regions.length + 1}`, x: 10, y: 10, width: 20, height: 20 }]);
  }
  /** Changing a region's shape swaps the fields that go with it. */
  function setShape(i: number, shape: string) {
    if (!el) return;
    const r = (el.regions as Loose[])[i]!;
    const base = { value: r.value, label: r.label, x: r.x, y: r.y };
    set("regions", (el.regions as Loose[]).map((x, j) => (j === i ? (shape === "circle" ? { shape, ...base, radius: 10 } : { shape, ...base, width: 20, height: 20 }) : x)));
  }
</script>

<template lang="braceml">
  if el.type === "hotspot" {
    label class={labelClass} {
      span '{t("props.imageAddress")}'
      input.kv-props-image class={fieldClass} value={el.image ?? ""} oninput={(e) => set("image", e.currentTarget.value)}
    }
    label class={labelClass} {
      span '{t("props.describeTheImage")}'
      input class={fieldClass} value={tx(el.alt)} oninput={(e) => set("alt", e.currentTarget.value)}
    }
    label.kv-props-check class={checkClass} {
      input type=checkbox checked={Boolean(el.multiple)} onchange={(e) => set("multiple", e.currentTarget.checked || undefined)}
      span '{t("props.severalAreas")}'
    }
    h4 class={h4Class} '{t("props.areasInPercentOf")}'
    each el.regions as region, ri (ri) {
      .kv-props-region class="kv:border kv:border-ui-border kv:rounded-md kv:p-[0.4rem] kv:grid kv:gap-[0.3rem]" {
        label class={labelClass} {
          span '{t("props.label")}'
          input class={fieldClass} value={tx(region.label)} oninput={(e) => editRegion(ri, { label: textValue(region.label, e.currentTarget.value) })}
        }
        label class={labelClass} {
          span '{t("props.value")}'
          input class={fieldClass} value={region.value} oninput={(e) => editRegion(ri, { value: e.currentTarget.value })}
        }
        label class={labelClass} {
          span '{t("props.shape")}'
          select.kv-props-shape class={fieldClass} value={region.shape} onchange={(e) => setShape(ri, e.currentTarget.value)} {
            option value=rect '{t("props.rectangle")}'
            option value=circle '{t("props.circle")}'
          }
        }
        label class={labelClass} {
          span '{t("props.leftOrCentre")}'
          input class={fieldClass} type=number min=0 max=100 value={region.x} oninput={(e) => editRegion(ri, { x: num(e.currentTarget.value) })}
        }
        label class={labelClass} {
          span '{t("props.topOrCentre")}'
          input class={fieldClass} type=number min=0 max=100 value={region.y} oninput={(e) => editRegion(ri, { y: num(e.currentTarget.value) })}
        }
        if region.shape === "circle" {
          label class={labelClass} {
            span '{t("props.radius")}'
            input class={fieldClass} type=number min=1 max=100 value={region.radius} oninput={(e) => editRegion(ri, { radius: num(e.currentTarget.value) })}
          }
        } else {
          label class={labelClass} {
            span '{t("props.width")}'
            input class={fieldClass} type=number min=1 max=100 value={region.width} oninput={(e) => editRegion(ri, { width: num(e.currentTarget.value) })}
          }
          label class={labelClass} {
            span '{t("props.height")}'
            input class={fieldClass} type=number min=1 max=100 value={region.height} oninput={(e) => editRegion(ri, { height: num(e.currentTarget.value) })}
          }
        }
        button class={buttonClass} type=button disabled={el.regions.length <= 1} onclick={() => set("regions", (el!.regions as Loose[]).filter((_, j) => j !== ri))} '{t("props.removeArea")}'
      }
    }
    button.kv-props-add-region class={buttonClass} type=button onclick={addRegion} '{t("props.addArea")}'
  }
</template>
