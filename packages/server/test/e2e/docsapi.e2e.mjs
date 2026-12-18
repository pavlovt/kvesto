// The API reference at /docs: it runs a script from a CDN at an exact version, under a content security policy that
// names that origin only. This checks, in a real browser, that the page really renders under that policy (the policy
// would show as console errors, which fail the test). Skipped when the CDN can't be reached from this machine.
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { serve } from "@hono/node-server";
import * as playwright from "playwright";
import { noPageErrors, watched } from "../../../../scripts/e2e-watch.mjs";
import { createApp, createSqliteDb, drizzleRepository, openAccess } from "../../dist/index.js";

let api;
let browser;
let base;
let reachable = false;

before(async () => {
  const app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess });
  api = await new Promise((resolve) => {
    const s = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, () => resolve(s));
  });
  base = `http://127.0.0.1:${api.address().port}`;
  const script = /<script src="([^"]+)"/.exec(await (await fetch(`${base}/docs`)).text())?.[1] ?? null;
  reachable = script ? await fetch(script, { signal: AbortSignal.timeout(8000) }).then((r) => r.ok, () => false) : false;
  browser = watched(await playwright[process.env.KVESTO_E2E_BROWSER ?? "chromium"].launch());
});

afterEach(noPageErrors);

after(async () => {
  await browser?.close();
  api?.close();
});

test("/docs renders the API reference under its content security policy", async (t) => {
  if (!reachable) return t.skip("the CDN can't be reached from here");
  const page = await browser.newPage();
  await page.goto(`${base}/docs`);
  await page.getByText("Kvesto API").first().waitFor({ timeout: 30000 });
  // The reference lists the operations of /openapi.json.
  await page.getByText("responses", { exact: false }).first().waitFor({ timeout: 30000 });
  const csp = (await (await fetch(`${base}/docs`)).headers.get("content-security-policy")) ?? "";
  assert.match(csp, /script-src 'nonce-[\w-]+' https:\/\/cdn\.jsdelivr\.net/);
  assert.doesNotMatch(csp, /unsafe-eval/);
  await page.close();
});
