<script lang="ts">
  import { diffSurveys, type Survey, type SurveyDiff, type SurveyVersionInfo, type VersionStorage } from "@kvesto/core";
  import { useLabels } from "../labels.js";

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
  const t = useLabels();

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
      error = e instanceof Error ? e.message : t("versions.loadFailed");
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
    }, t("versions.publishFailed"));

  const compare = (version: number) =>
    run(async () => {
      if (!survey) return;
      comparing = { version, diff: diffSurveys(await versions.loadVersion(surveyId, version), survey) };
    }, t("versions.compareFailed"));

  const restore = (version: number) =>
    run(async () => {
      await versions.rollbackVersion(surveyId, version);
      const old = await versions.loadVersion(surveyId, version);
      confirming = null;
      comparing = null;
      await load();
      onrestore(old, version);
    }, t("versions.restoreFailed"));

  /** What differs, as plain lines: the diff goes from the version to the survey as edited now. */
  function lines(diff: SurveyDiff): string[] {
    const out: string[] = [];
    if (diff.survey.length) out.push(t("versions.diffSurvey", { fields: diff.survey.join(", ") }));
    for (const id of diff.pagesAdded) out.push(t("versions.diffPageAdded", { id }));
    for (const id of diff.pagesRemoved) out.push(t("versions.diffPageRemoved", { id }));
    for (const p of diff.pagesChanged) out.push(t("versions.diffPageChanged", { id: p.id, fields: p.fields.join(", ") }));
    for (const e of diff.elements) {
      if (e.kind === "changed") out.push(t("versions.diffElementChanged", { id: e.id, fields: e.fields!.join(", ") }));
      else if (e.kind === "moved") out.push(t("versions.diffElementMoved", { id: e.id, from: e.from!, to: e.page ?? "" }));
      else out.push(t(e.kind === "added" ? "versions.diffElementAdded" : "versions.diffElementRemoved", { id: e.id }));
    }
    return out;
  }

  const buttonClass = "kv:font-inherit kv:text-[0.85rem] kv:cursor-pointer";
</script>

<template lang="braceml">
  .kv-versions class="kv:grid kv:gap-2" {
    p class="kv:m-0 kv:text-ui-muted kv:text-[0.9rem]" '{t("versions.intro")}'
    .kv-versions-publish class="kv:flex kv:flex-wrap kv:gap-2 kv:items-center" {
      input.kv-versions-note type=text aria-label={t('versions.noteLabel')} placeholder={t('versions.notePlaceholder')} maxlength=300 value={note} oninput={(e) => (note = e.currentTarget.value)}
      button.kv-versions-publish-button type=button class={buttonClass} onclick={publish} disabled={busy} '{t("versions.publish")}'
    }
    if error {
      p.kv-versions-error role=alert class="kv:m-0 kv:text-ui-danger" '{error}'
    }
    if list.length === 0 {
      p.kv-versions-empty class="kv:m-0 kv:text-ui-muted" '{t("versions.empty")}'
    } else {
      ul class="kv:m-0 kv:p-0 kv:list-none kv:grid kv:gap-[0.4rem]" {
        each list as info (info.version) {
          li.kv-versions-item class="kv:border kv:border-ui-border kv:rounded-md kv:p-[0.5rem] kv:grid kv:gap-[0.3rem]" data-version={info.version} {
            .kv-versions-row class="kv:flex kv:flex-wrap kv:gap-2 kv:items-center" {
              strong '{t("versions.version", { version: info.version })}'
              span class="kv:text-ui-muted kv:text-[0.8rem] kv:me-auto" '{new Date(info.createdAt).toLocaleString()}{info.note ? " · " + info.note : ""}'
              button.kv-versions-compare type=button class={buttonClass} onclick={() => compare(info.version)} disabled={busy || !survey} '{t("versions.compare")}'
              if confirming === info.version {
                button.kv-versions-confirm type=button class={buttonClass} onclick={() => restore(info.version)} disabled={busy} '{t("versions.confirm", { version: info.version })}'
                button type=button class={buttonClass} onclick={() => (confirming = null)} '{t("versions.cancel")}'
              } else {
                button.kv-versions-restore type=button class={buttonClass} onclick={() => (confirming = info.version)} disabled={busy} '{t("versions.restore")}'
              }
            }
            if comparing?.version === info.version {
              .kv-versions-diff {
                if comparing.diff.same {
                  p class="kv:m-0" '{t("versions.same")}'
                } else {
                  p class="kv:m-0 kv:text-ui-muted kv:text-[0.85rem]" '{t("versions.changes", { version: info.version })}'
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
