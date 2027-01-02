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
  // what link previews and search engines read: the page's own name, a picture, and Schema.org data
  const siteUrl = "https://pavlovt.github.io/kvesto/";
  const cover = "https://pavlovt.github.io/covers/kvesto.png?v=1";
  const author = {
    "@type": "Person",
    "@id": "https://pavlovt.github.io/#author",
    name: "Todor Pavlov",
    url: "https://pavlovt.github.io/",
  };
  let pageName = $derived<string | undefined>((page.data as { slug?: string; title?: string }).slug ? (page.data as { title?: string }).title : undefined);
  let headTitle = $derived(pageName ? `${pageName} · Kvesto` : "Kvesto: open source survey library for JavaScript · Getting started");
  let structured = $derived.by(() => {
    const crumbs = [
      { "@type": "ListItem", position: 1, name: "Home", item: "https://pavlovt.github.io/" },
      { "@type": "ListItem", position: 2, name: "Kvesto", item: siteUrl },
    ];
    if (pageName) crumbs.push({ "@type": "ListItem", position: 3, name: pageName, item: canonical });
    const about = pageName
      ? {
          "@type": "TechArticle",
          headline: pageName,
          description,
          url: canonical,
          inLanguage: "en",
          isPartOf: { "@type": "WebSite", name: "Kvesto", url: siteUrl },
          author,
        }
      : {
          "@type": "SoftwareSourceCode",
          name: "Kvesto",
          description,
          url: siteUrl,
          codeRepository: "https://github.com/pavlovt/kvesto",
          programmingLanguage: "TypeScript",
          license: "https://opensource.org/licenses/MIT",
          image: cover,
          author,
        };
    const data = { "@context": "https://schema.org", "@graph": [{ "@type": "BreadcrumbList", itemListElement: crumbs }, about] };
    // a "<" in a title must not end the element
    return `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, "\\u003c")}</` + "script>";
  });
</script>

<template lang="braceml">
  svelte:head {
    link rel=icon href="{base}/favicon.svg"
    link rel=canonical href={canonical}
    meta name=description content={description}
    meta property="og:type" content={pageName ? "article" : "website"}
    meta property="og:site_name" content="Kvesto"
    meta property="og:title" content={headTitle}
    meta property="og:description" content={description}
    meta property="og:url" content={canonical}
    meta property="og:image" content={cover}
    meta property="og:image:width" content=300
    meta property="og:image:height" content=450
    meta property="og:image:alt" content="Kvesto cover"
    meta name="twitter:card" content=summary
    @html structured
  }

  @render children()
</template>
