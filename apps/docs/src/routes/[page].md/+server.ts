import { error } from "@sveltejs/kit";
import { rawPage } from "$lib/llms";
import { pages } from "$lib/pages";
import type { EntryGenerator, RequestHandler } from "./$types";

export const prerender = true;
// the file is format.md, not format.md/index.html
export const trailingSlash = "never";

export const entries: EntryGenerator = () => pages.map((p) => ({ page: p.slug || "index" }));

/** Every page as the Markdown it is written in, at its URL plus `.md` (the home page is `index.md`). */
export const GET: RequestHandler = ({ params }) => {
  const source = rawPage(pages, params.page);
  if (source === null) error(404, "Page not found");
  return new Response(source, { headers: { "content-type": "text/markdown; charset=utf-8" } });
};
