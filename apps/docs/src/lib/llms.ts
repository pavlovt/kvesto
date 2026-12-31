// The docs as plain text for models (https://llmstxt.org): an index, every page in one file, and each page as raw
// Markdown. Pure functions on the page list, so a test can run them without the Vite-only imports of pages.ts.
import type { Page } from "./pages";

/** The format reference comes first: it is what a model writing a survey needs most. */
function ordered(pages: Page[]): Page[] {
  return [...pages.filter((p) => p.slug === "format"), ...pages.filter((p) => p.slug !== "format")];
}

/** `slug` of a page in a URL: the home page is `index`. */
const slugOf = (page: Page) => page.slug || "index";

/** The URL of a page's raw Markdown. `site` is the site's origin and base path, without a trailing slash. */
export const markdownUrl = (page: Page, site: string) => `${site}/${slugOf(page)}.md`;

/** `/llms.txt`: a title, a summary, the size of llms-full.txt and a line for each page. */
export function llmsTxt(pages: Page[], describe: (page: Page) => string, site: string): string {
  const size = Math.round(new TextEncoder().encode(llmsFull(pages, site)).length / 1024);
  const lines = [
    "# Kvesto",
    "",
    "> Kvesto is a survey toolkit: a JSON survey format, a form renderer, an editor, a results dashboard and a REST server. Surveys are plain JSON documents; start with the format reference.",
    "",
    `Everything in one file: ${site}/llms-full.txt (${size} KB)`,
    "",
    "## Docs",
    "",
    ...ordered(pages).map((p) => `- [${p.title}](${markdownUrl(p, site)}): ${describe(p)}`),
  ];
  return lines.join("\n") + "\n";
}

/** `/llms-full.txt`: every page, one after the other, each with the URL of its own Markdown. */
export function llmsFull(pages: Page[], site: string): string {
  const parts = ordered(pages).map((p) => `<!-- ${markdownUrl(p, site)} -->\n\n${p.source.trim()}`);
  return "# Kvesto documentation\n\n" + parts.join("\n\n---\n\n") + "\n";
}

/** The Markdown of the page with this slug (`index` for the home page), or null when there is none. */
export function rawPage(pages: Page[], slug: string): string | null {
  return pages.find((p) => slugOf(p) === slug)?.source ?? null;
}
