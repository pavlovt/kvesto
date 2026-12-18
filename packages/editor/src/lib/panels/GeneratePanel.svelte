<script lang="ts">
  import type { SurveyDocument } from "../doc/document.js";
  import { generateInto, type GenerateFn, type GenerateRequest } from "../doc/generate.js";
  import { useLabels } from "../labels.js";

  let {
    doc,
    generate,
    ondone,
  }: {
    doc: SurveyDocument;
    generate: GenerateFn;
    /** Called after the document changed, with a sentence for the status line. */
    ondone: (message: string) => void;
  } = $props();
  const t = useLabels();

  let prompt = $state("");
  let busy = $state<GenerateRequest["kind"] | null>(null);
  let errors = $state<string[]>([]);

  async function run(kind: GenerateRequest["kind"]) {
    if (busy) return;
    busy = kind;
    errors = [];
    try {
      const result = await generateInto(doc, generate, kind, prompt.trim(), t);
      if (!result.ok) {
        errors = result.errors;
        return;
      }
      ondone(kind === "survey" ? t("generate.surveyDone") : t.plural("generate.added", result.ids.length));
    } finally {
      busy = null;
    }
  }

  const button = "kv:font-inherit kv:text-[0.85rem] kv:py-[0.3rem] kv:px-[0.6rem] kv:cursor-pointer";
</script>

<template lang="braceml">
  .kv-generate class="kv:grid kv:gap-2 kv:max-w-[48rem]" {
    p class="kv:m-0 kv:text-ui-muted kv:text-[0.9rem]" '{t("generate.intro")}'
    label class="kv:grid kv:gap-1" {
      span '{t("generate.description")}'
      textarea.kv-generate-prompt(
        class="kv:w-full kv:box-border kv:min-h-[6rem] kv:font-inherit"
        value={prompt}
        oninput={(e) => (prompt = e.currentTarget.value)}
        placeholder={t('generate.placeholder')}
        disabled={busy !== null}
      )
    }
    .kv-generate-actions class="kv:flex kv:flex-wrap kv:gap-2" {
      button.kv-generate-survey(
        type=button
        class={button}
        disabled={busy !== null || !prompt.trim()}
        onclick={() => run('survey')}
      ) '{busy === "survey" ? t("generate.writing") : t("generate.write")}'
      button.kv-generate-questions(
        type=button
        class={button}
        disabled={busy !== null}
        onclick={() => run('questions')}
      ) '{busy === "questions" ? t("generate.thinking") : t("generate.suggest")}'
    }
    if errors.length {
      .kv-generate-errors class="kv:text-ui-danger" role=alert {
        p class="kv:m-0" '{t("generate.nothingChanged")}'
        ul class="kv:m-0 kv:ps-5" {
          each errors as message {
            li '{message}'
          }
        }
      }
    }
  }
</template>
