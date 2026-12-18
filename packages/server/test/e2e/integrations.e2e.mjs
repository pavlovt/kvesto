// The packages that put a survey into somebody else's page, in a real browser: the targeting dialog of
// `@kvesto/intercept` (events, URLs, frequency, "don't show again", a server's rules) and the React, Vue and Svelte
// bindings. The pages are served from a host of their own, so what runs is the built code of each package.
// Run with `pnpm test:e2e` after `pnpm build`.
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import * as playwright from "playwright";
import { noPageErrors, watched } from "../../../../scripts/e2e-watch.mjs";
import { createApp, createSqliteDb, drizzleRepository, openAccess } from "../../dist/index.js";
import { bundle } from "./bundle.mjs";

const styles = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "core", "dist", "styles.css"));
const ask = (id, targeting, extra = {}) => ({
  schemaVersion: 1,
  id,
  title: id,
  settings: { targeting },
  pages: [{ id: "p", elements: [{ id: "name", type: "text", title: "Your name" }] }],
  ...extra,
});

let api;
let apiBase;
let host;
let hostBase;
let browser;
const scripts = {};

before(async () => {
  const app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess });
  const put = (survey) => app.request("/surveys", { method: "POST", body: JSON.stringify(survey), headers: { "content-type": "application/json" } });
  await put(ask("on-server", { triggers: [{ type: "event", name: "checkout" }] }));
  await put(ask("not-for-this-page", { triggers: [{ type: "event", name: "never-fired" }] }));
  api = await new Promise((resolve) => {
    const s = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, () => resolve(s));
  });
  apiBase = `http://127.0.0.1:${api.address().port}`;

  scripts["/intercept.js"] = await bundle("intercept", 'import { createIntercept } from "@kvesto/intercept"; window.createIntercept = createIntercept;');
  scripts["/react.js"] = await bundle(
    "react",
    `import { createElement as h, useState } from "react"; import { createRoot } from "react-dom/client"; import { Survey, useSurvey } from "@kvesto/react";
     function Own({ survey }) {
       const { model, state } = useSurvey({ survey });
       return h("div", { id: "own" }, h("p", { id: "page" }, "Page " + state.pageIndex), h("button", { id: "next", onClick: () => model.next() }, "Next from React"));
     }
     function App() {
       const [done, setDone] = useState(null);
       return h("main", null,
         h(Survey, { survey: window.SURVEY, onComplete: (r) => { setDone(r.response.answers.name); } }),
         h("p", { id: "done" }, done === null ? "not done" : "done: " + done),
         h(Own, { survey: window.TWO }));
     }
     createRoot(document.getElementById("root")).render(h(App));`,
  );
  scripts["/vue.js"] = await bundle(
    "vue",
    `import { createApp, defineComponent, h, ref } from "vue"; import { Survey, useSurvey } from "@kvesto/vue";
     const Own = defineComponent({ setup() {
       const { model, state } = useSurvey({ survey: window.TWO });
       return () => h("div", { id: "own" }, [h("p", { id: "page" }, "Page " + state.value.pageIndex), h("button", { id: "next", onClick: () => model.next() }, "Next from Vue")]);
     } });
     const App = defineComponent({ setup() {
       const done = ref(null);
       return () => h("main", null, [
         h(Survey, { survey: window.SURVEY, onComplete: (r) => { done.value = r.response.answers.name; } }),
         h("p", { id: "done" }, done.value === null ? "not done" : "done: " + done.value),
         h(Own),
       ]);
     } });
     createApp(App).mount("#root");`,
  );
  scripts["/svelte.js"] = await bundle(
    "svelte",
    `import { survey, surveyStore } from "@kvesto/svelte";
     const done = document.getElementById("done");
     const node = document.getElementById("form");
     const action = survey(node, { survey: window.SURVEY, oncomplete: (r) => { done.textContent = "done: " + r.response.answers.name; } });
     window.action = action;
     const store = surveyStore({ survey: window.TWO });
     store.subscribe((s) => { document.getElementById("page").textContent = "Page " + s.pageIndex; });
     document.getElementById("next").onclick = () => store.model.next();`,
  );

  host = createServer((req, res) => {
    const path = req.url.split("?")[0];
    if (path === "/styles.css") return res.writeHead(200, { "content-type": "text/css" }).end(styles);
    if (scripts[path]) return res.writeHead(200, { "content-type": "text/javascript" }).end(scripts[path]);
    res.writeHead(200, { "content-type": "text/html" }).end(page(path, new URL(req.url, "http://x").searchParams));
  });
  await new Promise((resolve) => host.listen(0, "127.0.0.1", resolve));
  hostBase = `http://127.0.0.1:${host.address().port}`;
  browser = watched(await playwright[process.env.KVESTO_E2E_BROWSER ?? "chromium"].launch());
});

