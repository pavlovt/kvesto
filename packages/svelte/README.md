# @kvesto/svelte

Svelte bindings for [Kvesto](https://github.com/pavlovt/kvesto), the open source survey library. They are plain
functions (an action and a store), so they work in Svelte 4 and 5 with no build step.

```sh
npm install @kvesto/svelte @kvesto/core svelte
```

```svelte
<script lang="ts">
  import { survey, surveyStore } from "@kvesto/svelte";
  import "@kvesto/core/styles.css";

  let { definition } = $props();
  const save = (result) => fetch("/answers", { method: "POST", body: JSON.stringify(result) });

  // Or a custom UI: `$store` is the survey's state, `store.model` the headless model.
  const store = surveyStore({ survey: definition });
</script>

<div use:survey={{ survey: definition, options: { locale: "de" }, render: { theme: "auto" }, oncomplete: save }}></div>

<p>Page {$store.pageIndex + 1}</p>
```

`options` takes any `createSurvey` option and `render` any render option, including `classes` for a UI kit from
[`@kvesto/ui-kits`](../ui-kits). Call `store.destroy()` in `onDestroy` when you made a store yourself. MIT licensed.
