// The hosted page opened once, then used with no connection: it loads from the service worker's cache, a response
// filled in offline is sent exactly once when the connection returns, and kiosk mode starts over after completion.
// Run with `pnpm test:e2e` after `pnpm build`. Needs Playwright's Chromium.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { serve } from "@hono/node-server";
import * as playwright from "playwright";
import { createApp, createSqliteDb, drizzleRepository, openAccess } from "../../dist/index.js";

const survey = {
  schemaVersion: 1,
  id: "offline",
  title: "Offline",
  pages: [{ id: "p", elements: [{ id: "name", type: "text", title: "Your name", required: true }] }],
};

let api;
let browser;
let base;
let app;

before(async () => {
  app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess });
  await app.request("/surveys", { method: "POST", body: JSON.stringify(survey), headers: { "content-type": "application/json" } });
  api = await new Promise((resolve) => {
    const s = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, () => resolve(s));
  });
  base = `http://127.0.0.1:${api.address().port}`;
  browser = await playwright[process.env.KVESTO_E2E_BROWSER ?? "chromium"].launch();
});

after(async () => {
  await browser?.close();
  api?.close();
});

const count = async () => (await (await app.request("/surveys/offline/responses")).json()).total;

async function openOnce(context, url) {
  const page = await context.newPage();
  await page.goto(url);
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  // The first load is not controlled by the worker; the reload is, and fills the cache.
  await page.reload();
  await page.getByLabel("Your name").waitFor();
  return page;
}

test("a survey opened once loads without a connection, and an offline response is sent once", async () => {
  const context = await browser.newContext();
  const page = await openOnce(context, `${base}/s/offline`);
  await context.setOffline(true);
  await page.reload();
  await page.getByLabel("Your name").waitFor();
  await page.getByLabel("Your name").fill("Ana");
  await page.getByRole("button", { name: "Submit" }).click();
  await page.getByText("Thank you!").waitFor();
  assert.equal(await count(), 0);
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  for (let i = 0; i < 50 && (await count()) === 0; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(await count(), 1);
  await page.reload();
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(await count(), 1);
  await context.close();
});

test("a survey in another language gets that language's labels, also without a connection", async () => {
  await app.request("/surveys", {
    method: "POST",
    body: JSON.stringify({ ...survey, id: "deutsch", defaultLocale: "en", locales: ["en", "de"] }),
    headers: { "content-type": "application/json" },
  });
  const context = await browser.newContext();
  const page = await openOnce(context, `${base}/s/deutsch?lang=de`);
  await page.getByRole("button", { name: "Absenden" }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.lang), "de");
  await context.setOffline(true);
  await page.reload();
  await page.getByRole("button", { name: "Absenden" }).waitFor();
  // English needs no extra file.
  const english = await context.newPage();
  await context.setOffline(false);
  await english.goto(`${base}/s/deutsch`);
  await english.getByRole("button", { name: "Submit" }).waitFor();
  await context.close();
});

test("kiosk mode starts over with an empty form after a response", async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${base}/s/offline?mode=kiosk`);
  await page.getByLabel("Your name").fill("Bo");
  await page.getByRole("button", { name: "Submit" }).click();
  await page.getByText("Thank you!").waitFor();
  await page.getByLabel("Your name").waitFor({ timeout: 15000 });
  assert.equal(await page.getByLabel("Your name").inputValue(), "");
  await context.close();
});
