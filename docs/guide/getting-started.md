# Getting started

Kvesto is a fully open source survey library. Define surveys as JSON and render them anywhere with a lightweight
JavaScript core. Build surveys visually in the editor and explore responses in the dashboard.

Storage is just a setting. Keep responses in the browser, plug in your own backend, or use the included Hono server
with SQLite and documented OpenAPI endpoints. Everything is MIT, including the editor and the dashboard.

## Start a project

```sh
npm create kvesto@latest my-surveys
```

This asks what you are making (a self-hosted app, a survey inside a site, or a plain page), writes the project with
its settings and secrets filled in, installs it and prints what to run next. See [`create-kvesto`](https://github.com/pavlovt/kvesto/tree/main/packages/create)
for the options. The rest of this page installs the pieces by hand.

## Install

```sh
npm install kvesto            # core + survey format, plus a <script> bundle
npm install @kvesto/server    # optional REST backend
npm install @kvesto/editor    # embeddable survey editor (Svelte component or standalone)
npm install @kvesto/dashboard # embeddable results dashboard (Svelte component or standalone)
```

Or without a build step:

```html
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/kvesto@0.1/styles.css" />
<div id="survey"></div>
<script src="https://cdn.jsdelivr.net/npm/kvesto@0.1/dist/kvesto.min.js"></script>
<script>
  Kvesto.mountSurvey(document.getElementById("survey"), {
    survey: { schemaVersion: 1, id: "hello", title: "Hello", pages: [{ id: "p1", elements: [
      { id: "name", type: "text", title: "Your name", required: true }
    ] }] },
    onComplete: ({ response }) => console.log(response.answers),
  });
</script>
```

The bundle exposes the whole core API as `window.Kvesto`. `kvesto` re-exports `@kvesto/core`, so the examples below
work with either import.

### Smaller runner bundle

A page that only shows surveys can load `kvesto.runner.min.js` (about 300 KB, 95 KB gzipped) instead of
`kvesto.min.js` (about 785 KB, 196 KB gzipped). It is the same `window.Kvesto`, without the survey JSON Schema
(`surveyJsonSchema`), the analytics and authoring code (`summarizeResponses`, `lintSurvey`, `crossTab` and so on)
and the zod namespace `z`, and it only knows English. Add each other language with its own script
(`bg`, `de`, `fr`, `es`, `it`, `pt`, `nl`, `pl`, `ru`, `zh`, `ja`, about 4 to 14 KB each), loaded after the runner:

```html
<script src="https://cdn.jsdelivr.net/npm/kvesto@0.1/dist/kvesto.runner.min.js"></script>
<script src="https://cdn.jsdelivr.net/npm/kvesto@0.1/dist/locales/bg.min.js"></script>
```

With a bundler, import `kvesto/runner` (or `@kvesto/core/runner`) and add languages yourself, statically or when
needed. Until a pack is added the runner shows English for that locale (`BUILTIN_LOCALES` still lists them all):

```ts
import { addLocalePack, mountSurvey } from "kvesto/runner";
import bg from "@kvesto/core/locales/bg";

addLocalePack("bg", bg); // or: addLocalePack("bg", (await import("@kvesto/core/locales/bg")).default)
```

The root entries (`kvesto`, `@kvesto/core`) keep every language loaded. If you call `addLocalePack` on the runner
and later load the root entry too, its built-in pack overrides your keys for that locale.

## Embedding a survey

### Hosted on the Kvesto server

The server serves each survey as a page at `/s/{id}` (with `?lang=`, `?layout=question`, `?theme=` and declared
hidden fields as URL parameters), and an embed script for any website:

```html
<div data-kvesto-survey="customer-feedback"></div>                                <!-- inline, sizes itself -->
<div data-kvesto-survey="customer-feedback" data-mode="popup" data-label="Feedback"></div>  <!-- a button -->
<div data-kvesto-survey="customer-feedback" data-mode="slide-in"></div>          <!-- a corner panel -->
<script src="https://example.com/api/s/embed.js" async></script>
```

The page runs with a strict Content Security Policy and no inline script; the frame only ever tells the page around
it its height and that it is done, never the answers, and the embed script only listens to frames it made on the
server's origin. `window.KvestoEmbed.inline(el, id)`, `.popup(id)` and `.slideIn(id)` do the same from script, and
the editor's Theme tab shows the snippets when you pass it `publicUrl`. The frame may ask for the location, the
camera and the microphone (location and recording questions need them, and the browser still asks the respondent);
`data-allow="geolocation"` narrows that, and `data-allow=""` gives the frame none.

### With the core in your own code

```ts
import { mountSurvey } from "@kvesto/core";
import "@kvesto/core/styles.css"; // optional default theme

// 1. No backend: handle the answers yourself.
mountSurvey(document.getElementById("survey")!, {
  survey: mySurvey, // survey JSON object
  onComplete: ({ response }) => console.log(response.answers),
});

// 2. With the Kvesto server (or anything implementing the same REST contract).
import { httpStorage, loadSurvey, renderSurvey } from "@kvesto/core";
const storage = httpStorage({ baseUrl: "https://example.com/api" });
renderSurvey(el, await loadSurvey("customer-feedback", { storage }));
```

`SurveyModel` is DOM-free and its `subscribe` follows the Svelte store contract, so you can drive your own UI in
React, Vue or Svelte instead of using the bundled renderer.

### In plain HTML or any framework: `<kvesto-survey>`

```html
<script type="module">
  import { defineSurveyElement } from "https://cdn.jsdelivr.net/npm/kvesto/dist/index.js";
  defineSurveyElement();
</script>
<kvesto-survey api="https://example.com/api" survey-id="customer-feedback" locale="de" theme="auto"></kvesto-survey>
```

The element also takes the survey as an inline `<script type="application/json">` child or as its `survey`
property, any other option as its `options` property, and fires `kvesto-complete` and `kvesto-change` events. It
renders into its own children, so your stylesheets apply.

### React

```sh
npm install @kvesto/react @kvesto/core react
```

```tsx
import { Survey, useSurvey } from "@kvesto/react";
import "@kvesto/core/styles.css";

// The bundled renderer, in a component. Every createSurvey and render option is a prop.
export function Feedback() {
  return <Survey survey={survey} theme="auto" onComplete={({ response }) => save(response)} />;
}

// Or your own UI on the headless model, re-rendering as answers change.
export function Custom() {
  const { model, state } = useSurvey({ survey });
  return (
    <form onSubmit={(e) => (e.preventDefault(), model.complete())}>
      {state.questions.map((q) => (
        <label key={q.id}>
          {String(q.title)}
          <input value={String(state.answers[q.id] ?? "")} onChange={(e) => model.setValue(q.id, e.target.value)} />
        </label>
      ))}
    </form>
  );
}
```

Pass a stable `survey` object: a new one rebuilds the survey.

### Vue

```sh
npm install @kvesto/vue @kvesto/core vue
```

```vue
<script setup lang="ts">
import { Survey, useSurvey } from "@kvesto/vue";
import "@kvesto/core/styles.css";

// Or a custom UI: `state` is a shallow ref that updates on every change.
const { model, state } = useSurvey({ survey });
</script>

<template>
  <Survey :survey="survey" :options="{ locale: 'de' }" :render="{ theme: 'auto' }" @complete="save" />
</template>
```

`options` takes any `createSurvey` option and `render` any render option.

### Svelte

```sh
npm install @kvesto/svelte @kvesto/core svelte
```

```svelte
<script lang="ts">
  import { survey, surveyStore } from "@kvesto/svelte";
  import "@kvesto/core/styles.css";

  // Or a custom UI: `$store` is the survey's state, `store.model` the headless model.
  const store = surveyStore({ survey: definition });
</script>

<div use:survey={{ survey: definition, render: { theme: "auto" }, oncomplete: save }}></div>
```

The action and the store are plain functions, so they work in Svelte 4 and 5.

### Tailwind and shadcn/ui

Instead of `@kvesto/core/styles.css`, the form can be styled with Tailwind utilities or shadcn/ui's tokens. The
`classes` render option adds classes to the renderer's `kv-` elements, and `@kvesto/ui-kits` has a map for each:

```sh
npm install @kvesto/ui-kits
```

```ts
import { shadcnKit } from "@kvesto/ui-kits"; // or tailwindKit
mountSurvey(el, { survey, classes: shadcnKit });
```

Tailwind only builds classes it finds in your sources, so add `@source "../node_modules/@kvesto/ui-kits/dist";` to your
CSS (Tailwind v4). `extendKit(shadcnKit, { "kv-title": "text-4xl" })` changes single entries, and a key that isn't a
class name is a CSS selector (the kits use them for inputs, which have no class).

## Architecture

```
@kvesto/schema   Zod schemas for the versioned survey JSON (shared by core, server and the OpenAPI spec)
      │
@kvesto/core     createSurvey({ survey, storage? }), validation, paging, DOM renderer
      │          no backend and no framework required
      │
      ├── memoryStorage()          in-memory (tests, previews)
      ├── localStorageStorage()    responses stay in the browser
      └── httpStorage({ baseUrl }) ──REST + OpenAPI──▶ @kvesto/server (Hono + Drizzle, SQLite by default)

@kvesto/editor, @kvesto/dashboard (Svelte components) use the core with whichever adapter is configured.
```

| Package | What it is |
| --- | --- |
| `kvesto` | One install that re-exports the core, plus a `<script>` bundle (`window.Kvesto`). |
| `@kvesto/schema` | The survey JSON format (`schemaVersion: 1`) as Zod schemas, plus `migrateSurvey` for format upgrades. |
| `@kvesto/core` | `createSurvey`, validation, paging, a plain-DOM renderer, `summarizeResponses`, and the `SurveyStorage` interface with three adapters. |
| `@kvesto/server` | REST API built with Hono, `@hono/zod-openapi` and Drizzle ORM on SQLite. Interactive docs at `/docs`. |
| `@kvesto/editor` | The embeddable survey editor as a Svelte 5 component and a standalone bundle. |
| `@kvesto/dashboard` | The embeddable results dashboard as Svelte 5 components and a standalone bundle. |
| `@kvesto/export` | Excel export of responses, with no dependencies. |
| `@kvesto/react` | A `useSurvey` hook and a `<Survey>` component. |
| `@kvesto/vue` | A `useSurvey` composable and a `<Survey>` component. |
| `@kvesto/svelte` | A `survey` action and a `surveyStore` store. |
| `@kvesto/ui-kits` | Class maps that style the form with Tailwind or shadcn/ui, through the `classes` render option. |
| `@kvesto/payments` | A payment question: the server makes the checkout, and only the provider's signed webhook marks it paid. |
| `@kvesto/scheduling` | A booking question that embeds Calendly and stores the booking id, checked on the server. |

## Storage is configuration

The core never talks to a server on its own. It accepts any object that implements `SurveyStorage`:

```ts
interface SurveyStorage {
  loadSurvey(id: string): Promise<Survey | null>;
  saveSurvey(survey: Survey): Promise<Survey>;
  saveResponse(surveyId: string, response: ResponseInput): Promise<SurveyResponse>;
  listSurveys?(): Promise<SurveySummary[]>;          // editor and dashboard
  listResponses?(surveyId: string): Promise<SurveyResponse[]>;
  deleteSurvey?(id: string): Promise<void>;
}
```

Bundled adapters: `memoryStorage()`, `localStorageStorage()`, and `httpStorage({ baseUrl })` for the Kvesto server
(or any backend that speaks the same OpenAPI contract). Pass no storage at all and you get the response in `onComplete`.

## Next steps

- [Survey JSON](survey-json.md): question types, logic, expressions, languages, quizzes and the rest of the format.
- [Format reference](format.md): every question type with its required fields and a minimal example, the condition
  shapes and the mistakes to avoid. Generated from the schema.
- [Editor](../../packages/editor/README.md) and [dashboard](../../packages/dashboard/README.md): build surveys
  visually and explore the results, embedded in your own app.
- [Server](server.md): the REST API, hosting and security.
- [Accessibility](../../ACCESSIBILITY.md): the keyboard map and the WCAG conformance report.
