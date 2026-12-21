# @kvesto/editor

The visual survey editor of [Kvesto](https://github.com/pavlovt/kvesto), packaged for embedding in your own app:
a JSON editor with a question palette and a live preview rendered by the real Kvesto core.

```sh
npm install @kvesto/editor
```

## In a Svelte 5 app

```svelte
<script>
  import { SurveyEditor } from "@kvesto/editor";
  import { httpStorage } from "@kvesto/core";
  import "@kvesto/core/styles.css"; // theme for the live preview

  const storage = httpStorage({ baseUrl: "/api/kvesto" });
</script>

<SurveyEditor {storage} onsave={(survey) => console.log("saved", survey.id)} />
```

## In any other app (React, Vue, plain JS)

The `standalone` build has Svelte bundled in, so you don't need a Svelte compiler:

```ts
import { mountEditor } from "@kvesto/editor/standalone";
import { localStorageStorage } from "@kvesto/core";
import "@kvesto/core/styles.css";

const editor = mountEditor(document.getElementById("editor")!, {
  storage: localStorageStorage(),
  onchange: (survey) => console.log(survey),
});
// later: editor.destroy();
```

## Props

| Prop | Type | |
| --- | --- | --- |
| `survey` | `SurveyInput` | Survey to start from. Defaults to a small example (`starterSurvey`). |
| `storage` | `SurveyStorage` (needs `saveSurvey`) | Where **Save** writes. Without it there is no Save button. |
| `onchange` | `(survey) => void` | Called with every valid edit. |
| `onsave` | `(survey) => void` | Called after a successful save. |
| `preview` | `boolean` | Show the live preview. Default `true`. |
| `view` | `"design" \| "theme" \| "translations" \| "json" \| "issues" \| "templates" \| "library" \| "versions" \| "comments" \| "generate"` | Which of the ten views opens first. Default `"design"`. The Library, Versions, Comments and Generate views exist only with the prop that feeds them. |
| `generate` | `GenerateFn` | AI-assisted authoring: adds the **Generate** tab. See [Generate with AI](#generate-with-ai). |
| `versions` | `VersionStorage` | Adds the **Versions** tab: publish the saved draft with a note, list the versions, compare one with the survey as edited and go back to one (one undo brings your edits back). `httpStorage` has the four methods; the in-browser storages keep no versions. |
| `comments` | `CommentStorage` | Adds the **Comments** tab: comments on the survey or on an element, listed by element (a click selects it), with replies, resolve and reopen, and delete. The properties of the selected element show how many open comments it has. `httpStorage` has the four methods. |
| `live` | `SyncAdapter` | Live co-editing with the other editors of the survey, e.g. `liveSync({ baseUrl, surveyId })` from `@kvesto/core`. The toolbar shows **Live**. See [Editing together](#editing-together). |
| `actions` | `string[]` | The names of the host functions triggers can call (the keys of `createSurvey({ actions })`). A trigger's "Call a host function" then offers a list instead of a text box. |
| `members` | `{ id, email?, name? }[]` | The people who can approve responses, usually a workspace's members. The survey properties' **Approval steps** then offer them as a list. |
| `library` | `LibraryStorage` | Adds the **Library** tab: questions and panels saved to reuse. |
| `translate` | `TranslateFn` | Machine translation for the **Translations** tab, e.g. a call to an AI model: gets texts by key, returns translations by key. Drafts are marked for review. Without it the "Translate with AI" button is hidden. |
| `theme` | `"light" \| "dark" \| "auto"` | The editor's own look; `"auto"` follows the device. A toolbar menu changes it and the choice is remembered in this browser. Default `"light"`. |
| `publicUrl` | `string` | Where the Kvesto server is reachable, e.g. `"https://example.com/api"`. Shows link and embed snippets on the **Theme** tab. |
| `capabilities` | `{ challenge?: boolean; mail?: boolean }` | What the server behind the editor can honour (`GET /capabilities`); `false` disables the matching settings. |
| `labels` | `Partial<EditorLabels>` | The editor's interface texts. English by default; see [Interface language](#interface-language). |

The editor's styles are Tailwind CSS, compiled into the package: you don't need Tailwind yourself. The Svelte
component imports `@kvesto/editor`'s own CSS file, and the `standalone` build adds it to the page when it loads.
Every class it defines has the `kv:` prefix and it has no reset (Preflight), so it doesn't restyle anything outside
the editor, and it works on pages that use Tailwind themselves. The editor's colours can be
set from outside with the `--kv-ui-*` custom properties on `.kv-editor` (for example `--kv-ui-accent`).

## Interface language

The editor's texts come from a typed object of flat keys (`"props.title"`, `"editor.save"`, ...). English is the
default (`editorLabels`, also exported as a type, `EditorLabels`), and a complete German object ships as a proof and a
starting point. Pass it, or your own, as `labels`:

```svelte
<script>
  import { SurveyEditor } from "@kvesto/editor";
  import { de } from "@kvesto/editor/locales/de";
</script>

<SurveyEditor labels={de} />
```

A partial object is fine: a missing key falls back to English. A text with a count has two keys, `<key>_one` and
`<key>_other` (the plural form of `lang`, the object's own language tag, picks one), and `{name}` in a text is filled
in from the call's values. To translate, copy `locales/de` and change the texts; the type checker lists the keys you
missed.

What stays English: the names in the question-type palette (they are the survey format's type names), the names of
undo steps the toolbar doesn't know (the usual ones are translated), the messages from `@kvesto/core` and the server (validation messages, errors from a
storage), dates and numbers, and the labels of custom question types (a type you register brings its own).

## Design and JSON views

The **Design** tab has three columns: an outline of pages, panels and questions (with buttons to move, duplicate and
delete), the live preview (click a question or panel to select it), and a property panel for the selection. The
property panel covers titles, descriptions, required, the type-specific settings, choice, row and column lists, grid
columns, repeat settings and validation rules. With nothing selected it edits the survey and page titles. The palette
adds a question after the selection, or inside the selected panel.

Drag outline items by their handle (or their name) to reorder them within and across pages and panels, or drag a
palette button into the outline to add a question at that spot. A line shows where it will land, and Escape cancels.
From the keyboard, focus an item's handle and press Space to pick it up, the arrow keys (or Home and End) to move it,
Space to drop and Escape to cancel; each step is announced to screen readers. Every drop is a single undo step.

Under **Logic**, the property panel builds `visibleIf` and `requiredIf` conditions (and `visibleIf` for every page
after the first) without writing JSON: pick a question, an operator and a value, combine rules into "all" or "any"
groups, and negate any rule or group. It only offers questions the condition is allowed to use (earlier ones, and
inside a repeating panel the same item's answers), shows the condition in plain words ("Shown when Role is
"Developer" and Age is at least 18"), and flags conditions that refer to a question they can't use.

The **JSON** tab edits the raw survey next to the
preview.

## Import from a spreadsheet

The **Templates** tab can also import an XLSForm or a spreadsheet list of questions (`.xlsx` or `.csv`) with
[`@kvesto/import`](../import). It shows how many questions were found and what couldn't be taken over (with sheet and
row), and **Use this survey** replaces the survey being edited, keeping its id, as one undo step.

## Generate with AI

Pass a `generate` function, usually a call to a language model on your server, and the **Generate** tab offers
**Write the survey** (from a description, replacing the survey) and **Suggest questions** (added after the selection).
The editor doesn't ship a model or an API key: you choose the provider and keep the key on your server.

`generate` gets `{ kind, prompt, survey, schema, expects }`: `"survey"` or `"questions"`, what the author typed, the
current survey, the survey's JSON Schema and a sentence saying what to return. It returns JSON text (a model's reply,
even with a fenced code block around it) or an already parsed value.

```ts
mountEditor(target, {
  generate: async (request) => {
    const res = await fetch("/api/ai/survey", { method: "POST", body: JSON.stringify(request) });
    return res.text(); // your endpoint puts request.schema and request.expects in the model's instructions
  },
});
```

Whatever comes back is checked by the survey schema before it touches the survey: if any part is invalid nothing is
changed, and the reasons are listed. A generated survey keeps the current survey's id, and the whole result is one
undo step. `generateInto(doc, generate, kind, prompt)` does the same on a `SurveyDocument` without the UI.

## Undo, redo and the document model

Every edit, including typing in the JSON view, is an undoable step: use the Undo and Redo buttons or Ctrl/Cmd+Z and
Ctrl/Cmd+Shift+Z (text fields keep their own undo). The model behind it, `SurveyDocument`, is plain TypeScript with no
DOM, so you can drive or test edits headlessly:

```ts
import { SurveyDocument, newElement } from "@kvesto/editor";

const doc = new SurveyDocument(survey);
const id = doc.addElement(newElement("rating", doc.survey), { container: { page: "p1" } });
doc.moveElement(id!, { panel: "details" }, 0);
doc.updateElement(id!, { title: "How likely?" }, { mergeKey: `${id}.title` }); // typing merges into one step
doc.undo();
doc.subscribe((state) => console.log(state.survey, state.canUndo, state.undoLabel));
```

## Editing together

`collaborate(doc, adapter, { clientId?, onReset?, onStatus?, onRefused? })` keeps a `SurveyDocument` in step with other editors through a
`SyncAdapter` (`liveSync` in `@kvesto/core` talks to the server; the `live` prop calls it for you). Every local edit
is sent as operations by element id (`diffSurvey`), the server puts every editor's changes in one order, and each
editor applies them in that order on top of what it last confirmed, with its own unconfirmed edits replayed on top.
So editors that change different things, or different fields of one question, keep both changes and end up with
the same survey. Other editors' changes are no undo step and keep the selection. Undo history is local: undo and
redo revert or repeat only this editor's own edits, as the difference they make, so they never wipe what others did.
One change is on its way at a time: edits made while the server hasn't answered yet go together as the next change,
so the server stores them in the order they were made. A change that can't reach the server (no network, a 5xx) is
kept and sent again with growing waits, and `onStatus` gets `"reconnecting"` (then `"live"`); one the server refuses
(a 4xx such as 422) is dropped and goes to `onRefused`. `onReset` runs (and `onStatus` gets `"out-of-sync"`) when the
server says this editor fell too far behind or restarted: collaboration stops there and later edits stay local. Load
the draft again (`loadDraft`) and call `collaborate` anew with a fresh adapter. It returns a function that stops.

```ts
import { httpStorage, liveSync } from "@kvesto/core";
import { collaborate, SurveyDocument } from "@kvesto/editor";

const storage = httpStorage({ baseUrl });
const doc = new SurveyDocument(await storage.loadDraft(id));
const stop = collaborate(doc, liveSync({ baseUrl, surveyId: id }), { onReset: () => location.reload() });
```

## License

MIT
