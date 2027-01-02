<script lang="ts">
  import { base } from "$app/paths";
  import SiteDocs from "$lib/components/SiteDocs.svelte";
  import { pages, repo } from "$lib/pages";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();

  // the first page is where a search lands, so its title says what Kvesto is
  let title = $derived(
    data.slug ? `${data.title} · Kvesto` : "Kvesto: open source survey library for JavaScript · Getting started",
  );

  const href = (slug: string) => `${base}/${slug ? `${slug}/` : ""}`;

  let groups = $derived([
    {
      title: "Documentation",
      turns: true,
      links: pages.map((p) => ({ href: href(p.slug), label: p.title, current: p.slug === data.slug })),
    },
    {
      title: "Kvesto",
      search: false,
      // the editor demo is a separate app, deployed next to the docs
      links: [
        { href: `${base}/demo/`, label: "Editor demo" },
        { href: repo, label: "GitHub" },
      ],
    },
  ]);

  function toggleTheme() {
    const dark = document.documentElement.classList.toggle("dark");
    try {
      localStorage.setItem("kvesto-docs-theme", dark ? "dark" : "light");
    } catch {}
  }
</script>

<template lang="braceml">
  svelte:head {
    title '{title}'
    link rel=alternate type="text/markdown" href={data.markdown}
    link rel=describedby type="text/plain" href={data.llms} title="llms.txt"
  }

  SiteDocs project=kvesto name=Kvesto groups={groups} themeLabel="Toggle dark mode" onToggle={toggleTheme} {
    @html data.html
    p class=small {
      a href="{repo}/edit/main/{data.file}" 'Edit this page on GitHub'
    }
  }
</template>
