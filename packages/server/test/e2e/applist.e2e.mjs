// The survey list of /app in a real browser: what each survey's version is, the search box, deleting with a question
// first, and the language chosen in the bar (the editor and the dashboard follow it). Run with `pnpm test:e2e` after
// `pnpm build`.
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { serve } from "@hono/node-server";
import * as playwright from "playwright";
import { noPageErrors, watched } from "../../../../scripts/e2e-watch.mjs";
import { createApp, createSqliteDb, drizzleRepository, openAccess } from "../../dist/index.js";

let api;
let browser;
let base;
let app;

const one = (id, title) => ({ schemaVersion: 1, id, title, pages: [{ id: "p", elements: [{ id: "q", type: "text", title: "Anything?" }] }] });

before(async () => {
  app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess, app: true });
  for (const [id, title] of [["tea", "Tea survey"], ["coffee", "Coffee survey"], ["juice", "Juice survey"]]) {
    await app.request("/surveys", { method: "POST", body: JSON.stringify(one(id, title)), headers: { "content-type": "application/json" } });
  }
  api = await new Promise((resolve) => {
    const s = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, () => resolve(s));
  });
  base = `http://127.0.0.1:${api.address().port}`;
  browser = watched(await playwright[process.env.KVESTO_E2E_BROWSER ?? "chromium"].launch());
});

afterEach(noPageErrors);

after(async () => {
  await browser?.close();
  api?.close();
});

const rowOf = (page, title) => page.getByRole("row", { name: new RegExp(title) });

test("the list says which survey was published, which has changes not published yet, and which is a draft only", async () => {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  await page.goto(`${base}/app`);
  await rowOf(page, "Tea survey").getByText("Draft only").waitFor();
  page.once("dialog", (dialog) => dialog.accept());
  const published = page.waitForResponse((r) => r.url().endsWith("/surveys/tea/publish"));
  await rowOf(page, "Tea survey").getByRole("button", { name: "Publish" }).click();
  await published;
  await page.reload();
  await rowOf(page, "Tea survey").getByText("Version 1", { exact: true }).waitFor();
  assert.equal(await rowOf(page, "Coffee survey").getByText("Draft only").count(), 1);

  // A draft saved after the publication has changes the respondents do not see.
  await new Promise((resolve) => setTimeout(resolve, 20));
  await app.request("/surveys/tea", { method: "PUT", body: JSON.stringify(one("tea", "Tea survey, new")), headers: { "content-type": "application/json" } });
  await page.reload();
  await rowOf(page, "Tea survey, new").getByText("Version 1, changes not published").waitFor();
  await page.close();
});

test("the search box narrows the list by title or address and says when nothing matches", async () => {
  const page = await browser.newPage();
  await page.goto(`${base}/app`);
  const search = page.getByRole("searchbox", { name: "Search surveys" });
  await search.fill("coff");
  await rowOf(page, "Coffee survey").waitFor({ state: "visible" });
  assert.equal(await rowOf(page, "Juice survey").isVisible(), false);
  await search.fill("juice");
  assert.equal(await rowOf(page, "Juice survey").isVisible(), true);
  assert.equal(await rowOf(page, "Coffee survey").isVisible(), false);
  await search.fill("nothing like this");
  await page.getByText("No survey matches.").waitFor();
  await search.fill("");
  assert.equal(await rowOf(page, "Coffee survey").isVisible(), true);
  await page.close();
});

test("deleting asks first, keeps the survey when the answer is no and removes it with its responses when yes", async () => {
  await app.request("/surveys", { method: "POST", body: JSON.stringify(one("doomed", "Doomed survey")), headers: { "content-type": "application/json" } });
  await app.request("/surveys/doomed/responses", { method: "POST", body: JSON.stringify({ answers: { q: "x" } }), headers: { "content-type": "application/json" } });
  const page = await browser.newPage();
  await page.goto(`${base}/app`);
  const asked = [];
  page.once("dialog", (dialog) => { asked.push(dialog.message()); dialog.dismiss(); });
  await rowOf(page, "Doomed survey").getByRole("button", { name: "Delete" }).click();
  await page.waitForTimeout(300);
  assert.match(asked[0], /Doomed survey.*all its responses.*cannot be undone/);
  assert.equal((await app.request("/surveys/doomed")).status, 200);
  assert.equal(await rowOf(page, "Doomed survey").count(), 1);

  page.once("dialog", (dialog) => dialog.accept());
  await rowOf(page, "Doomed survey").getByRole("button", { name: "Delete" }).click();
  await rowOf(page, "Doomed survey").waitFor({ state: "detached" });
  assert.equal((await app.request("/surveys/doomed")).status, 404);
  await page.close();
});

test("the language chosen in the bar is kept, and the list, the editor and the dashboard follow it", async () => {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await context.newPage();
  await page.goto(`${base}/app`);
  assert.equal(await page.evaluate(() => document.documentElement.lang), "en");
  await page.getByRole("combobox", { name: "Language" }).selectOption("de");
  await page.getByRole("button", { name: "Neue Umfrage" }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.lang), "de");
  await page.getByRole("searchbox", { name: "Umfragen suchen" }).waitFor();
  await rowOf(page, "Coffee survey").getByRole("button", { name: "Bearbeiten" }).click();
  await page.getByRole("tab", { name: "Entwurf" }).waitFor();
  await page.getByRole("button", { name: "Zurück zu den Umfragen" }).click();
  await rowOf(page, "Coffee survey").getByRole("button", { name: "Ergebnisse" }).click();
  await page.getByText("Antworten").first().waitFor();

  // Kept in this browser: a new page opens in German, and English can be chosen again.
  const again = await context.newPage();
  await again.goto(`${base}/app`);
  await again.getByRole("button", { name: "Neue Umfrage" }).waitFor();
  await again.getByRole("combobox", { name: "Sprache" }).selectOption("en");
  await again.getByRole("button", { name: "New survey" }).waitFor();
  await context.close();
});
