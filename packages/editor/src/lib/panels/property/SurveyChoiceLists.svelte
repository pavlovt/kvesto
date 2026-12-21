<script lang="ts">
  import { useLabels } from "../../labels.js";
  import type { DocumentState, SurveyDocument } from "../../doc/document.js";
  import type { Choice } from "@kvesto/core";
  import ChoiceList from "../ChoiceList.svelte";
  import { fieldClass, buttonClass, h3Class, hintClass, errorClass, type Loose } from "./shared.js";

  let {
    doc,
    docState: view,
    dl,
  }: {
    doc: SurveyDocument;
    docState: DocumentState;
    dl: string;
  } = $props();
  const t = useLabels();
  const surveySettings = $derived(((view.survey as Loose).settings ?? {}) as Loose);
  const choiceLists = $derived((((view.survey as Loose).choiceLists ?? {}) as Record<string, Choice[]>));
  let listName = $state("");
  let listError = $state("");
  const setLists = (next: Record<string, Choice[]>) =>
    doc.updateSurvey({ choiceLists: Object.keys(next).length ? next : undefined } as Loose, { mergeKey: "survey.choiceLists" });
  function addList() {
    const name = listName.trim();
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(name)) listError = t("props.listInvalid");
    else if (Object.hasOwn(choiceLists, name)) listError = t("props.listExists", { name });
    else {
      listError = "";
      listName = "";
      setLists({ ...$state.snapshot(choiceLists), [name]: [{ value: "option1", label: "Option 1" }] });
    }
  }
  function removeList(name: string) {
    // Questions that use a list would lose their choices, so a list in use stays.
    if (JSON.stringify(view.survey.pages).includes(`"list":${JSON.stringify(name)}`)) {
      listError = t("props.listUsed", { name });
      return;
    }
    listError = "";
    const { [name]: _gone, ...rest } = $state.snapshot(choiceLists);
    setLists(rest);
  }
</script>

<template lang="braceml">
  h3 class={h3Class} '{t("props.sharedChoiceLists")}'
  p.kv-props-hint class={hintClass} '{t("props.listsOfChoicesSeveral")}'
  each Object.entries(choiceLists) as [name, list] (name) {
    .kv-props-list class="kv:border kv:border-ui-border kv:rounded-md kv:p-[0.4rem] kv:grid kv:gap-[0.3rem]" data-list={name} {
      strong '{name}'
      ChoiceList(
        defaultLocale={dl}
        items={list}
        scores={Boolean(surveySettings.quiz)}
        onchange={(items) => setLists({ ...$state.snapshot(choiceLists), [name]: items })}
      )
      button class={buttonClass} type=button aria-label={t('props.removeList', { name })} onclick={() => removeList(name)} '{t("props.removeThisList")}'
    }
  }
  .kv-props-list-add class="kv:flex kv:gap-1" {
    input class={fieldClass} aria-label={t('props.nameOfTheNew')} placeholder="countries" value={listName} oninput={(e) => (listName = e.currentTarget.value)}
    button class={buttonClass} type=button onclick={addList} '{t("props.addAList")}'
  }
  if listError {
    p.kv-props-error class={errorClass} '{listError}'
  }
</template>
