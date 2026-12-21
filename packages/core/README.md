# @kvesto/core

Framework-agnostic survey runtime for [Kvesto](https://github.com/pavlovt/kvesto): reads survey JSON, validates
answers, evaluates conditional logic, renders the survey with plain DOM, and saves responses through a pluggable
storage adapter. No backend and no UI framework required.

```sh
npm install @kvesto/core
```

```ts
import { mountSurvey, httpStorage, loadSurvey, renderSurvey } from "@kvesto/core";
import "@kvesto/core/styles.css"; // optional default theme

// No backend: handle the answers yourself.
mountSurvey(document.getElementById("survey")!, {
  survey: mySurvey,
  onComplete: ({ response }) => console.log(response.answers),
});

// With the Kvesto server, or any backend that speaks the same REST contract.
const storage = httpStorage({ baseUrl: "https://example.com/api" });
renderSurvey(el, await loadSurvey("customer-feedback", { storage }));
```

Storage is configuration: pass any object that implements `SurveyStorage`, or one of the bundled adapters
`memoryStorage()`, `localStorageStorage()` and `httpStorage({ baseUrl })`.

For devices that go offline, wrap a storage in `offlineQueue(httpStorage({ baseUrl }))`: responses that can't be sent
wait in IndexedDB and are sent once when the connection returns (the server stores a response once per
`meta.idempotencyKey`). `offlineQueue(storage, { maxAgeMs })` drops queued responses (reported to `onFailed`) and cached
surveys older than that (default: no maximum), and `queue.clear()` removes every queued response, for "forget this
device". `mountSurvey(el, { survey, storage, mode: "kiosk" })` is the mode for a shared device: it
starts over after each response and after `kiosk.idleSeconds` without use.

Location questions use a map you provide (`mapAdapter`, see `MapAdapter`); without one they still take the device's
position for a point. `scanBarcode` replaces the browser's BarcodeDetector for barcode questions, and
`maxImageWidth` on a file question shrinks photos before upload, and the server refuses a PNG, JPEG, GIF, WebP
or BMP that is still wider.

Recording questions (`"type": "recording"`) record audio or video with the browser's `MediaRecorder`, stop at
`maxDuration`, and upload the result through `uploadFile` like any file, so its size and type rules apply (and the
server checks the length where the container states it). The
`recorder` render option replaces `getUserMedia` and `MediaRecorder` (a native app's recorder, or a test's).

Collaborative editing (used by `@kvesto/editor`): `diffSurvey(before, after)` describes an edit as operations by
page and element id (`SurveyOp`), and `applyOps(survey, ops)` applies them to a copy, also on a survey that has
changed since: an operation on something that is gone is skipped, never an error. `liveSync({ baseUrl, surveyId })`
is the `SyncAdapter` that sends them to the server (`POST /surveys/{id}/live`) and receives every editor's changes in
order from the event stream at the same URL. Load the survey to edit with `httpStorage(...).loadDraft(id)` (the draft,
where `loadSurvey` gives the published version): a `liveSync` for the same `baseUrl` and survey then starts right after
the last change that draft holds (the server's `X-Kvesto-Live-Seq`, `<epoch>:<seq>`), so no change made in between is
missed or applied twice. A `since` given to `liveSync` wins. The epoch changes when the server restarts, so a
reconnecting stream from before then gets a reset (reload the draft) instead of silently missing changes. `httpStorage` also has the `CommentStorage` methods for comments on
elements (`listComments`, `addComment`, `updateComment`, `removeComment`).

`SurveyModel` (from `createSurvey`) is DOM-free and its `subscribe` follows the Svelte store contract, so you can
drive your own UI in React, Vue or Svelte instead of using the bundled renderer.

`@kvesto/core/runner` is a respondent-only entry: the same runtime, renderer and storage adapters without the analytics
and authoring code (summaries, tables, export, lint, templates, diff, collaboration), the survey JSON Schema and `z`,
and with English as the only language. Add the other packs with `addLocalePack`: each one is a default export at
`@kvesto/core/locales/<l>` (`bg`, `de`, `fr`, `es`, `it`, `pt`, `nl`, `pl`, `ru`, `zh`, `ja`). The root entry
registers all of them for you.

This package re-exports [`@kvesto/schema`](https://www.npmjs.com/package/@kvesto/schema). For a single install with a
`<script>` bundle, use [`kvesto`](https://www.npmjs.com/package/kvesto).

See the [documentation](https://pavlovt.github.io/kvesto/survey-json/) for the survey JSON format, question types and logic.

## License

MIT
