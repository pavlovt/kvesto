<script lang="ts">
  import { useLabels } from "../../labels.js";
  import type { DocumentState, SurveyDocument } from "../../doc/document.js";
  import ConditionBuilder from "../ConditionBuilder.svelte";
  import type { Condition } from "@kvesto/core";
  import { labelClass, checkClass, fieldClass, buttonClass, h3Class, hintClass, num, type Loose } from "./shared.js";

  let {
    doc,
    docState: view,
    tx,
    textValue,
  }: {
    doc: SurveyDocument;
    docState: DocumentState;
    tx: (v: unknown) => string;
    textValue: (old: unknown, value: unknown) => unknown;
  } = $props();
  const t = useLabels();
  const startScreen = $derived(((view.survey as Loose).startScreen ?? null) as Loose | null);
  const endScreens = $derived((((view.survey as Loose).endScreens ?? []) as Loose[]));
  function setStart(patch: Loose | undefined) {
    const next: Loose | undefined = patch ? { ...(startScreen ?? {}), ...patch } : undefined;
    if (next) for (const k of Object.keys(next)) if (next[k] === undefined || next[k] === "") delete next[k];
    doc.updateSurvey({ startScreen: next } as Loose, { mergeKey: "survey.startScreen" });
  }
  function setEnds(next: Loose[]) {
    doc.updateSurvey({ endScreens: next.length ? next : undefined } as Loose, { mergeKey: "survey.endScreens" });
  }
  function editEnd(i: number, patch: Loose) {
    setEnds(
      endScreens.map((e, j) => {
        if (j !== i) return e;
        const out: Loose = { ...e, ...patch };
        for (const k of Object.keys(out)) if (out[k] === undefined || out[k] === "") delete out[k];
        return out;
      }),
    );
  }
  function addEnd() {
    let n = endScreens.length + 1;
    while (endScreens.some((e) => e.id === `end${n}`)) n++;
    setEnds([...endScreens, { id: `end${n}`, title: "Thank you" }]);
  }
</script>

<template lang="braceml">
  h3 class={h3Class} '{t("props.startScreen")}'
  label.kv-props-check class={checkClass} {
    input type=checkbox checked={Boolean(startScreen)} onchange={(e) => setStart(e.currentTarget.checked ? {} : undefined)}
    span '{t("props.showAScreenBefore")}'
  }
  if startScreen {
    label class={labelClass} {
      span '{t("props.title")}'
      input class={fieldClass} value={tx(startScreen.title)} placeholder={tx((view.survey as Loose).title)} oninput={(e) => setStart({ title: textValue(startScreen.title, e.currentTarget.value) })}
    }
    label class={labelClass} {
      span '{t("props.text")}'
      textarea class={fieldClass} rows=2 value={tx(startScreen.description)} oninput={(e) => setStart({ description: textValue(startScreen.description, e.currentTarget.value) })}
    }
    label class={labelClass} {
      span '{t("props.button")}'
      input class={fieldClass} value={tx(startScreen.buttonLabel)} placeholder={t('props.start')} oninput={(e) => setStart({ buttonLabel: textValue(startScreen.buttonLabel, e.currentTarget.value) })}
    }
    label class={labelClass} {
      span '{t("props.imageUrl")}'
      input class={fieldClass} value={startScreen.imageUrl ?? ""} oninput={(e) => setStart({ imageUrl: e.currentTarget.value })}
    }
    label.kv-props-check class={checkClass} {
      input type=checkbox checked={startScreen.showEstimate !== false} onchange={(e) => setStart({ showEstimate: e.currentTarget.checked ? undefined : false })}
      span '{t("props.showTheTimeIt")}'
    }
  }
  h3 class={h3Class} '{t("props.endScreens")}'
  p.kv-props-hint class={hintClass} '{t("props.afterSubmittingTheFirst")}'
  each endScreens as end, ei (ei) {
    .kv-props-end class="kv:border kv:border-ui-border kv:rounded-md kv:p-[0.4rem] kv:grid kv:gap-[0.3rem]" {
      label class={labelClass} {
        span '{t("props.id")}'
        input class={fieldClass} value={end.id} onchange={(e) => editEnd(ei, { id: e.currentTarget.value })}
      }
      label class={labelClass} {
        span '{t("props.title")}'
        input class={fieldClass} value={tx(end.title)} oninput={(e) => editEnd(ei, { title: textValue(end.title, e.currentTarget.value) })}
      }
      label class={labelClass} {
        span '{t("props.text")}'
        textarea class={fieldClass} rows=2 value={tx(end.text)} oninput={(e) => editEnd(ei, { text: textValue(end.text, e.currentTarget.value) })}
      }
      label class={labelClass} {
        span '{t("props.redirectTo")}'
        input class={fieldClass} value={end.redirect?.url ?? ""} placeholder={"https://example.com/thanks?name={name}"} oninput={(e) => editEnd(ei, { redirect: e.currentTarget.value ? { ...end.redirect, url: e.currentTarget.value } : undefined })}
      }
      if end.redirect {
        label class={labelClass} {
          span '{t("props.afterS")}'
          input class={fieldClass} type=number min=0 max=60 value={end.redirect.delay ?? ""} oninput={(e) => editEnd(ei, { redirect: { ...end.redirect, delay: num(e.currentTarget.value) } })}
        }
      }
      ConditionBuilder(
        survey={view.survey}
        owner={{ survey: true }}
        condition={end.when as Condition | undefined}
        prefix={t('props.shownWhen')}
        addLabel={t('props.showOnlyWhen')}
        onchange={(c) => editEnd(ei, { when: c })}
      )
      button class={buttonClass} type=button aria-label={t('props.removeEndScreen', { id: end.id })} onclick={() => setEnds(endScreens.filter((_, j) => j !== ei))} '{t("props.removeThisEndScreen")}'
    }
  }
  button class={buttonClass} type=button onclick={addEnd} '{t("props.addAnEndScreen")}'
</template>
