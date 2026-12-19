import { base } from "$app/paths";
import { llmsTxt } from "$lib/llms";
import { describe, pages, site } from "$lib/pages";

export const prerender = true;
// the file is llms.txt, not llms.txt/index.html
export const trailingSlash = "never";

export const GET = () => new Response(llmsTxt(pages, describe, `${site}${base}`), { headers: { "content-type": "text/plain; charset=utf-8" } });
