# kvesto

Open source, MIT-licensed surveys. Define a survey as JSON and render it anywhere with a small, framework-free core.

This package is the one-install entry point: it re-exports everything from [`@kvesto/core`](https://www.npmjs.com/package/@kvesto/core)
(which includes the [`@kvesto/schema`](https://www.npmjs.com/package/@kvesto/schema) survey format) and ships a ready-made
`<script>` bundle.

## Install

```sh
npm install kvesto
```

```ts
import { mountSurvey } from "kvesto";
import "kvesto/styles.css"; // optional default theme

mountSurvey(document.getElementById("survey")!, {
  survey: mySurvey, // survey JSON object
  onComplete: ({ response }) => console.log(response.answers),
});
```

## Without a build step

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

The bundle exposes the whole core API as `window.Kvesto`, including the storage adapters
(`memoryStorage`, `localStorageStorage`, `httpStorage`).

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

## Related packages

| Package | |
| --- | --- |
| [`@kvesto/core`](https://www.npmjs.com/package/@kvesto/core) | The survey runtime, renderer and storage adapters (what this package re-exports) |
| [`@kvesto/schema`](https://www.npmjs.com/package/@kvesto/schema) | The versioned survey JSON format as Zod schemas |
| [`@kvesto/server`](https://www.npmjs.com/package/@kvesto/server) | Optional REST API (Hono + Drizzle, SQLite by default) with OpenAPI docs |

Full documentation: https://pavlovt.github.io/kvesto/

## License

MIT
