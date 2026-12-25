<script lang="ts">
  import { importSurvey, type ImportResult } from "@kvesto/import";
  import { allQuestions, type Survey } from "@kvesto/core";
  import { useLabels } from "../labels.js";

  let { onuse }: { onuse: (survey: Survey) => void } = $props();
  const t = useLabels();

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

  const where = (i: { sheet?: string; row?: number }) => [i.sheet, i.row ? t("import.row", { n: i.row }) : ""].filter(Boolean).join(", ");
  const button = "kv:font-inherit kv:text-[0.85rem] kv:py-[0.3rem] kv:px-[0.6rem] kv:cursor-pointer";
</script>

<template lang="braceml">
  .kv-import class="kv:grid kv:gap-2" {
    p class="kv:m-0 kv:text-ui-muted kv:text-[0.9rem]" '{t("import.intro")}'
    label class="kv:grid kv:gap-1 kv:[justify-self:start]" {
      span '{t("import.spreadsheet")}'
      input.kv-import-file(
        type=file
        accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        disabled={busy}
        onchange={read}
      )
    }
    if busy {
      p.kv-import-status class="kv:m-0" role=status '{t("import.reading")}'
    }
    if error {
      p.kv-import-error class="kv:m-0 kv:text-ui-danger" role=alert '{t("import.failed", { message: error })}'
    }
    if result {
      .kv-import-result class="kv:border kv:border-ui-border kv:rounded-md kv:p-[0.5rem] kv:grid kv:gap-2" {
        p class="kv:m-0" {
          strong '{result.fileName}'
          ' {t.plural("import.readAs", allQuestions(result.survey).length, { kind: result.format === "xlsform" ? t("import.kindXlsform") : t("import.kindList"), questions: allQuestions(result.survey).length, pages: t.plural("import.pages", result.survey.pages.length) })}'
        }
        if result.issues.length {
          details.kv-import-issues open={result.issues.length <= 5} {
            summary '{t.plural("import.issues", result.issues.length)}'
            ul class="kv:m-0 kv:ps-5" {
              each result.issues as issue {
                li '{where(issue) ? `${where(issue)}: ` : ""}{issue.message}'
              }
            }
          }
        } else {
          p class="kv:m-0 kv:text-ui-muted" '{t("import.allTaken")}'
        }
        .kv-import-actions class="kv:flex kv:gap-2" {
          button.kv-import-use type=button class={button} onclick={use} '{t("import.use")}'
          button type=button class={button} onclick={() => (result = null)} '{t("import.cancel")}'
        }
      }
    }
  }
</template>
