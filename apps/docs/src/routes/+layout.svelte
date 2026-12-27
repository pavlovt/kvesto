<script lang="ts">
  import { base } from "$app/paths";
  import { page } from "$app/state";
  import "../app.css";

  let { children } = $props();

  // a page describes itself with `description` in its load data
  let description = $derived(
    (page.data as { description?: string }).description ??
      "Kvesto documentation: open source surveys from JSON, with an editor, a dashboard and a REST server.",
  );
  let canonical = $derived(`https://pavlovt.github.io${page.url.pathname}`);
</script>

<template lang="braceml">
  svelte:head {
    link rel=icon href="{base}/favicon.svg"
    link rel=canonical href={canonical}
    meta name=description content={description}
  }

  @render children()
</template>
