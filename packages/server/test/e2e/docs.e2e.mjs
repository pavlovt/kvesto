// The documentation site (apps/docs, built with `pnpm build`) served as static files, in a real browser: every page of
// the navigation opens without leaving the app, the contents list scrolls to its heading, the dark mode is kept across
// a reload, a phone has no sideways scroll, and a made-up address gives a not-found page.
// Run with `pnpm test:e2e` after `pnpm build`.
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as playwright from "playwright";
import { noPageErrors, watched } from "../../../../scripts/e2e-watch.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "apps", "docs", "build");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json", ".xml": "application/xml" };
let server;
let base;
let browser;

before(async () => {
  assert.ok(existsSync(join(root, "index.html")), "apps/docs/build is missing: run `pnpm build` first");
  server = createServer((req, res) => {
    let file = join(root, decodeURIComponent(req.url.split("?")[0]));
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
    // What a static host does: the 404 page for an address it has no file for.
    if (!existsSync(file)) return res.writeHead(404, { "content-type": "text/html" }).end(readFileSync(join(root, "404.html")));
    res.writeHead(200, { "content-type": types[file.slice(file.lastIndexOf("."))] ?? "application/octet-stream" }).end(readFileSync(file));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = watched(await playwright[process.env.KVESTO_E2E_BROWSER ?? "chromium"].launch());
});

afterEach(noPageErrors);

after(async () => {
  await browser?.close();
  server?.close();
});

/** The pages in the navigation: their names and where they go. */
const pagesOf = (page) =>
  page.locator("nav[aria-label='Documentation'] > ul > li > a").evaluateAll((links) => {
    // The navigation is in the page twice (a menu for a phone and the sidebar): one entry per address.
    const seen = new Map(links.map((a) => [a.getAttribute("href"), a.textContent.trim()]));
    return [...seen].map(([href, name]) => ({ name, href }));
  });

test("every page in the navigation opens inside the app, with its own heading and title", async () => {
  const page = await browser.newPage();
  await page.goto(base);
  await page.getByRole("heading", { level: 1, name: "Getting started" }).waitFor();
  const pages = await pagesOf(page);
  assert.ok(pages.length >= 6, JSON.stringify(pages));
  await page.evaluate(() => (window.sameDocument = true));
  const titles = new Set();
  for (const entry of pages) {
    await page.getByRole("navigation", { name: "Documentation" }).getByRole("link", { name: entry.name, exact: true }).first().click();
    await page.waitForURL((url) => url.pathname === entry.href || url.pathname === `${entry.href}/`.replace("//", "/"));
    await page.getByRole("heading", { level: 1 }).first().waitFor();
    titles.add(await page.title());
    assert.match(await page.title(), / · Kvesto$/);
    assert.ok(await page.evaluate(() => window.sameDocument === true), `${entry.name}: the page was loaded again instead of swapped`);
  }
  assert.equal(titles.size, pages.length, "each page has a title of its own");
  await page.close();
});

test("the contents list scrolls to a heading and the address names it", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 700 } });
  await page.goto(base);
  const link = page.getByRole("navigation", { name: "Documentation" }).getByRole("link", { name: "Install", exact: true });
  await link.click();
  await page.waitForURL(/#install$/);
  const top = await page.locator("#install").evaluate((h) => h.getBoundingClientRect().top);
  assert.ok(top >= -2 && top < 400, `the heading is in view: ${top}`);
  await page.close();
});

test("the dark mode is a button, is kept across a reload and changes what the page looks like", async () => {
  const page = await browser.newPage({ colorScheme: "light" });
  await page.goto(base);
  const dark = () => page.evaluate(() => document.documentElement.classList.contains("dark"));
  const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  assert.equal(await dark(), false);
  const lightBackground = await background();
  await page.getByRole("button", { name: "Toggle dark mode" }).click();
  assert.equal(await dark(), true);
  assert.notEqual(await background(), lightBackground);
  await page.reload();
  assert.equal(await dark(), true, "kept across a reload");
  await page.getByRole("button", { name: "Toggle dark mode" }).click();
  await page.reload();
  assert.equal(await dark(), false);
  await page.close();
});

test("on a phone no page scrolls sideways", async () => {
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  await page.goto(base);
  const pages = await pagesOf(page);
  // The navigation's links are relative to the page they are read on (the home page), so they are made whole from it.
  for (const entry of [{ href: "/" }, ...pages]) {
    await page.goto(new URL(entry.href, `${base}/`).href);
    await page.getByRole("heading", { level: 1 }).first().waitFor();
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(over <= 0, `${entry.href} is ${over}px too wide`);
  }
  await page.close();
});

test("a made-up address gives the not-found page, and the sitemap lists the pages", async () => {
  const page = await browser.newPage();
  const response = await page.goto(`${base}/no-such-page`);
  assert.equal(response.status(), 404);
  await page.getByRole("heading", { name: "404" }).waitFor();
  const sitemap = await (await fetch(`${base}/sitemap.xml`)).text();
  await page.goto(base);
  for (const entry of await pagesOf(page)) assert.match(sitemap, new RegExp(`<loc>[^<]*${entry.href.replace(/\//g, "\\/")}`), `${entry.href} is in the sitemap`);
  await page.close();
});
