// A survey embedded with the embed script in a page on another origin, completed in a real browser.
// Run with `pnpm test:e2e` after `pnpm build` (it uses the built server). Needs Playwright's Chromium.
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { serve } from "@hono/node-server";
import * as playwright from "playwright";
import { noPageErrors, watched } from "../../../../scripts/e2e-watch.mjs";
import { createApp, createSqliteDb, drizzleRepository, openAccess } from "../../dist/index.js";

const survey = {
  schemaVersion: 1,
  id: "embedded",
  title: "Embedded",
  hiddenFields: ["source"],
  pages: [{ id: "p", elements: [{ id: "name", type: "text", title: "Your name", required: true }] }],
};

const located = {
  schemaVersion: 1,
  id: "located",
  title: "Located",
  pages: [{ id: "p", elements: [{ id: "place", type: "location", mode: "point", title: "Where are you?" }] }],
};

const second = {
  schemaVersion: 1,
  id: "second",
  title: "Second",
  pages: [{ id: "p", elements: [{ id: "mood", type: "text", title: "Your mood" }] }],
};

// Host pages that the tests of the other modes add to: path -> [html, headers].
const pages = {};

let api;
let host;
let browser;
let apiBase;
let hostBase;
let app;

before(async () => {
  app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess });
  await app.request("/surveys", { method: "POST", body: JSON.stringify(survey), headers: { "content-type": "application/json" } });
  await app.request("/surveys", { method: "POST", body: JSON.stringify(located), headers: { "content-type": "application/json" } });
  await app.request("/surveys", { method: "POST", body: JSON.stringify(second), headers: { "content-type": "application/json" } });
  await app.request("/surveys", { method: "POST", body: JSON.stringify({ ...survey, id: "german", defaultLocale: "en", locales: ["en", "de"] }), headers: { "content-type": "application/json" } });
  api = await new Promise((resolve) => {
    const s = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, () => resolve(s));
  });
  apiBase = `http://127.0.0.1:${api.address().port}`;
  // The embedding page lives on another origin (another port).
  const page = `<!doctype html><meta charset="utf-8"><body><h1>Host page</h1>
<div data-kvesto-survey="embedded" data-title="Feedback"></div>
<script src="${apiBase}/s/embed.js"></script>`;
  const popup = `<!doctype html><meta charset="utf-8"><body><div data-kvesto-survey="embedded" data-mode="popup" data-label="Give feedback"></div>
<script src="${apiBase}/s/embed.js"></script>`;
  const where = `<!doctype html><meta charset="utf-8"><body><div data-kvesto-survey="located"></div>
<script src="${apiBase}/s/embed.js"></script>`;
  const script = `<script src="${apiBase}/s/embed.js"></script>`;
  const head = '<!doctype html><meta charset="utf-8"><body>';
  pages["/slide"] = [`${head}<button id="host-button" onclick="window.clicked = true">Host button</button><div data-kvesto-survey="embedded" data-mode="slide-in" data-title="Slide"></div>${script}`];
  pages["/two"] = [`${head}<div data-kvesto-survey="embedded" data-title="First"></div><div data-kvesto-survey="second" data-title="Other"></div>${script}`];
  pages["/api"] = [`${head}<div id="here"></div>${script}`];
  pages["/german"] = [`${head}<div data-kvesto-survey="german" data-lang="de" data-title="Deutsch"></div>${script}`];
  // A host page that allows only the embed script and the frame: no inline script or style, nothing else (the empty
  // icon keeps Firefox from asking for /favicon.ico, which its policy would refuse).
  pages["/strict"] = [`<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><body><div data-kvesto-survey="embedded" data-title="Strict"></div>${script}`, { "content-security-policy": `default-src 'none'; script-src ${apiBase}; frame-src ${apiBase}; img-src data:` }];
  host = createServer((req, res) => {
    const known = pages[req.url];
    const html = known ? known[0] : req.url === "/popup" ? popup : req.url === "/where" ? where : page;
    res.writeHead(200, { "content-type": "text/html", ...(known?.[1] ?? {}) }).end(html);
  });
  await new Promise((resolve) => host.listen(0, "127.0.0.1", resolve));
  hostBase = `http://127.0.0.1:${host.address().port}/`;
  browser = watched(await playwright[process.env.KVESTO_E2E_BROWSER ?? "chromium"].launch());
});

afterEach(noPageErrors);

after(async () => {
  await browser?.close();
  host?.close();
  api?.close();
});

test("an embedded survey sizes itself, completes and stores the response", async () => {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(hostBase);
  await page.evaluate(() => {
    window.completed = [];
    document.addEventListener("kvesto-complete", (e) => window.completed.push(e.detail.surveyId));
  });
  const frame = page.frameLocator('iframe[title="Feedback"]');
  await frame.getByLabel("Your name").waitFor();
  // The frame told the host page its height.
  await page.waitForFunction(() => document.querySelector("iframe").style.height !== "480px");
  await frame.getByRole("button", { name: "Submit" }).click();
  await frame.getByText("This question is required.").first().waitFor();
  await frame.getByLabel("Your name").fill("Ana");
  await frame.getByRole("button", { name: "Submit" }).click();
  await frame.getByText("Thank you!").waitFor();
  await page.waitForFunction(() => window.completed.length === 1);
  const list = await (await app.request("/surveys/embedded/responses")).json();
  assert.equal(list.total, 1);
  assert.deepEqual(list.items[0].answers, { name: "Ana" });
  assert.deepEqual(errors, []);
  await page.close();
});

