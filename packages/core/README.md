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
`meta.idempotencyKey`). `mountSurvey(el, { survey, storage, mode: "kiosk" })` is the mode for a shared device: it
starts over after each response and after `kiosk.idleSeconds` without use.

Location questions use a map you provide (`mapAdapter`, see `MapAdapter`); without one they still take the device's
position for a point. `scanBarcode` replaces the browser's BarcodeDetector for barcode questions, and
`maxImageWidth` on a file question shrinks photos before upload.

Recording questions (`"type": "recording"`) record audio or video with the browser's `MediaRecorder`, stop at
`maxDuration`, and upload the result through `uploadFile` like any file, so its size and type rules apply. The
`recorder` render option replaces `getUserMedia` and `MediaRecorder` (a native app's recorder, or a test's).

`SurveyModel` (from `createSurvey`) is DOM-free and its `subscribe` follows the Svelte store contract, so you can
drive your own UI in React, Vue or Svelte instead of using the bundled renderer.

This package re-exports [`@kvesto/schema`](https://www.npmjs.com/package/@kvesto/schema). For a single install with a
`<script>` bundle, use [`kvesto`](https://www.npmjs.com/package/kvesto).

See the [documentation](https://pavlovt.github.io/kvesto/survey-json/) for the survey JSON format, question types and logic.

## License

MIT
