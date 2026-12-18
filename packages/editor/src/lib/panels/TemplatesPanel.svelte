<script lang="ts">
  import { surveyTemplates, type SurveyTemplate } from "@kvesto/core";
  import { useLabels } from "../labels.js";

  let { onuse }: { onuse: (template: SurveyTemplate) => void } = $props();
  const t = useLabels();
</script>

<template lang="braceml">
  .kv-templates class="kv:grid kv:gap-2" {
    p class="kv:m-0 kv:text-ui-muted kv:text-[0.9rem]" '{t("templates.intro")}'
    ul class="kv:m-0 kv:p-0 kv:list-none kv:grid kv:gap-[0.4rem]" {
      each surveyTemplates as template (template.id) {
        li.kv-template class="kv:border kv:border-ui-border kv:rounded-md kv:p-[0.5rem] kv:grid kv:gap-[0.2rem]" data-template={template.id} {
          strong '{template.name}'
          span class="kv:text-ui-muted kv:text-[0.9rem]" '{template.description}'
          button type=button class="kv:font-inherit kv:text-[0.85rem] kv:cursor-pointer kv:[justify-self:start]" onclick={() => onuse(template)} '{t("templates.use", { name: template.name })}'
        }
      }
    }
  }
</template>
