<script lang="ts">
  import { useLabels } from "../../labels.js";
  import type { DocumentState } from "../../doc/document.js";
  import ConditionBuilder from "../ConditionBuilder.svelte";
  import type { Condition } from "@kvesto/core";
  import type { ApproverCandidate } from "../../doc/people.js";
  import { labelClass, checkClass, fieldClass, buttonClass, h3Class, hintClass, type Loose } from "./shared.js";

  let {
    docState: view,
    members,
    setSetting,
  }: {
    docState: DocumentState;
    members: ApproverCandidate[];
    setSetting: (key: string, value: unknown) => void;
  } = $props();
  const t = useLabels();
  const surveySettings = $derived(((view.survey as Loose).settings ?? {}) as Loose);
  const workflow = $derived(((surveySettings.workflow ?? []) as Step[]));
  type Step = { name: string; approvers: string[]; when?: Condition };
  /** How a member is written into a step: by email when they have one (the people mailed are the email addresses), else by id. */
  const approverOf = (m: ApproverCandidate) => m.email || m.id;
  const isMember = (who: string) => members.some((m) => [m.id, m.email].some((x) => x && x.toLowerCase() === who.toLowerCase()));
  const picked = (step: Step, m: ApproverCandidate) => step.approvers.some((a) => [m.id, m.email].some((x) => x && x.toLowerCase() === a.toLowerCase()));
  let newApprover = $state("");
  const setWorkflow = (next: Step[]) => setSetting("workflow", next.length ? $state.snapshot(next) : undefined);
  function editStep(i: number, patch: Partial<Step>) {
    setWorkflow(
      $state.snapshot(workflow).map((s, j) => {
        if (j !== i) return s;
        const out: Record<string, unknown> = { ...s, ...patch };
        for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
        return out as Step;
      }),
    );
  }
  function toggleApprover(i: number, m: ApproverCandidate, on: boolean) {
    const step = workflow[i]!;
    const rest = step.approvers.filter((a) => ![m.id, m.email].some((x) => x && x.toLowerCase() === a.toLowerCase()));
    const next = on ? [...rest, approverOf(m)] : rest;
    // A step needs someone to decide it.
    if (next.length) editStep(i, { approvers: next });
  }
  /** The approvers who are not members, as typed: emails or user ids separated by commas. */
  function setOtherApprovers(i: number, text: string) {
    const step = workflow[i]!;
    const others = [...new Set(text.split(",").map((s) => s.trim()).filter(Boolean))];
    const next = [...step.approvers.filter(isMember), ...others];
    if (next.length) editStep(i, { approvers: next });
  }
  function addStep() {
    const who = newApprover.trim();
    if (!who || workflow.length >= 10) return;
    setWorkflow([...$state.snapshot(workflow), { name: `Step ${workflow.length + 1}`, approvers: [who] }]);
    newApprover = "";
  }
  function moveStep(i: number, d: number) {
    const next = $state.snapshot(workflow);
    const [s] = next.splice(i, 1);
    next.splice(i + d, 0, s!);
    setWorkflow(next);
  }
</script>

<template lang="braceml">
  h3 class={h3Class} '{t("props.approvalSteps")}'
  p.kv-props-hint class={hintClass} '{t("props.aResponseGoesThrough")}'
  each workflow as step, si (si) {
    .kv-props-step class="kv:border kv:border-ui-border kv:rounded-md kv:p-[0.4rem] kv:grid kv:gap-[0.3rem]" {
      label class={labelClass} {
        span '{t("props.stepName")}'
        input class={fieldClass} value={step.name} oninput={(e) => editStep(si, { name: e.currentTarget.value })}
      }
      if members.length {
        fieldset.kv-props-approvers class="kv:border-0 kv:p-0 kv:m-0 kv:grid kv:gap-[0.15rem]" {
          legend class="kv:text-[0.9rem]" '{t("props.approvers")}'
          each members as m (m.id) {
            label.kv-props-check class={checkClass} {
              input type=checkbox checked={picked(step, m)} disabled={picked(step, m) && step.approvers.length === 1} onchange={(e) => toggleApprover(si, m, e.currentTarget.checked)}
              span '{m.name || m.email || m.id}{m.name && m.email ? ` (${m.email})` : ""}'
            }
          }
        }
      }
      label class={labelClass} {
        span '{members.length ? t("props.others") : t("props.approvers")}'
        input.kv-props-other-approvers(
          class={fieldClass}
          placeholder="ana@example.com, user-id"
          value={step.approvers.filter((a) => !isMember(a)).join(", ")}
          onchange={(e) => setOtherApprovers(si, e.currentTarget.value)}
        )
      }
      ConditionBuilder(
        survey={view.survey}
        owner={{ survey: true }}
        condition={step.when as Condition | undefined}
        prefix={t('props.appliesWhen')}
        addLabel={t('props.applyOnlyWhen')}
        onchange={(c) => editStep(si, { when: c })}
      )
      .kv-props-step-buttons class="kv:flex kv:gap-1" {
        button class={buttonClass} type=button aria-label={t('props.moveStepUp', { n: si + 1 })} disabled={si === 0} onclick={() => moveStep(si, -1)} '↑'
        button class={buttonClass} type=button aria-label={t('props.moveStepDown', { n: si + 1 })} disabled={si === workflow.length - 1} onclick={() => moveStep(si, 1)} '↓'
        button class={buttonClass} type=button aria-label={t('props.removeStep', { n: si + 1 })} onclick={() => setWorkflow($state.snapshot(workflow).filter((_, j) => j !== si))} '{t("props.removeThisStep")}'
      }
    }
  }
  .kv-props-step-add class="kv:flex kv:gap-1" {
    if members.length {
      select.kv-props-step-who class={fieldClass} aria-label={t('props.firstApproverOfThe')} value={newApprover} onchange={(e) => (newApprover = e.currentTarget.value)} {
        option value="" '{t("props.chooseAnApprover")}'
        each members as m (m.id) {
          option value={approverOf(m)} '{m.name || m.email || m.id}'
        }
      }
    } else {
      input.kv-props-step-who class={fieldClass} aria-label={t('props.firstApproverOfThe')} placeholder={t('props.emailOrUserId')} value={newApprover} oninput={(e) => (newApprover = e.currentTarget.value)}
    }
    button class={buttonClass} type=button disabled={!newApprover.trim() || workflow.length >= 10} onclick={addStep} '{t("props.addAStep")}'
  }
</template>
