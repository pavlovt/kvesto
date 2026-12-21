<script lang="ts">
  import type { HttpStorageOptions, Survey } from "@kvesto/core";
  import { apiError, apiRequest } from "./api.js";
  import { useLabels } from "./labels.js";
  import type { DashboardLabels } from "./locales/en.js";

  type Review = {
    status: string;
    assignee: string | null;
    tags: string[];
    notes: { id: string; at: string; by: string; text: string }[];
    decisions: { step: string; by: string; decision: "approve" | "reject"; comment?: string; at: string }[];
    pendingStep: { name: string; approvers: string[] } | null;
  };
  let { api, survey, responseId, labels }: { api: HttpStorageOptions; survey: Survey; responseId: string; labels?: Partial<DashboardLabels> } = $props();
  const t = useLabels(() => labels);

  const base = $derived(`/surveys/${encodeURIComponent(survey.id)}/responses/${encodeURIComponent(responseId)}`);
  const statuses = $derived(["new", "in-review", "approved", "rejected", ...(survey.settings?.reviewStatuses ?? [])]);
  let review = $state<Review | null>(null);
  let error = $state<string | null>(null);
  let note = $state("");
  let comment = $state("");
  let tags = $state("");
  let assignee = $state("");

  function take(r: Review) {
    review = r;
    tags = r.tags.join(", ");
    assignee = r.assignee ?? "";
    error = null;
  }
  // Only the newest request may write its answer: a late one for another response is ignored.
  let seq = 0;
  async function run(method: string, path: string, body?: unknown): Promise<boolean> {
    const mine = ++seq;
    try {
      const r = (await apiRequest<Review>(api, method, path, body))!;
      if (mine !== seq) return false;
      take(r);
      return true;
    } catch (e) {
      if (mine === seq) error = apiError(e, t);
      return false;
    }
  }
  $effect(() => {
    void responseId;
    review = null;
    note = "";
    comment = "";
    void run("GET", `${base}/review`);
  });
  const change = (patch: object) => run("PATCH", `${base}/review`, patch);
  const saveTags = () => change({ tags: tags.split(",").map((tag) => tag.trim()).filter(Boolean) });
  const saveAssignee = () => change({ assignee: assignee.trim() || null });
  async function addNote() {
    if (!note.trim()) return;
    if (await change({ note: note.trim() })) note = "";
  }
  async function decide(decision: "approve" | "reject") {
    if (await run("POST", `${base}/decisions`, { decision, ...(comment.trim() ? { comment: comment.trim() } : {}) })) comment = "";
  }
  const fieldClass = "kv:font-inherit kv:text-[0.85rem]";
  const buttonClass = `${fieldClass} kv:cursor-pointer`;
</script>

<template lang="braceml">
  .kv-dash-review class="kv:mt-3 kv:border-t kv:border-ui-border kv:pt-3 kv:text-[0.9rem]" {
    if error {
      p.kv-dash-error class="kv:text-ui-danger" '{error}'
    }
    if review {
      .kv-dash-review-fields class="kv:flex kv:flex-wrap kv:gap-3 kv:items-center" {
        label class="kv:flex kv:gap-[0.35rem] kv:items-center" {
          span '{t("review.status")}'
          select.kv-dash-review-status class={fieldClass} value={review.status} onchange={(e) => change({ status: e.currentTarget.value })} {
            each statuses as s (s) {
              option value={s} selected={s === review.status} '{s}'
            }
          }
        }
        label class="kv:flex kv:gap-[0.35rem] kv:items-center" {
          span '{t("review.assignedTo")}'
          input.kv-dash-review-assignee class={fieldClass} value={assignee} oninput={(e) => (assignee = e.currentTarget.value)} onchange={saveAssignee}
        }
        label class="kv:flex kv:gap-[0.35rem] kv:items-center" {
          span '{t("review.tags")}'
          input.kv-dash-review-tags class={fieldClass} placeholder={t('review.commaSeparated')} value={tags} oninput={(e) => (tags = e.currentTarget.value)} onchange={saveTags}
        }
      }
      if review.pendingStep {
        .kv-dash-review-step class="kv:mt-2" {
          p class="kv:m-0" '{t("review.waitingFor", { name: review.pendingStep.name, approvers: review.pendingStep.approvers.join(", ") })}'
          input.kv-dash-review-comment class={fieldClass} aria-label={t('review.commentOnTheDecision')} placeholder={t('review.comment')} value={comment} oninput={(e) => (comment = e.currentTarget.value)}
          button.kv-dash-review-approve type=button class={buttonClass} onclick={() => decide("approve")} '{t("review.approve")}'
          button.kv-dash-review-reject type=button class={buttonClass} onclick={() => decide("reject")} '{t("review.reject")}'
        }
      }
      if review.decisions.length {
        ul.kv-dash-review-decisions class="kv:list-none kv:m-0 kv:mt-2 kv:p-0" {
          each review.decisions as d (d.at + d.step) {
            li '{t(d.decision === "approve" ? "review.approvedBy" : "review.rejectedBy", { step: d.step, by: d.by })}{d.comment ? " " + t("review.withComment", { comment: d.comment }) : ""}'
          }
        }
      }
      ul.kv-dash-review-notes class="kv:list-none kv:m-0 kv:mt-2 kv:p-0" {
        each review.notes as n (n.id) {
          li '{n.by}, {n.at.slice(0, 16).replace("T", " ")}: {n.text}'
        }
      }
      .kv-dash-review-addnote class="kv:flex kv:gap-2 kv:mt-2" {
        input.kv-dash-review-note class={fieldClass} aria-label={t('review.internalNote')} placeholder={t('review.internalNote')} value={note} oninput={(e) => (note = e.currentTarget.value)}
        button.kv-dash-review-addnote-button type=button class={buttonClass} onclick={addNote} '{t("review.addNote")}'
      }
    } else if !error {
      p.kv-dash-muted class="kv:text-ui-muted" '{t("review.loading")}'
    }
  }
</template>
