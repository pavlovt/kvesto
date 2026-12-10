import { base } from "$app/paths";
import { pages } from "$lib/pages";

export const prerender = true;
// the file is sitemap.xml, not sitemap.xml/index.html
export const trailingSlash = "never";

export const GET = () => {
  const urls = ["/", ...pages.filter((p) => p.slug).map((p) => `/${p.slug}/`)];
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((path) => `  <url><loc>https://pavlovt.github.io${base}${path}</loc></url>`).join("\n")}
</urlset>
`;
  return new Response(body, { headers: { "content-type": "application/xml" } });
};