test("the popup mode opens the survey in a modal dialog that Escape closes", async () => {
  const page = await browser.newPage();
  await page.goto(`${hostBase}popup`);
  const opener = page.getByRole("button", { name: "Give feedback" });
  await opener.focus();
  await opener.click();
  await page.locator("dialog[open]").waitFor();
  await page.frameLocator("iframe").getByLabel("Your name").waitFor();
  // Tab cycles through the dialog: focus is in it, or on the browser's own UI after the last stop
  // (headless Chromium then stays there; the page behind is inert), and never on the host page, however often Tab is pressed.
  const where = () =>
    page.evaluate(() => {
      const a = document.activeElement;
      return document.querySelector("dialog").contains(a) ? "in" : a === document.body ? "browser" : a.textContent;
    });
  assert.equal(await where(), "in");
  const seen = [];
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press("Tab");
    seen.push(await where());
  }
  assert.ok(seen.every((w) => w === "in" || w === "browser"), `focus reached the host page: ${seen}`);
  await page.getByRole("button", { name: "Close" }).focus();
  await page.keyboard.press("Escape");
  await page.locator("dialog").waitFor({ state: "detached" });
  // Focus is back on the button that opened it.
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Give feedback");
  await page.close();
});

test("a location question gets the device's position inside the embed on another origin", async () => {
  const context = await browser.newContext({ permissions: ["geolocation"], geolocation: { latitude: 42.7, longitude: 23.3 } });
  const page = await context.newPage();
  await page.goto(`${hostBase}where`);
  const frame = page.frameLocator("iframe");
  await frame.getByRole("button", { name: "Use my location" }).click();
  // The position arrives later and moves Submit down: a click made before it can miss.
  await frame.locator(".kv-location-clear").waitFor();
  await frame.getByRole("button", { name: "Submit" }).click();
  await frame.getByText("Thank you!").waitFor();
  const list = await (await app.request("/surveys/located/responses")).json();
  assert.deepEqual(list.items[0].answers.place.coordinates, [23.3, 42.7]);
  await context.close();
});

test("the slide-in mode opens a panel that leaves the host page usable, and Escape closes it", async () => {
  const page = await browser.newPage();
  await page.goto(`${hostBase}slide`);
  const panel = page.locator("dialog[open]");
  await panel.waitFor();
  await page.frameLocator('iframe[title="Slide"]').getByLabel("Your name").waitFor();
  // Not modal: the page behind still takes clicks, and the panel sits in the corner.
  await page.locator("#host-button").click();
  assert.equal(await page.evaluate(() => window.clicked), true);
  const [box, view] = [await panel.boundingBox(), page.viewportSize()];
  assert.ok(box.x > view.width / 2 && box.y > view.height / 3, `the panel is in the bottom right corner: ${JSON.stringify(box)}`);
  await page.getByRole("button", { name: "Close" }).focus();
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "detached" });
  await page.close();
});

test("two surveys on one page complete on their own, and the event names the one that finished", async () => {
  const page = await browser.newPage();
  await page.goto(`${hostBase}two`);
  await page.evaluate(() => {
    window.completed = [];
    document.addEventListener("kvesto-complete", (e) => window.completed.push(e.detail.surveyId));
  });
  const first = page.frameLocator('iframe[title="First"]');
  const other = page.frameLocator('iframe[title="Other"]');
  await first.getByLabel("Your name").waitFor();
  await other.getByLabel("Your mood").waitFor();
  await other.getByLabel("Your mood").fill("Fine");
  await other.getByRole("button", { name: "Submit" }).click();
  await other.getByText("Thank you!").waitFor();
  await page.waitForFunction(() => window.completed.length === 1);
  assert.deepEqual(await page.evaluate(() => window.completed), ["second"]);
  assert.equal(await first.getByText("Thank you!").count(), 0, "the other survey is untouched");
  await first.getByLabel("Your name").fill("Ana");
  await first.getByRole("button", { name: "Submit" }).click();
  await first.getByText("Thank you!").waitFor();
  await page.waitForFunction(() => window.completed.length === 2);
  assert.deepEqual(await page.evaluate(() => window.completed), ["second", "embedded"]);
  await page.close();
});

test("window.KvestoEmbed passes hidden fields and a callback, and a data-lang gives the survey's labels in that language", async () => {
  const page = await browser.newPage();
  await page.goto(`${hostBase}api`);
  await page.evaluate(() => {
    window.done = [];
    window.KvestoEmbed.inline(document.getElementById("here"), "embedded", { title: "Scripted", hidden: { source: "newsletter" }, height: 300, onComplete: (id) => window.done.push(id) });
  });
  const frame = page.frameLocator('iframe[title="Scripted"]');
  await frame.getByLabel("Your name").fill("Bo");
  assert.equal(await page.evaluate(() => document.querySelector("iframe").style.height), "300px", "a given height is kept");
  await frame.getByRole("button", { name: "Submit" }).click();
  await frame.getByText("Thank you!").waitFor();
  await page.waitForFunction(() => window.done.length === 1);
  assert.deepEqual(await page.evaluate(() => window.done), ["embedded"]);
  const stored = (await (await app.request("/surveys/embedded/responses?pageSize=100")).json()).items.find((r) => r.answers.name === "Bo");
  assert.equal(stored.meta.hidden.source, "newsletter");

  await page.goto(`${hostBase}german`);
  await page.frameLocator('iframe[title="Deutsch"]').getByRole("button", { name: "Absenden" }).waitFor();
  await page.close();
});

test("a host page with a strict content security policy can still embed a survey", async () => {
  const page = await browser.newPage();
  await page.goto(`${hostBase}strict`);
  const frame = page.frameLocator('iframe[title="Strict"]');
  await frame.getByLabel("Your name").fill("Cy");
  await frame.getByRole("button", { name: "Submit" }).click();
  await frame.getByText("Thank you!").waitFor();
  await page.close();
});
