// The docs pages are prerendered, so this runs at build time only: the browser gets coloured HTML and none of
// Shiki. A language used in the pages that is missing here stops the build.
import { createHighlighter } from "shiki";

const highlighter = await createHighlighter({
  themes: ["github-light", "github-dark"],
  langs: ["html", "js", "json", "powershell", "shellscript", "svelte", "ts", "tsx", "vue"],
});

/**
 * Code as a `<pre>` block with highlighted tokens. Each token carries a colour for each theme as CSS variables, and
 * the page's classes pick one. Without a language it is plain text.
 */
export function highlight(code: string, lang = "text"): string {
  return highlighter.codeToHtml(code, {
    lang,
    themes: { light: "github-light", dark: "github-dark" },
    defaultColor: false,
  });
}
