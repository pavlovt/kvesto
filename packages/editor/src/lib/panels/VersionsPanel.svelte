<script lang="ts">
  import { diffSurveys, type Survey, type SurveyDiff, type SurveyVersionInfo, type VersionStorage } from "@kvesto/core";

  let {
    versions,
    surveyId,
    survey,
    onrestore,
  }: {
    versions: VersionStorage;
    surveyId: string;
    /** The survey as edited now, or null while it is invalid. */
    survey: Survey | null;
    /** Called with the version's survey after the server went back to it. */
    onrestore: (survey: Survey, version: number) => void;
  } = $props();

  let list = $state<SurveyVersionInfo[]>([]);
  let error = $state("");
  let note = $state("");
  let busy = $state(false);
  let confirming = $state<number | null>(null);
  let comparing = $state<{ version: number; diff: SurveyDiff } | null>(null);

  async function load() {
    try {
      list = await versions.listVersions(surveyId);
      error = "";
    } catch (e) {
      error = e instanceof Error ? e.message : "The versions could not be loaded";
    }
  }
  $effect(() => {
    void load();
  });

  async function run(action: () => Promise<void>, failure: string) {
    busy = true;
    try {
      await action();
      error = "";
    } catch (e) {
      error = e instanceof Error ? e.message : failure;
    } finally {
      busy = false;
    }
  }

  const publish = () =>
    run(async () => {
      await versions.publishSurvey(surveyId, note.trim() || undefined);
      note = "";
      await load();
    }, "Could not publish");

  const compare = (version: number) =>
    run(async () => {
      if (!survey) return;
      comparing = { version, diff: diffSurveys(await versions.loadVersion(surveyId, version), survey) };
    }, "Could not load the version");

  const restore = (version: number) =>
    run(async () => {
      await versions.rollbackVersion(surveyId, version);
      const old = await versions.loadVersion(surveyId, version);
      confirming = null;
      comparing = null;
      await load();
      onrestore(old, version);
    }, "Could not go back");

  /** What differs, as plain lines: the diff goes from the version to the survey as edited now. */
  function lines(diff: SurveyDiff): string[] {
    const out: string[] = [];
    if (diff.survey.length) out.push(`Survey: ${diff.survey.join(", ")} changed`);
    for (const id of diff.pagesAdded) out.push(`Page "${id}" added`);
    for (const id of diff.pagesRemoved) out.push(`Page "${id}" removed`);
    for (const p of diff.pagesChanged) out.push(`Page "${p.id}": ${p.fields.join(", ")} changed`);
    for (const e of diff.elements) {
      if (e.kind === "changed") out.push(`"${e.id}": ${e.fields!.join(", ")} changed`);
      else if (e.kind === "moved") out.push(`"${e.id}" moved from page "${e.from}" to "${e.page}"`);
      else out.push(`"${e.id}" ${e.kind}`);
    }
    return out;
  }

  const buttonClass = "kv:font-inherit kv:text-[0.85rem] kv:cursor-pointer";
</script>

<template lang="braceml">
  .kv-versions class="kv:grid kv:gap-2" {
    p class="kv:m-0 kv:text-ui-muted kv:text-[0.9rem]" 'Publishing freezes the saved draft as the next version, which is what respondents see. Save your edits first: unsaved ones are not published. Each response records the version it answered.'
    .kv-versions-publish class="kv:flex kv:flex-wrap kv:gap-2 kv:items-center" {
      input.kv-versions-note type=text aria-label="Note for the new version" placeholder="Note (optional)" maxlength=300 value={note} oninput={(e) => (note = e.currentTarget.value)}
      button.kv-versions-publish-button type=button class={buttonClass} onclick={publish} disabled={busy} 'Publish the draft'
    }
    if error {
      p.kv-versions-error role=alert class="kv:m-0 kv:text-ui-danger" '{error}'
    }
    if list.length === 0 {
      p.kv-versions-empty class="kv:m-0 kv:text-ui-muted" 'Nothing is published yet: respondents see the draft.'
    } else {
      ul class="kv:m-0 kv:p-0 kv:list-none kv:grid kv:gap-[0.4rem]" {
        each list as info (info.version) {
          li.kv-versions-item class="kv:border kv:border-ui-border kv:rounded-md kv:p-[0.5rem] kv:grid kv:gap-[0.3rem]" data-version={info.version} {
            .kv-versions-row class="kv:flex kv:flex-wrap kv:gap-2 kv:items-center" {
              strong 'Version {info.version}'
              span class="kv:text-ui-muted kv:text-[0.8rem] kv:me-auto" '{new Date(info.createdAt).toLocaleString()}{info.note ? " · " + info.note : ""}'
              button.kv-versions-compare type=button class={buttonClass} onclick={() => compare(info.version)} disabled={busy || !survey} 'Compare with the draft'
              if confirming === info.version {
                button.kv-versions-confirm type=button class={buttonClass} onclick={() => restore(info.version)} disabled={busy} 'Yes, go back to version {info.version}'
                button type=button class={buttonClass} onclick={() => (confirming = null)} 'Cancel'
              } else {
                button.kv-versions-restore type=button class={buttonClass} onclick={() => (confirming = info.version)} disabled={busy} 'Go back to this version'
              }
            }
            if comparing?.version === info.version {
              .kv-versions-diff {
                if comparing.diff.same {
                  p class="kv:m-0" 'The draft is the same as this version.'
                } else {
                  p class="kv:m-0 kv:text-ui-muted kv:text-[0.85rem]" 'Changes from version {info.version} to the survey as edited now:'
                  ul class="kv:m-0 kv:ps-5" {
                    each lines(comparing.diff) as line, i (i) {
                      li '{line}'
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
</template>
