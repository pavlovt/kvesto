<script lang="ts">
  import { importSurvey, type ImportResult } from "@kvesto/import";
  import { allQuestions, type Survey } from "@kvesto/core";

  let { onuse }: { onuse: (survey: Survey) => void } = $props();

  let result = $state<(ImportResult & { fileName: string }) | null>(null);
  let error = $state("");
  let busy = $state(false);

  async function read(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    busy = true;
    error = "";
    result = null;
    try {
      result = { ...(await importSurvey(new Uint8Array(await file.arrayBuffer()), { fileName: file.name })), fileName: file.name };
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }

  function use() {
    if (!result) return;
    onuse($state.snapshot(result.survey) as Survey);
    result = null;
  }

  const where = (i: { sheet?: string; row?: number }) => [i.sheet, i.row ? `row ${i.row}` : ""].filter(Boolean).join(", ");
  const button = "kv:font-inherit kv:text-[0.85rem] kv:py-[0.3rem] kv:px-[0.6rem] kv:cursor-pointer";
</script>

<template lang="braceml">
  .kv-import class="kv:grid kv:gap-2" {
    p class="kv:m-0 kv:text-ui-muted kv:text-[0.9rem]" 'An XLSForm (.xlsx, from ODK, KoBoToolbox and the like), or a spreadsheet with one question per row (.xlsx or .csv): a "question" column, and "type", "choices", "required" if you have them. Like a template, it replaces the survey you are editing.'
    label class="kv:grid kv:gap-1 kv:[justify-self:start]" {
      span 'Spreadsheet'
      input.kv-import-file(
        type=file
        accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        disabled={busy}
        onchange={read}
      )
    }
    if busy {
      p.kv-import-status class="kv:m-0" role=status 'Reading…'
    }
    if error {
      p.kv-import-error class="kv:m-0 kv:text-ui-danger" role=alert 'Could not import: {error}'
    }
    if result {
      .kv-import-result class="kv:border kv:border-ui-border kv:rounded-md kv:p-[0.5rem] kv:grid kv:gap-2" {
        p class="kv:m-0" {
          strong '{result.fileName}'
          ' read as {result.format === "xlsform" ? "an XLSForm" : "a list of questions"}: {allQuestions(result.survey).length} questions on {result.survey.pages.length} {result.survey.pages.length === 1 ? "page" : "pages"}.'
        }
        if result.issues.length {
          details.kv-import-issues open={result.issues.length <= 5} {
            summary '{result.issues.length === 1 ? "1 thing could not be taken over as it was" : `${result.issues.length} things could not be taken over as they were`}'
            ul class="kv:m-0 kv:ps-5" {
              each result.issues as issue {
                li '{where(issue) ? `${where(issue)}: ` : ""}{issue.message}'
              }
            }
          }
        } else {
          p class="kv:m-0 kv:text-ui-muted" 'Everything was taken over.'
        }
        .kv-import-actions class="kv:flex kv:gap-2" {
          button.kv-import-use type=button class={button} onclick={use} 'Use this survey'
          button type=button class={button} onclick={() => (result = null)} 'Cancel'
        }
      }
    }
  }
</template>