afterEach(noPageErrors);

after(async () => {
  await browser?.close();
  host?.close();
  api?.close();
});

const welcome = { schemaVersion: 1, id: "welcome", title: "Welcome", pages: [{ id: "p", elements: [{ id: "name", type: "text", title: "Your name" }] }] };
const two = {
  schemaVersion: 1,
  id: "two",
  title: "Two pages",
  pages: [
    { id: "a", elements: [{ id: "x", type: "text", title: "First page question" }] },
    { id: "b", elements: [{ id: "y", type: "text", title: "Second page question" }] },
  ],
};

/** The host page for a path: `/intercept?config=<json>` makes an intercept with that configuration. */
function page(path, query) {
  const head = '<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><link rel="stylesheet" href="/styles.css"><body>';
  if (path === "/intercept") {
    const config = query.get("config") ?? "{}";
    return `${head}<h1>A page of the host app</h1><script src="/intercept.js"></script>
<script>const config = ${config}; if (config.remote) config.remote.baseUrl = ${JSON.stringify(apiBase)}; window.intercept = createIntercept(config);</script>`;
  }
  const bundleName = path.slice(1);
  if (["/react", "/vue"].includes(path)) {
    return `${head}<div id="root"></div><script>window.SURVEY = ${JSON.stringify(welcome)}; window.TWO = ${JSON.stringify(two)};</script><script src="/${bundleName}.js"></script>`;
  }
  if (path === "/svelte") {
    return `${head}<div id="form"></div><p id="done">not done</p><p id="page">Page 0</p><button id="next">Next from Svelte</button>
<script>window.SURVEY = ${JSON.stringify(welcome)}; window.TWO = ${JSON.stringify(two)};</script><script src="/svelte.js"></script>`;
  }
  return `${head}<p>nothing here</p>`;
}

/** A fresh page of the host app with an intercept configured by `config` (a JSON-able object). */
async function intercepted(config, browserPage) {
  const p = browserPage ?? (await browser.newPage());
  await p.goto(`${hostBase}/intercept?config=${encodeURIComponent(JSON.stringify(config))}`);
  await p.waitForFunction(() => window.intercept);
  return p;
}
const dialog = (p) => p.locator("dialog.kv-intercept");

test("intercept: an event shows the survey in a dialog, and finishing it means it never comes back", async () => {
  const survey = ask("ask", { triggers: [{ type: "event", name: "checkout" }] });
  const p = await intercepted({ surveys: [survey], user: "u1" });
  await p.evaluate(() => window.intercept.track("something-else"));
  assert.equal(await dialog(p).count(), 0, "an event that is not a trigger shows nothing");
  await p.evaluate(() => window.intercept.track("checkout"));
  await dialog(p).waitFor();
  assert.equal(await dialog(p).evaluate((d) => d.open), true);
  await dialog(p).getByLabel("Your name").fill("Ada");
  await dialog(p).getByRole("button", { name: "Submit" }).click();
  await dialog(p).getByText("Thank you!").waitFor();
  await dialog(p).getByRole("button", { name: /close/i }).first().click();
  await dialog(p).waitFor({ state: "detached" });
  // Reloading does not bring it back: a finished survey is never shown to that user again.
  await intercepted({ surveys: [survey], user: "u1" }, p);
  await p.evaluate(() => window.intercept.track("checkout"));
  await p.waitForTimeout(400);
  assert.equal(await dialog(p).count(), 0);
  await p.close();
});

test("intercept: closing counts as a show, maxShows holds across reloads, and \"don't show again\" is forever", async () => {
  const survey = ask("capped", { triggers: [{ type: "event", name: "go" }], maxShows: 2, allowNeverAgain: true });
  const p = await intercepted({ surveys: [survey], user: "u2" });
  for (let i = 0; i < 2; i += 1) {
    await p.evaluate(() => window.intercept.track("go"));
    await dialog(p).waitFor();
    await dialog(p).getByRole("button", { name: /close/i }).first().click();
    await dialog(p).waitFor({ state: "detached" });
    // The next page load: the history is what stays.
    await intercepted({ surveys: [survey], user: "u2" }, p);
  }
  await p.evaluate(() => window.intercept.track("go"));
  await p.waitForTimeout(400);
  assert.equal(await dialog(p).count(), 0, "shown twice, so not a third time");

  const never = ask("never", { triggers: [{ type: "event", name: "go" }], allowNeverAgain: true });
  const q = await intercepted({ surveys: [never], user: "u3" });
  await q.evaluate(() => window.intercept.track("go"));
  await dialog(q).waitFor();
  await dialog(q).locator(".kv-intercept-never").click();
  await dialog(q).waitFor({ state: "detached" });
  await intercepted({ surveys: [never], user: "u3" }, q);
  await q.evaluate(() => window.intercept.track("go"));
  await q.waitForTimeout(400);
  assert.equal(await dialog(q).count(), 0);
  // Somebody else on the same browser has not said so.
  await q.evaluate(() => window.intercept.identify("somebody-else"));
  await q.evaluate(() => window.intercept.track("go"));
  await dialog(q).waitFor();
  await p.close();
  await q.close();
});

