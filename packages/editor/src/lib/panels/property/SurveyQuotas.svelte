<script lang="ts">
  import { useLabels } from "../../labels.js";
  import type { DocumentState, SurveyDocument } from "../../doc/document.js";
  import ConditionBuilder from "../ConditionBuilder.svelte";
  import type { Condition } from "@kvesto/core";
  import { comparisonFor, conditionSources } from "../../doc/conditions.js";
  import { labelClass, fieldClass, buttonClass, h3Class, hintClass, num, type Loose } from "./shared.js";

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
  const quotas = $derived((((view.survey as Loose).quotas ?? []) as Loose[]));
  // Documents can't clone state proxies, so edits start from a plain copy.
  const surveyPages = $derived((((view.survey as Loose).pages ?? []) as Loose[]));
  function setQuotas(next: Loose[]) {
    doc.updateSurvey({ quotas: next.length ? next : undefined } as Loose, { mergeKey: "survey.quotas" });
  }
  function editQuota(i: number, patch: Loose) {
    setQuotas(
      $state.snapshot(quotas).map((q: Loose, j: number) => {
        if (j !== i) return q;
        const out: Loose = { ...q, ...patch };
        for (const k of Object.keys(out)) if (out[k] === undefined || out[k] === "") delete out[k];
        // A page only belongs to skipToPage, and that action needs one.
        if (out.action === "end") delete out.page;
        else if (out.action === "skipToPage" && !out.page) out.page = surveyPages.at(-1)?.id;
        return out;
      }),
    );
  }
  function addQuota() {
    // `when` is required, so a new quota starts on the last question's default comparison.
    const source = conditionSources(view.survey, { survey: true }, {}, t).at(-1);
    if (!source) return;
    let n = quotas.length + 1;
    while (quotas.some((q) => q.id === `quota${n}`)) n++;
    setQuotas([...$state.snapshot(quotas), { id: `quota${n}`, name: `Quota ${n}`, when: comparisonFor(source), limit: 100, action: "end" }]);
  }
  const quotaSources = $derived(conditionSources(view.survey, { survey: true }).length);
</script>

<template lang="braceml">
  h3 class={h3Class} '{t("props.quotas")}'
  p.kv-props-hint class={hintClass} '{t("props.stopAGroupOf")}'
  each quotas as quota, qi (qi) {
    .kv-props-quota class="kv:border kv:border-ui-border kv:rounded-md kv:p-[0.4rem] kv:grid kv:gap-[0.3rem]" {
      label class={labelClass} {
        span '{t("props.id")}'
        input class={fieldClass} value={quota.id} onchange={(e) => editQuota(qi, { id: e.currentTarget.value })}
      }
      label class={labelClass} {
        span '{t("props.name")}'
        input class={fieldClass} value={quota.name} oninput={(e) => editQuota(qi, { name: e.currentTarget.value })}
      }
      label class={labelClass} {
        span '{t("props.limit")}'
        input class={fieldClass} type=number min=1 value={quota.limit} oninput={(e) => editQuota(qi, { limit: num(e.currentTarget.value) ?? 1 })}
      }
      label class={labelClass} {
        span '{t("props.whenFull")}'
        select class={fieldClass} value={quota.action} onchange={(e) => editQuota(qi, { action: e.currentTarget.value })} {
          option value=end '{t("props.endTheSurvey")}'
          option value=skipToPage '{t("props.skipToAPage")}'
        }
      }
      if quota.action === "skipToPage" {
        label class={labelClass} {
          span '{t("props.page")}'
          select class={fieldClass} value={quota.page ?? ""} onchange={(e) => editQuota(qi, { page: e.currentTarget.value })} {
            each surveyPages as page (page.id) {
              option value={page.id} '{page.title ? tx(page.title) : page.id}'
            }
          }
        }
      } else {
        label class={labelClass} {
          span '{t("props.message")}'
          input class={fieldClass} value={tx(quota.message)} placeholder={t('props.theSurveySClosed')} oninput={(e) => editQuota(qi, { message: e.currentTarget.value ? textValue(quota.message, e.currentTarget.value) : undefined })}
        }
      }
      ConditionBuilder(
        survey={view.survey}
        owner={{ survey: true }}
        condition={quota.when as Condition | undefined}
        prefix={t('props.countsResponsesWhere')}
        addLabel={t('props.countOnlyWhen')}
        onchange={(c) => c && editQuota(qi, { when: c })}
      )
      button class={buttonClass} type=button aria-label={t('props.removeQuota', { id: quota.id })} onclick={() => setQuotas($state.snapshot(quotas).filter((_: Loose, j: number) => j !== qi))} '{t("props.removeThisQuota")}'
    }
  }
  button class={buttonClass} type=button disabled={quotaSources === 0} onclick={addQuota} '{t("props.addAQuota")}'
</template>
