import { error } from "@sveltejs/kit";
import { base } from "$app/paths";
import { describe, pages, render } from "$lib/pages";
import { highlight } from "$lib/server/highlight";
import type { EntryGenerator, PageServerLoad } from "./$types";

export const entries: EntryGenerator = () => pages.filter((p) => p.slug).map((p) => ({ slug: p.slug }));

export const load: PageServerLoad = ({ params }) => {
  const page = pages.find((p) => p.slug === (params.slug ?? ""));
  if (!page) error(404, "Page not found");
  return { slug: page.slug, title: page.title, file: page.file, description: page.slug ? describe(page) : undefined, ...render(page, base, highlight) };
};
