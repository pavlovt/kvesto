<script lang="ts" module>
  import type { CommentStorage, LibraryStorage, Survey, SurveyInput, SurveyStorage, SyncAdapter, TranslateFn, VersionStorage } from "@kvesto/core";
  import type { GenerateFn } from "./doc/generate.js";
  import type { ApproverCandidate } from "./doc/people.js";
  import type { EditorLabels } from "./locales/en.js";

  export interface SurveyEditorProps {
    /** Survey to start from. Defaults to a small example survey. */
    survey?: SurveyInput;
    /** Where Save writes the survey. Without it the Save button is hidden; use `onchange` instead. */
    storage?: Pick<SurveyStorage, "saveSurvey">;
    /** Called with every valid edit. */
    onchange?: (survey: Survey) => void;
    /** Called after a successful save. */
    onsave?: (survey: Survey) => void;
    /** Show the live preview. Default true. */
    preview?: boolean;
    /** The view to open with: the visual designer, the translations or the JSON source. Default "design". */
    view?: "design" | "theme" | "translations" | "json" | "issues" | "templates" | "library" | "versions" | "comments" | "generate";
    /**
     * Where saved questions live (the question library): `listLibrary`, `saveLibraryItem` and `deleteLibraryItem`, which
     * `httpStorage` has (per workspace) and the in-browser storages keep locally. Without it there is no Library tab.
     */
    library?: LibraryStorage;
    /**
     * Survey versions: `publishSurvey`, `listVersions`, `loadVersion` and `rollbackVersion`, which `httpStorage` has.
     * The Versions tab publishes the saved draft, compares a version with the survey as edited now and goes back to
     * one (one undo brings the edits back). Without it there is no Versions tab.
     */
    versions?: VersionStorage;
    /**
     * Comments on the survey and its elements: `listComments`, `addComment`, `updateComment` and `removeComment`,
     * which `httpStorage` has. The Comments tab lists them by element, adds, answers, resolves and deletes them, and
     * the properties show how many open comments the selected element has. Without it there is no Comments tab.
     */
    comments?: CommentStorage;
    /**
     * Live co-editing with other editors of the same survey, e.g. `liveSync({ baseUrl, surveyId })` from
     * `@kvesto/core`: every edit is sent and theirs show up as they arrive (see `collaborate`). Undo and redo only
     * touch this editor's own edits. The toolbar shows "Live" while it is on, "Reconnecting…" while the server can't
     * be reached (changes are kept and sent again), and "Out of sync" when the server says this editor fell behind (or
     * restarted): sharing stops there and later edits stay in this editor. Then reload the draft (`loadDraft`) and mount
     * the editor again with it and a fresh `live` (for example inside a `{#key}` block).
     */
    live?: SyncAdapter;
    /**
     * The names of the host functions a trigger can call, the keys of `createSurvey({ actions })`. With them the
     * trigger's "Call a host function" offers a list instead of a text box.
     */
    actions?: string[];
    /**
     * The people who can approve responses, usually a workspace's members (`GET /workspaces/{id}/members`, as
     * `{ id, email, name }`). The survey properties' "Approval steps" then offer them as a list; a step can still name
     * an email address or user id that is not one of them. Approvers are stored by email when the member has one.
     */
    members?: ApproverCandidate[];
    /** What the server behind the editor can honour (`GET /capabilities`); false disables the matching settings. */
    capabilities?: { challenge?: boolean; mail?: boolean };
    /**
     * Machine translation for the Translations tab, e.g. a call to an AI model:
     * gets texts by key and returns translations by key. Drafts are marked for
     * review. Without it the "Translate with AI" button is hidden.
     */
    translate?: TranslateFn;
    /**
     * AI-assisted authoring, e.g. a call to a language model: gets what the author described (and the survey and its
     * JSON Schema) and returns a survey, or questions to add, as JSON. The answer is checked by the schema before it is
     * used, and one undo removes it. Without it there is no Generate tab.
     */
    generate?: GenerateFn;
    /** The editor's own look: "light" (default), "dark", or "auto" to follow the device. A toolbar menu changes it, and the choice is remembered in this browser. */
    theme?: "light" | "dark" | "auto";
    /** Where the Kvesto server is reachable, e.g. "https://example.com/api". Shows link and embed snippets on the Theme tab. */
    publicUrl?: string;
    /** Interface texts; missing keys fall back to English. See @kvesto/editor/locales/de. */
    labels?: Partial<EditorLabels>;
  }