test("intercept: a URL, a segment and the Escape key", async () => {
  const survey = ask("by-url", { triggers: [{ type: "url", match: "/pricing*" }, { type: "segment", name: "pro" }] });
  const p = await intercepted({ surveys: [survey], user: "u4" });
  await p.evaluate(() => window.intercept.page("https://shop.example.com/about"));
  assert.equal(await dialog(p).count(), 0);
  await p.evaluate(() => window.intercept.page("https://shop.example.com/pricing/plans"));
  await dialog(p).waitFor();
  await p.keyboard.press("Escape");
  await dialog(p).waitFor({ state: "detached" });
  await p.evaluate(() => window.intercept.identify("u5", ["pro"]));
  await dialog(p).waitFor();
  await p.evaluate(() => window.intercept.dismiss());
  await dialog(p).waitFor({ state: "detached" });
  await p.close();
});

test("intercept: a sample of nobody and a waiting period across surveys", async () => {
  const none = ask("nobody", { triggers: [{ type: "event", name: "go" }], sample: 0 });
  const p = await intercepted({ surveys: [none], user: "u6" });
  await p.evaluate(() => window.intercept.track("go"));
  await p.waitForTimeout(400);
  assert.equal(await dialog(p).count(), 0);

  const first = ask("first", { triggers: [{ type: "event", name: "go" }] });
  const second = ask("second", { triggers: [{ type: "event", name: "later" }] });
  const q = await intercepted({ surveys: [first, second], user: "u7", globalWaitDays: 14 });
  await q.evaluate(() => window.intercept.track("go"));
  await dialog(q).waitFor();
  await q.keyboard.press("Escape");
  await dialog(q).waitFor({ state: "detached" });
  await q.evaluate(() => window.intercept.track("later"));
  await q.waitForTimeout(400);
  assert.equal(await dialog(q).count(), 0, "another survey has to wait 14 days");
  await p.close();
  await q.close();
});

test("intercept: a server decides which survey matches, and only that one is loaded and shown", async () => {
  const config = { remote: { baseUrl: "", surveyIds: ["on-server", "not-for-this-page"] }, user: "u8" };
  const p = await intercepted(config);
  const asked = [];
  p.on("request", (r) => asked.push(`${r.method()} ${new URL(r.url()).pathname}`));
  await p.evaluate(() => window.intercept.track("checkout"));
  await dialog(p).getByLabel("Your name").waitFor();
  assert.ok(asked.includes("POST /targeting"), asked.join(", "));
  assert.ok(asked.includes("GET /surveys/on-server"), asked.join(", "));
  assert.ok(!asked.includes("GET /surveys/not-for-this-page"), asked.join(", "));
  await p.close();
});

for (const [name, path] of [["React", "/react"], ["Vue", "/vue"]]) {
  test(`${name}: the survey component completes with the callback, and the hook gives your own page controls`, async () => {
    const p = await browser.newPage();
    await p.goto(`${hostBase}${path}`);
    await p.getByLabel("Your name").waitFor();
    assert.equal(await p.locator("#done").textContent(), "not done");
    await p.getByLabel("Your name").fill("Grace");
    await p.getByRole("button", { name: "Submit" }).click();
    await p.getByText("done: Grace").waitFor();
    // The hook: your own markup over the same model.
    assert.equal(await p.locator("#page").textContent(), "Page 0");
    await p.locator("#next").click();
    await p.getByText("Page 1").waitFor();
    await p.close();
  });
}

test("Svelte: the action renders and completes, the store follows the model", async () => {
  const p = await browser.newPage();
  await p.goto(`${hostBase}/svelte`);
  await p.getByLabel("Your name").waitFor();
  await p.getByLabel("Your name").fill("Linus");
  await p.getByRole("button", { name: "Submit" }).click();
  await p.getByText("done: Linus").waitFor();
  await p.locator("#next").click();
  await p.getByText("Page 1").waitFor();
  // Destroying the action takes the form away.
  await p.evaluate(() => window.action.destroy());
  assert.equal(await p.locator("#form form").count(), 0);
  await p.close();
});
