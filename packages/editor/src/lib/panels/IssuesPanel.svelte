<script lang="ts">
  import { lintSurvey, type LintIssue, type Survey } from "@kvesto/core";

  let { survey, onpick, actions }: { survey: Survey | null; onpick: (issue: LintIssue) => void; actions?: string[] } = $props();

  // The same rules as `kvesto lint`.
  const issues = $derived(survey ? lintSurvey(survey, actions ? { actions } : {}) : []);
  const label = { warning: "Warning", hint: "Hint" } as const;
</script>

<template lang="braceml">
  .kv-issues class="kv:grid kv:gap-2 kv:text-[0.9rem]" {
    if !survey {
      p.kv-issues-none class="kv:m-0 kv:text-ui-muted" 'Fix the errors in the survey first: the checks run on a valid survey.'
    } else if issues.length === 0 {
      p.kv-issues-none class="kv:m-0 kv:text-ui-muted" 'No issues found.'
    } else {
      ul class="kv:m-0 kv:p-0 kv:list-none kv:grid kv:gap-[0.4rem]" {
        each issues as issue, i (i) {
          li.kv-issue class="kv:border kv:border-ui-border kv:rounded-md kv:p-[0.4rem] kv:grid kv:gap-[0.2rem]" data-rule={issue.rule} {
            span.kv-issue-kind class="kv:text-[0.8rem] kv:text-ui-muted" '{label[issue.severity]} · {issue.rule}'
            span '{issue.message}'
            if issue.elementId || issue.pageId {
              button type=button class="kv:font-inherit kv:text-[0.8rem] kv:cursor-pointer kv:[justify-self:start]" onclick={() => onpick(issue)} 'Show {issue.elementId ?? issue.pageId}'
            }
          }
        }
      }
    }
  }
</template>
