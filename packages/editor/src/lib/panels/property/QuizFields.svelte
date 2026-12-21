<script lang="ts">
  import { useLabels } from "../../labels.js";
  import { labelClass, checkClass, fieldClass, h4Class, num, type Loose } from "./shared.js";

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
  /** The correct answer as typed: one value, or several separated by commas for lists. */
  const answerText = (v: unknown) => (Array.isArray(v) ? v.join(", ") : v === undefined || v === null ? "" : String(v));
  const listTypes = ["multiple-choice", "tags", "ranking"];
  function setCorrect(text: string) {
    if (!el) return;
    const many = listTypes.includes(el.type) || (el.type === "image-choice" && el.multiple);
    const parts = text.split(",").map((s) => s.trim()).filter(Boolean);
    const value = text.trim() === "" ? undefined : many ? parts : el.type === "rating" || el.type === "slider" ? Number(text) : el.type === "boolean" ? text.trim() === "true" : text.trim();
    set("correctAnswer", value);
  }
  const setFeedback = (key: "correct" | "wrong", value: string) => {
    if (!el) return;
    const next: Loose = { ...(el.feedback ?? {}), [key]: value === "" ? undefined : textValue(el.feedback?.[key], value) };
    if (next[key] === undefined) delete next[key];
    set("feedback", Object.keys(next).length ? next : undefined);
  };
</script>

<template lang="braceml">
  h4 class={h4Class} '{t("props.quiz")}'
  label class={labelClass} {
    span '{t("props.correctAnswer")}'
    input.kv-props-correct class={fieldClass} placeholder={listTypes.includes(el.type) ? "a, b" : "value"} value={answerText(el.correctAnswer)} onchange={(e) => setCorrect(e.currentTarget.value)}
  }
  label class={labelClass} {
    span '{t("props.points")}'
    input class={fieldClass} type=number min=0 value={el.points ?? ""} placeholder="1" oninput={(e) => set("points", num(e.currentTarget.value))}
  }
  if listTypes.includes(el.type) || el.type === "matrix" || el.type === "image-choice" {
    label.kv-props-check class={checkClass} {
      input type=checkbox checked={Boolean(el.partialCredit)} onchange={(e) => set("partialCredit", e.currentTarget.checked || undefined)}
      span '{t("props.partialCredit")}'
    }
  }
  label class={labelClass} {
    span '{t("props.ifRight")}'
    input class={fieldClass} value={tx(el.feedback?.correct)} oninput={(e) => setFeedback("correct", e.currentTarget.value)}
  }
  label class={labelClass} {
    span '{t("props.ifWrong")}'
    input class={fieldClass} value={tx(el.feedback?.wrong)} oninput={(e) => setFeedback("wrong", e.currentTarget.value)}
  }
</template>
