<script lang="ts">
  import { SurveyEditor } from "@kvesto/editor";
  import type { Survey, SyncAdapter } from "@kvesto/core";
  import { liveFor, server, storage } from "$lib/storage";

  /** The survey to edit, from `?survey=<id>`: with an API it is the server's draft, edited live with the others (M67). */
  let surveyId = $state(new URLSearchParams(location.search).get("survey"));
  /** What the editor is mounted with: a new object every time it has to mount again. */
  let opened = $state.raw<{ survey?: Survey; live?: SyncAdapter } | null>(null);
  let error = $state("");

  async function open() {
    error = "";
    if (!server || !surveyId) {
      opened = {};
      return;
    }
    const id = surveyId;
    try {
      const draft = await server.loadDraft(id);
      if (!draft) {
        error = `There is no survey "${id}" on the server.`;
        return;
      }
      const live = liveFor?.(id);
      opened = { survey: draft, live: live && reloadOnReset(live) };
    } catch (e) {
      error = `The survey could not be loaded: ${(e as Error).message}`;
    }
  }

  /** When the server says this editor fell behind, load the draft again and mount a fresh editor on it. */
  function reloadOnReset(live: SyncAdapter): SyncAdapter {
    return {
      send: (change) => live.send(change),
      subscribe: (listener, onReset, onConnection) =>
        live.subscribe(
          listener,
          () => {
            onReset?.();
            void open();
          },
          onConnection,
        ),
    };
  }

  /** A survey saved for the first time gets its address, and is opened from the server to edit it live. */
  function saved(survey: Survey) {
    if (!server || surveyId === survey.id) return;
    surveyId = survey.id;
    history.replaceState(history.state, "", `?survey=${encodeURIComponent(survey.id)}`);
    void open();
  }

  void open();
</script>

<template lang="braceml">
  if error {
    p role="alert" '{error}'
  } else if opened {
    key opened {
      SurveyEditor(
        survey={opened.survey}
        storage={storage}
        library={storage}
        versions={server}
        comments={opened.survey ? server : undefined}
        live={opened.live}
        onsave={saved}
      )
    }
  }
</template>
