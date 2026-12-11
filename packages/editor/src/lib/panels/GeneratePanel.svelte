<script lang="ts">
  import type { SurveyDocument } from "../doc/document.js";
  import { generateInto, type GenerateFn, type GenerateRequest } from "../doc/generate.js";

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

  let prompt = $state("");
  let busy = $state<GenerateRequest["kind"] | null>(null);
  let errors = $state<string[]>([]);

  async function run(kind: GenerateRequest["kind"]) {
    if (busy) return;
    busy = kind;
    errors = [];
    try {
      const result = await generateInto(doc, generate, kind, prompt.trim());
      if (!result.ok) {
        errors = result.errors;
        return;
      }
      ondone(
        kind === "survey"
          ? "Generated a new survey. Undo brings the previous one back."
          : `Added ${result.ids.length} suggested question${result.ids.length === 1 ? "" : "s"}. Undo takes ${result.ids.length === 1 ? "it" : "them"} out.`,
      );
    } finally {
      busy = null;
    }
  }

  const button = "kv:font-inherit kv:text-[0.85rem] kv:py-[0.3rem] kv:px-[0.6rem] kv:cursor-pointer";
</script>

<template lang="braceml">
  .kv-generate class="kv:grid kv:gap-2 kv:max-w-[48rem]" {
    p class="kv:m-0 kv:text-ui-muted kv:text-[0.9rem]" 'Describe the survey you want, or what to ask next. What comes back is checked before it is added, and Undo removes it.'
    label class="kv:grid kv:gap-1" {
      span 'Description'
      textarea.kv-generate-prompt(
        class="kv:w-full kv:box-border kv:min-h-[6rem] kv:font-inherit"
        value={prompt}
        oninput={(e) => (prompt = e.currentTarget.value)}
        placeholder="A short survey after a support call: how satisfied, was the problem solved, and what could be better"
        disabled={busy !== null}
      )
    }
    .kv-generate-actions class="kv:flex kv:flex-wrap kv:gap-2" {
      button.kv-generate-survey(
        type=button
        class={button}
        disabled={busy !== null || !prompt.trim()}
        onclick={() => run('survey')}
      ) '{busy === "survey" ? "Writing the survey…" : "Write the survey"}'
      button.kv-generate-questions(
        type=button
        class={button}
        disabled={busy !== null}
        onclick={() => run('questions')}
      ) '{busy === "questions" ? "Thinking of questions…" : "Suggest questions"}'
    }
    if errors.length {
      .kv-generate-errors class="kv:text-ui-danger" role=alert {
        p class="kv:m-0" 'Nothing was changed:'
        ul class="kv:m-0 kv:ps-5" {
          each errors as message {
            li '{message}'
          }
        }
      }
    }
  }
</template>