</script>

<script lang="ts">
  import { SurveySchema, findUnknownKeys, surveyIssues, textOf } from "@kvesto/core";
  import SurveyPreview from "./SurveyPreview.svelte";
  import { starterSurvey } from "./starter.js";
  import { SurveyDocument } from "./doc/document.js";
  import { validateDraft } from "./doc/draft.js";
  import { PALETTE, newElement, palette, type PaletteKind } from "./doc/factory.js";
  import { useLabels } from "./labels.js";
  import type { LabelKey } from "./locales/en.js";
  import Outline from "./panels/Outline.svelte";
  import PropertyPanel from "./panels/PropertyPanel.svelte";
  import TranslationPanel from "./panels/TranslationPanel.svelte";
  import IssuesPanel from "./panels/IssuesPanel.svelte";
  import TemplatesPanel from "./panels/TemplatesPanel.svelte";
  import LibraryPanel from "./panels/LibraryPanel.svelte";
  import VersionsPanel from "./panels/VersionsPanel.svelte";
  import CommentsPanel from "./panels/CommentsPanel.svelte";
  import { collaborate } from "./doc/collab.js";
  import GeneratePanel from "./panels/GeneratePanel.svelte";
  import ImportPanel from "./panels/ImportPanel.svelte";
  import { lintSurvey, type ElementInput, type LintIssue, type SurveyComment, type SurveyTemplate } from "@kvesto/core";
  import ThemePanel from "./panels/ThemePanel.svelte";
  import SharePanel from "./panels/SharePanel.svelte";
  import { OutlineDrag } from "./panels/drag.svelte.js";

  let { survey = starterSurvey, storage, onchange, onsave, preview = true, view = "design", translate, generate, theme = "light", publicUrl, library, versions, comments, live, actions, members, capabilities, labels }: SurveyEditorProps =
    $props();
  const t = useLabels(() => labels);
  // The document names its undo steps in English; the toolbar shows them in the labels' language.
  const HISTORY: Record<string, LabelKey> = {
    Open: "history.open",
    "Edit source": "history.editSource",
    "Add panel": "history.addPanel",
    "Add question": "history.addQuestion",
    "Add questions": "history.addQuestions",
    Delete: "history.delete",
    Move: "history.move",
    Edit: "history.edit",
    "Edit survey": "history.editSurvey",
    "Add page": "history.addPage",
    "Delete page": "history.deletePage",
    "Move page": "history.movePage",
    "Edit page": "history.editPage",
    "Generate survey": "history.generateSurvey",
    "Add suggested question": "history.addSuggestedQuestion",
    "Add suggested questions": "history.addSuggestedQuestions",
  };
  const historyName = (label: string) => (Object.hasOwn(HISTORY, label) ? t(HISTORY[label]!) : label);
  /** The palette's English names are translated; those of custom question types are the host's own. */
  const paletteLabel = (item: { kind: PaletteKind; label: string }) =>
    PALETTE.some((p) => p.kind === item.kind && p.label === item.label) ? t(`palette.${item.kind}` as LabelKey) : item.label;
  // The toolbar menu's choice is remembered in this browser; `theme` is the default until one is made.
  const themeKey = "kvesto-editor-theme";
  function savedTheme(): typeof theme | undefined {
    try {
      const value = localStorage.getItem(themeKey);
      return value === "light" || value === "dark" || value === "auto" ? value : undefined;
    } catch {
      return undefined; // no localStorage (server rendering, blocked storage)
    }
  }
  function setTheme(value: NonNullable<typeof theme>) {
    uiTheme = value;
    try {
      localStorage.setItem(themeKey, value);
    } catch {
      // not remembered, but the change still applies
    }
  }
  // svelte-ignore state_referenced_locally
  let uiTheme = $state(savedTheme() ?? theme);
  // svelte-ignore state_referenced_locally
  let tab = $state<"design" | "theme" | "translations" | "json" | "issues" | "templates" | "library" | "versions" | "comments" | "generate">(view);

  // The `survey` prop is only the starting point; edits live in the document.
  // svelte-ignore state_referenced_locally
  const doc = new SurveyDocument(survey);
  // Raw: the document replaces its state on every change, and a deep proxy would let the panels' copies of it back
  // into the document as proxies, which its next `structuredClone` can't copy.
  let docState = $state.raw(doc.state);
  const drag = new OutlineDrag(doc, t);
  $effect(() => () => drag.destroy());
  let source = $state(JSON.stringify(doc.survey, null, 2));
  /** Why the source view's text is not applied: a JSON syntax error, or a draft `validateDraft` refuses. */
  let sourceError = $state<string | null>(null);
  let status = $state("");
  let editingSource = false;

  /**
   * "on" while live co-editing runs, "reconnecting" while a change can't reach the server (it is sent again), "reset"
   * once the server says this editor fell behind: collaboration stopped and edits stay here until the survey is reloaded.
   */
  let liveState = $state<"on" | "reconnecting" | "reset" | null>(null);
  $effect(() => {
    if (!live) return;
    liveState = "on";
    const stop = collaborate(doc, live, {
      onStatus: (s) => {
        liveState = s === "live" ? "on" : s === "reconnecting" ? "reconnecting" : "reset";
      },
      onReset: () => {
        status = t("editor.fellBehind");
      },
      onRefused: (e) => {
        status = t("editor.refused", { message: e instanceof Error ? e.message : String(e) });
      },
    });
    return () => {
      stop();
      liveState = null;
    };
  });

  let commentList = $state.raw<SurveyComment[]>([]);
  async function loadComments() {
    if (!comments) return;
    try {
      commentList = await comments.listComments(doc.survey.id);
    } catch (e) {
      status = t("editor.commentsFailed", { message: (e as Error).message });
    }
  }
  $effect(() => {
    void loadComments();
  });
  /** Open comments on the selected element. */
  const selectedComments = $derived(docState.selected ? commentList.filter((c) => c.elementId === docState.selected && !c.resolvedAt).length : 0);

  function pickComment(id: string) {
    doc.select(id);
    tab = "design";
  }

  /** The survey alone: the same object while only the selection changes, so nothing below it re-runs. */
  const docSurvey = $derived(docState.survey);
  let sourceOf: unknown;
  doc.subscribe((s) => {
    docState = s;
    // The source is written out again only when the survey itself changed, not for a selection.
    if (s.survey !== sourceOf) {
      sourceOf = s.survey;
      if (!editingSource) {
        source = JSON.stringify(s.survey, null, 2);
        sourceError = null;
      }
    }
  });

  /** A template replaces the survey, but keeps its id so that saving does not overwrite another survey. One undo brings the old one back. */
  function useTemplate(template: SurveyTemplate) {
    doc.replace({ ...structuredClone(template.survey), id: doc.survey.id });
    doc.select(null);
    tab = "design";
  }

  /** An imported survey replaces this one like a template: it keeps this survey's id, and one undo brings it back. */
  function useImported(imported: Survey) {
    doc.replace({ ...structuredClone(imported), id: doc.survey.id });
    doc.select(null);
    status = t("editor.imported", { title: textOf(imported.title as string, imported.defaultLocale, imported.defaultLocale) });
    tab = "design";
  }

  /** The server went back to a version: the editor shows it too, and one undo brings the earlier edits back. */
  function restoredVersion(old: Survey, version: number) {
    doc.replace(structuredClone(old));
    doc.select(null);
    status = t("editor.wentBack", { version });
    tab = "design";
  }

  function insertFromLibrary(element: ElementInput) {
    if (doc.addElement(structuredClone(element))) tab = "design";
  }

  function generated(message: string) {
    status = message;
    tab = "design";
  }

  function pickIssue(issue: LintIssue) {
    tab = "design";
    if (issue.elementId) doc.select(issue.elementId);
  }

  const parsed = $derived.by(() => {
    const result = SurveySchema.safeParse(docSurvey);
    if (result.success) return { survey: result.data, error: null };
    const error = surveyIssues(result.error).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("\n");
    return { survey: null, error };
  });

  // Properties the format drops without an error (`isRequired`), found in the document as it is, valid or not.
  const unknownKeys = $derived(findUnknownKeys(docSurvey));
  const issueCount = $derived((parsed.survey ? lintSurvey(parsed.survey, actions ? { actions } : {}).length : 0) + unknownKeys.length);

  $effect(() => {
    if (parsed.survey) onchange?.(parsed.survey);
  });

  function onSourceInput(event: Event) {
    source = (event.currentTarget as HTMLTextAreaElement).value;
    let json: SurveyInput;
    try {
      json = JSON.parse(source);
    } catch (e) {
      sourceError = (e as Error).message;
      return;
    }
    // Text the panels can't show (no pages, an id used twice) stays a draft here, with the reason shown.
    sourceError = validateDraft(json, t);
    if (sourceError) return;
    editingSource = true;
    try {
      doc.replace(json, { mergeKey: "source" });
    } finally {
      editingSource = false;
    }
  }

  // The preview's layout starts from the survey's own setting.
  let previewByQuestion = $state(startsByQuestion());
  function startsByQuestion() {
    return (survey as { settings?: { layout?: string } } | undefined)?.settings?.layout === "question";
  }
  // Read once: custom question types are registered before the editor is mounted.
  const paletteItems = palette();
  function add(kind: PaletteKind) {
    if (drag.consumeClick()) return;
    if (sourceError) {
      status = t("editor.fixJson");
      return;
    }
    doc.addElement(newElement(kind, doc.survey));
  }

  function onKeydown(event: KeyboardEvent) {
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "z" && event.key.toLowerCase() !== "y") return;
    // Text fields keep their own undo.
    const target = event.target as HTMLElement | null;
    if (target?.closest("input, textarea, select, [contenteditable]")) return;
    event.preventDefault();
    const redo = event.key.toLowerCase() === "y" || event.shiftKey;
    if (redo) doc.redo();
    else doc.undo();
  }

  async function save() {
    if (!parsed.survey || !storage) return;
    try {
      const saved = await storage.saveSurvey(parsed.survey);
      status = t("editor.saved", { title: textOf(saved.title as string, saved.defaultLocale, saved.defaultLocale), time: new Date().toLocaleTimeString() });
      onsave?.(saved);
    } catch (e) {
      status = t("editor.saveFailed", { message: (e as Error).message });
    }
  }

  // Tailwind classes used more than once (prefixed `kv:`; see editor.css).
  const pane = "kv:bg-ui-surface kv:border kv:border-ui-border kv:rounded-lg kv:p-4 kv:min-w-0";
  const sidePane = `${pane} kv:sticky kv:top-2 kv:max-h-[calc(100vh-1rem)] kv:overflow-auto`;
  const heading = "kv:text-[1.05rem] kv:mt-0 kv:mx-0 kv:mb-3";
  const bar = "kv:flex kv:flex-wrap kv:gap-[0.4rem] kv:items-center";
  const barButton = "kv:font-inherit kv:text-[0.85rem] kv:py-[0.3rem] kv:px-[0.6rem] kv:cursor-pointer";
  const muted = "kv:text-ui-muted kv:text-[0.9rem]";
  const error = "kv:text-ui-danger kv:whitespace-pre-wrap kv:overflow-auto kv:m-0";
  const tabClass = (on: boolean) =>
    `${barButton} kv:border kv:first:rounded-[0.375rem_0_0_0.375rem] kv:last:rounded-[0_0.375rem_0.375rem_0] kv:last:[border-left:0] ` +
    (on ? "kv:bg-ui-accent-soft kv:border-ui-accent-line" : "kv:bg-ui-surface kv:border-ui-border-strong");
  const designCols = (withPreview: boolean) =>
    (withPreview
      ? "kv:grid-cols-[minmax(14rem,1fr)_minmax(0,2fr)_minmax(16rem,1.2fr)]"
      : "kv:grid-cols-[minmax(14rem,1fr)_minmax(16rem,1.5fr)]") +
    " kv:grid kv:gap-4 kv:[align-items:start] kv:narrow:grid-cols-[minmax(14rem,1fr)_minmax(16rem,1.4fr)] kv:narrower:grid-cols-[1fr]";
