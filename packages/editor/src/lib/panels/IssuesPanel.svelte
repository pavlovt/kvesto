<script lang="ts">
  import { lintSurvey, type LintIssue, type Survey, type UnknownKey } from "@kvesto/core";
  import { useLabels } from "../labels.js";

  let {
    survey,
    unknown = [],
    onpick,
    actions,
  }: { survey: Survey | null; unknown?: UnknownKey[]; onpick: (issue: LintIssue) => void; actions?: string[] } = $props();
  const t = useLabels();

  // The same rules as `kvesto lint`. Their messages come from the core and stay English.
  const issues = $derived(survey ? lintSurvey(survey, actions ? { actions } : {}) : []);
  const severity = (issue: LintIssue) => (issue.severity === "warning" ? t("issues.warning") : t("issues.hint"));
</script>

<template lang="braceml">
  .kv-issues class="kv:grid kv:gap-2 kv:text-[0.9rem]" {
    // Properties the format doesn't have are dropped without an error, so they are listed even when the survey is invalid.
    if unknown.length > 0 {
      ul class="kv:m-0 kv:p-0 kv:list-none kv:grid kv:gap-[0.4rem]" {
        each unknown as item, i (i) {
          li.kv-issue class="kv:border kv:border-ui-border kv:rounded-md kv:p-[0.4rem] kv:grid kv:gap-[0.2rem]" data-rule="unknown-property" {
            span.kv-issue-kind class="kv:text-[0.8rem] kv:text-ui-muted" '{t("issues.warning")} · unknown-property'
            span '{item.path.join(".")}: {item.message}'
          }
        }
      }
    }
    if !survey {
      p.kv-issues-none class="kv:m-0 kv:text-ui-muted" '{t("issues.fixFirst")}'
    } else if issues.length === 0 {
      if unknown.length === 0 {
        p.kv-issues-none class="kv:m-0 kv:text-ui-muted" '{t("issues.none")}'
      }
    } else {
      ul class="kv:m-0 kv:p-0 kv:list-none kv:grid kv:gap-[0.4rem]" {
        each issues as issue, i (i) {
          li.kv-issue class="kv:border kv:border-ui-border kv:rounded-md kv:p-[0.4rem] kv:grid kv:gap-[0.2rem]" data-rule={issue.rule} {
            span.kv-issue-kind class="kv:text-[0.8rem] kv:text-ui-muted" '{severity(issue)} · {issue.rule}'
            span '{issue.message}'
            if issue.elementId || issue.pageId {
              button type=button class="kv:font-inherit kv:text-[0.8rem] kv:cursor-pointer kv:[justify-self:start]" onclick={() => onpick(issue)} '{t("issues.show", { target: issue.elementId ?? issue.pageId ?? "" })}'
            }
          }
        }
      }
    }
  }
</template>
