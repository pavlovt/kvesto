import { base } from "$app/paths";
import { llmsFull } from "$lib/llms";
import { pages, site } from "$lib/pages";

export const prerender = true;
export const trailingSlash = "never";

export const GET = () => new Response(llmsFull(pages, `${site}${base}`), { headers: { "content-type": "text/plain; charset=utf-8" } });