</script>

<template lang="braceml">
  snippet toolbar() {
    .kv-editor-toolbar class={bar} {
      .kv-editor-tabs class="kv:flex kv:me-2" role=tablist {
        button(
          type=button
          role=tab
          aria-selected={tab === "design"}
          class={tabClass(tab === 'design')}
          class:kv-editor-tab-on={tab === "design"}
          onclick={() => (tab = "design")}
        ) '{t("editor.tabDesign")}'
        button(
          type=button
          role=tab
          aria-selected={tab === "json"}
          class={tabClass(tab === 'json')}
          class:kv-editor-tab-on={tab === "json"}
          onclick={() => (tab = "json")}
        ) '{t("editor.tabJson")}'
        button(
          type=button
          role=tab
          aria-selected={tab === "translations"}
          class={tabClass(tab === 'translations')}
          class:kv-editor-tab-on={tab === "translations"}
          onclick={() => (tab = "translations")}
        ) '{t("editor.tabTranslations")}'
        button(
          type=button
          role=tab
          aria-selected={tab === "theme"}
          class={tabClass(tab === 'theme')}
          class:kv-editor-tab-on={tab === "theme"}
          onclick={() => (tab = "theme")}
        ) '{t("editor.tabTheme")}'
        button(
          type=button
          role=tab
          aria-selected={tab === "issues"}
          class={tabClass(tab === 'issues')}
          class:kv-editor-tab-on={tab === "issues"}
          onclick={() => (tab = "issues")}
        ) '{t("editor.tabIssues")}{issueCount ? ` (${issueCount})` : ""}'
        button(
          type=button
          role=tab
          aria-selected={tab === "templates"}
          class={tabClass(tab === 'templates')}
          class:kv-editor-tab-on={tab === "templates"}
          onclick={() => (tab = "templates")}
        ) '{t("editor.tabTemplates")}'
        if library {
          button(
            type=button
            role=tab
            aria-selected={tab === "library"}
            class={tabClass(tab === 'library')}
            class:kv-editor-tab-on={tab === "library"}
            onclick={() => (tab = "library")}
          ) '{t("editor.tabLibrary")}'
        }
        if versions {
          button(
            type=button
            role=tab
            aria-selected={tab === "versions"}
            class={tabClass(tab === 'versions')}
            class:kv-editor-tab-on={tab === "versions"}
            onclick={() => (tab = "versions")}
          ) '{t("editor.tabVersions")}'
        }
        if comments {
          button(
            type=button
            role=tab
            aria-selected={tab === "comments"}
            class={tabClass(tab === 'comments')}
            class:kv-editor-tab-on={tab === "comments"}
            onclick={() => ((tab = "comments"), void loadComments())}
          ) '{t("editor.tabComments")}'
        }
        if generate {
          button(
            type=button
            role=tab
            aria-selected={tab === "generate"}
            class={tabClass(tab === 'generate')}
            class:kv-editor-tab-on={tab === "generate"}
            onclick={() => (tab = "generate")}
          ) '{t("editor.tabGenerate")}'
        }
      }
      select.kv-editor-ui-theme aria-label={t('editor.uiTheme')} value={uiTheme} onchange={(e) => setTheme(e.currentTarget.value as typeof uiTheme)} {
        option value="light" '{t("editor.themeLight")}'
        option value="dark" '{t("editor.themeDark")}'
        option value="auto" '{t("editor.themeAuto")}'
      }
      button.kv-editor-undo(
        type=button
        class={barButton}
        onclick={() => doc.undo()}
        disabled={!docState.canUndo}
        title={docState.undoLabel ? t('editor.undoNamed', { action: historyName(docState.undoLabel) }) : t('editor.undo')}
      ) '{t("editor.undo")}'
      button.kv-editor-redo(
        type=button
        class={barButton}
        onclick={() => doc.redo()}
        disabled={!docState.canRedo}
        title={docState.redoLabel ? t('editor.redoNamed', { action: historyName(docState.redoLabel) }) : t('editor.redo')}
      ) '{t("editor.redo")}'
      if liveState {
        span.kv-editor-live(
          class="kv:text-[0.8rem] kv:py-[0.15rem] kv:px-2 kv:rounded-full kv:border {liveState === 'reset' ? 'kv:border-ui-danger-line kv:text-ui-danger' : 'kv:border-ui-accent-line kv:bg-ui-accent-soft'}"
          title={liveState === 'on' ? t('editor.liveTitle') : liveState === 'reconnecting' ? t('editor.reconnectingTitle') : t('editor.outOfSyncTitle')}
        ) '{liveState === "on" ? t("editor.live") : liveState === "reconnecting" ? t("editor.reconnecting") : t("editor.outOfSync")}'
      }
      if storage {
        button.kv-editor-primary(
          type=button
          class="{barButton} kv:ms-auto kv:bg-ui-accent kv:text-ui-on-accent kv:[border:0] kv:rounded-md"
          onclick={save}
          disabled={!parsed.survey}
        ) '{t("editor.save")}'
      }
    }
    .kv-editor-palette class={bar} {
      span.kv-editor-muted class={muted} '{t("editor.add")}'
      each paletteItems as item (item.kind) {
        button(
          type=button
          class="{barButton} kv:touch-none"
          title={tab === "design" ? t('editor.addOrDrag') : t('editor.addHint')}
          onpointerdown={(e) => tab === "design" && !sourceError && drag.press(e, drag.addSource(item.kind, paletteLabel(item)))}
          onclick={() => add(item.kind)}
        ) '{paletteLabel(item)}'
      }
    }
  }

  snippet problems() {
    if sourceError {
      pre.kv-editor-error class={error} '{sourceError}'
    } else if parsed.error {
      pre.kv-editor-error class={error} '{parsed.error}'
    }
    if status {
      p.kv-editor-muted class={muted} '{status}'
    }
  }

  snippet livePreview() {
    if parsed.survey {
      label.kv-editor-layout class="kv:flex kv:gap-[0.35rem] kv:items-center kv:text-[0.85rem] kv:mb-2" {
        input type=checkbox checked={previewByQuestion} onchange={(e) => (previewByQuestion = e.currentTarget.checked)}
        span '{t("editor.oneAtATime")}'
      }
      SurveyPreview(
        survey={parsed.survey}
        selected={docState.selected}
        onselect={(id) => doc.select(id)}
        layout={previewByQuestion ? "question" : "page"}
      )
    } else {
      p.kv-editor-muted class={muted} '{t("editor.previewInvalid")}'
    }
  }

  /* svelte-ignore a11y_no_static_element_interactions */
  .kv-editor(
    class="kv:grid kv:gap-3 kv:bg-ui-bg kv:text-ui-fg kv:[color-scheme:var(--kv-ui-scheme,only_light)] {drag.mode === 'pointer' ? 'kv:select-none kv:cursor-grabbing! kv:[&_*]:cursor-grabbing! kv:[&_*]:select-none' : ''}"
    class:kv-editor-dragging={drag.mode === "pointer"}
    data-kv-ui-theme={uiTheme}
    onkeydown={onKeydown}
  ) {
    @render toolbar()
    @render problems()
    if tab === "design" {
      .kv-editor-design class={designCols(preview)} class:kv-editor-design--no-preview={!preview} {
        section.kv-editor-pane.kv-editor-outline-pane class={sidePane} {
          h2 class={heading} '{t("editor.outline")}'
          Outline doc={doc} docState={docState} drag={drag}
        }
        if preview {
          section.kv-editor-pane class={pane} {
            h2 class={heading} '{t("editor.preview")}'
            @render livePreview()
          }
        }
        section.kv-editor-pane.kv-editor-props-pane class={sidePane} {
          h2 class={heading} '{t("editor.properties")}'
          PropertyPanel(
            doc={doc}
            docState={docState}
            actions={actions}
            members={members}
            capabilities={capabilities}
            commentCount={comments ? selectedComments : undefined}
            oncomments={() => ((tab = "comments"), void loadComments())}
          )
        }
      }
    } else if tab === "theme" {
      .kv-editor-design class={designCols(preview)} class:kv-editor-design--no-preview={!preview} {
        section.kv-editor-pane class={pane} {
          h2 class={heading} '{t("editor.surveyTheme")}'
          ThemePanel doc={doc} docState={docState}
          if publicUrl {
            h2 class={heading} '{t("editor.shareAndEmbed")}'
            SharePanel surveyId={docState.survey.id} publicUrl={publicUrl}
          }
        }
        if preview {
          section.kv-editor-pane class={pane} {
            h2 class={heading} '{t("editor.preview")}'
            @render livePreview()
          }
        }
      }
    } else if tab === "templates" {
      section.kv-editor-pane.kv-editor-templates class={pane} {
        h2 class={heading} '{t("editor.templates")}'
        TemplatesPanel onuse={useTemplate}
        .kv-editor-import class="kv:mt-6" {
          h2 class={heading} '{t("editor.importFromSpreadsheet")}'
          ImportPanel onuse={useImported}
        }
      }
    } else if tab === "library" && library {
      section.kv-editor-pane.kv-editor-library class={pane} {
        h2 class={heading} '{t("editor.questionLibrary")}'
        LibraryPanel library={library} selected={docState.selected ? (doc.find(docState.selected)?.element ?? null) : null} oninsert={insertFromLibrary}
      }
    } else if tab === "versions" && versions {
      section.kv-editor-pane.kv-editor-versions class={pane} {
        h2 class={heading} '{t("editor.versions")}'
        VersionsPanel versions={versions} surveyId={docState.survey.id} survey={parsed.survey} onrestore={restoredVersion}
      }
    } else if tab === "comments" && comments {
      section.kv-editor-pane.kv-editor-comments class={pane} {
        h2 class={heading} '{t("editor.comments")}'
        CommentsPanel(
          comments={comments}
          surveyId={docState.survey.id}
          list={commentList}
          selected={docState.selected}
          exists={(id) => Boolean(doc.find(id))}
          onreload={loadComments}
          onselect={pickComment}
        )
      }
    } else if tab === "generate" && generate {
      section.kv-editor-pane.kv-editor-generate class={pane} {
        h2 class={heading} '{t("editor.generateWithAi")}'
        GeneratePanel doc={doc} generate={generate} ondone={generated}
      }
    } else if tab === "issues" {
      section.kv-editor-pane.kv-editor-issues class={pane} {
        h2 class={heading} '{t("editor.issues")}'
        IssuesPanel survey={parsed.survey} unknown={unknownKeys} onpick={pickIssue} actions={actions}
      }
    } else if tab === "translations" {
      section.kv-editor-pane.kv-editor-translations class={pane} {
        TranslationPanel doc={doc} docState={docState} translate={translate}
      }
    } else {
      .kv-editor-source(
        class="kv:grid kv:gap-4 kv:narrower:grid-cols-[1fr] {preview ? 'kv:grid-cols-[1fr_1fr]' : 'kv:grid-cols-[1fr]'}"
        class:kv-editor-source--single={!preview}
      ) {
        section.kv-editor-pane class={pane} {
          textarea.kv-editor-json(
            class="kv:w-full kv:box-border kv:min-h-[60vh] kv:[font-family:ui-monospace,monospace] kv:text-[0.85rem]"
            value={source}
            oninput={onSourceInput}
            spellcheck=false
            aria-label={t('editor.surveyJson')}
          )
        }
        if preview {
          section.kv-editor-pane class={pane} {
            h2 class={heading} '{t("editor.livePreview")}'
            @render livePreview()
          }
        }
      }
    }
    if drag.ghost && drag.source {
      .kv-editor-ghost(
        class="kv:fixed kv:z-[1000] kv:pointer-events-none kv:bg-ui-text kv:text-ui-on-accent kv:text-[0.8rem] kv:py-[0.2rem] kv:px-2 kv:rounded-[0.3rem] kv:[box-shadow:0_2px_6px_rgb(0_0_0/0.2)]"
        aria-hidden=true
        style="left: {drag.ghost.x + 12}px; top: {drag.ghost.y + 8}px"
      ) '{drag.source.label}'
    }
  }
</template>
