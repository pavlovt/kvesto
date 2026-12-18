<script lang="ts">
  import type { CommentStorage, SurveyComment } from "@kvesto/core";

  let {
    comments,
    surveyId,
    list,
    selected,
    exists,
    onreload,
    onselect,
  }: {
    comments: CommentStorage;
    surveyId: string;
    /** The survey's comments, as last loaded. */
    list: SurveyComment[];
    /** The selected element, which a new comment is about (the survey when null). */
    selected: string | null;
    /** Whether an element is still in the survey. */
    exists: (id: string) => boolean;
    /** Load the comments again (after a change). */
    onreload: () => Promise<void>;
    /** Select a commented element in the designer. */
    onselect: (id: string) => void;
  } = $props();

  let text = $state("");
  let replyTo = $state<string | null>(null);
  let reply = $state("");
  let showResolved = $state(false);
  let error = $state("");
  let busy = $state(false);

  async function run(action: () => Promise<unknown>, failure: string) {
    busy = true;
    try {
      await action();
      await onreload();
      error = "";
    } catch (e) {
      error = e instanceof Error ? e.message : failure;
    } finally {
      busy = false;
    }
  }

  const add = () =>
    run(async () => {
      if (!text.trim()) return;
      await comments.addComment(surveyId, { elementId: selected, text: text.trim() });
      text = "";
    }, "Could not add the comment");

  const answer = (parent: SurveyComment) =>
    run(async () => {
      if (!reply.trim()) return;
      await comments.addComment(surveyId, { elementId: parent.elementId, parentId: parent.id, text: reply.trim() });
      reply = "";
      replyTo = null;
    }, "Could not add the reply");

  const resolve = (c: SurveyComment) => run(() => comments.updateComment(surveyId, c.id, { resolved: !c.resolvedAt }), "Could not change the comment");
  const remove = (c: SurveyComment) => run(() => comments.removeComment(surveyId, c.id), "Could not delete the comment");

  /** Threads (a comment and its replies) by element, the survey's own first, in the order they were started. */
  const groups = $derived.by(() => {
    const threads = list.filter((c) => !c.parentId && (showResolved || !c.resolvedAt));
    const byElement = new Map<string | null, SurveyComment[]>();
    for (const c of [...threads].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
      byElement.set(c.elementId, [...(byElement.get(c.elementId) ?? []), c]);
    }
    return [...byElement].sort(([a], [b]) => (a === null ? -1 : b === null ? 1 : 0));
  });
  const repliesTo = (id: string) => list.filter((c) => c.parentId === id).sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  const buttonClass = "kv:font-inherit kv:text-[0.8rem] kv:cursor-pointer";
  /** The element name heading a thread: it takes the heading's size and weight, so not `buttonClass` (one utility per property). */
  const elementButtonClass = "kv:font-inherit kv:text-[length:inherit] kv:cursor-pointer";
  const metaClass = "kv:text-ui-muted kv:text-[0.8rem]";
</script>

<template lang="braceml">
  snippet comment(c: SurveyComment) {
    .kv-comment class="kv:grid kv:gap-[0.2rem]" data-comment={c.id} {
      span class={metaClass} '{c.authorName ?? "Someone"} · {new Date(c.createdAt).toLocaleString()}{c.resolvedAt ? " · resolved" : ""}'
      p.kv-comment-text class="kv:m-0 kv:whitespace-pre-wrap" '{c.text}'
      .kv-comment-actions class="kv:flex kv:flex-wrap kv:gap-2" {
        if !c.parentId {
          button.kv-comment-reply type=button class={buttonClass} disabled={busy} onclick={() => ((replyTo = c.id), (reply = ""))} 'Reply'
          button.kv-comment-resolve type=button class={buttonClass} disabled={busy} onclick={() => resolve(c)} '{c.resolvedAt ? "Reopen" : "Resolve"}'
        }
        button.kv-comment-delete type=button class={buttonClass} disabled={busy} onclick={() => remove(c)} 'Delete'
      }
    }
  }

  .kv-comments class="kv:grid kv:gap-2" {
    .kv-comments-new class="kv:grid kv:gap-[0.3rem]" {
      label class="kv:grid kv:gap-[0.2rem]" {
        span class={metaClass} 'Comment on {selected ? `"${selected}"` : "the survey"}'
        textarea.kv-comments-text rows=2 maxlength=5000 value={text} oninput={(e) => (text = e.currentTarget.value)}
      }
      .kv-comments-bar class="kv:flex kv:flex-wrap kv:gap-2 kv:items-center" {
        button.kv-comments-add type=button class={buttonClass} onclick={add} disabled={busy || !text.trim()} 'Add comment'
        label class="kv:flex kv:gap-[0.3rem] kv:items-center kv:text-[0.85rem] kv:ms-auto" {
          input.kv-comments-resolved type=checkbox checked={showResolved} onchange={(e) => (showResolved = e.currentTarget.checked)}
          span 'Show resolved'
        }
      }
    }
    if error {
      p.kv-comments-error role=alert class="kv:m-0 kv:text-ui-danger" '{error}'
    }
    if groups.length === 0 {
      p.kv-comments-empty class="kv:m-0 kv:text-ui-muted" '{showResolved ? "No comments yet." : "No open comments."}'
    }
    each groups as [elementId, threads] (elementId ?? "") {
      section.kv-comments-group class="kv:grid kv:gap-[0.4rem]" data-element={elementId ?? ""} {
        if elementId === null {
          h3 class="kv:text-[0.95rem] kv:m-0" 'The survey'
        } else if exists(elementId) {
          h3 class="kv:text-[0.95rem] kv:font-semibold kv:m-0" > button.kv-comments-element type=button class={elementButtonClass} onclick={() => onselect(elementId)} '"{elementId}"'
        } else {
          h3 class="kv:text-[0.95rem] kv:m-0 kv:text-ui-muted" '"{elementId}" (deleted)'
        }
        each threads as thread (thread.id) {
          .kv-comments-thread class="kv:border kv:border-ui-border kv:rounded-md kv:p-2 kv:grid kv:gap-[0.4rem]" {
            @render comment(thread)
            each repliesTo(thread.id) as r (r.id) {
              .kv-comments-replyitem class="kv:ps-4 kv:border-s-2 kv:border-ui-border" {
                @render comment(r)
              }
            }
            if replyTo === thread.id {
              .kv-comments-replyform class="kv:grid kv:gap-[0.3rem] kv:ps-4" {
                textarea.kv-comments-replytext rows=2 aria-label="Reply" maxlength=5000 value={reply} oninput={(e) => (reply = e.currentTarget.value)}
                .kv-comments-bar class="kv:flex kv:gap-2" {
                  button.kv-comments-send type=button class={buttonClass} onclick={() => answer(thread)} disabled={busy || !reply.trim()} 'Reply'
                  button type=button class={buttonClass} onclick={() => (replyTo = null)} 'Cancel'
                }
              }
            }
          }
        }
      }
    }
  }
</template>
