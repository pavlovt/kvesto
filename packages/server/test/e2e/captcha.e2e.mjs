// A survey with a CAPTCHA on the hosted page: Cloudflare's published test keys let a real Turnstile widget pass in a
// real browser (the widget's script and frame are what the page's content security policy has to allow). Skipped
// when Cloudflare can't be reached from this machine.
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { serve } from "@hono/node-server";
import * as playwright from "playwright";
import { noPageErrors, watched } from "../../../../scripts/e2e-watch.mjs";
import { createApp, createSqliteDb, drizzleRepository, openAccess } from "../../dist/index.js";

// The keys Cloudflare publishes for testing: the site key always passes, and gives this token.
const SITE_KEY = "1x00000000000000000000AA";
const TEST_TOKEN = "XXXX.DUMMY.TOKEN.XXXX";

const survey = {
  schemaVersion: 1,
  id: "guarded",
  title: "Guarded",
  settings: { antiSpam: { challenge: true } },
  pages: [{ id: "p", elements: [{ id: "name", type: "text", title: "Your name" }] }],
};

let api;
let browser;
let base;
let reachable = false;
const checked = [];

before(async () => {
  const app = createApp({
    repository: drizzleRepository(createSqliteDb(":memory:")),
    authorize: openAccess,
    captcha: { provider: "turnstile", siteKey: SITE_KEY },
    // Stands in for Cloudflare's check, which the server calls from its side.
    verifyChallenge: (_c, token) => {
      checked.push(token);
      return token === TEST_TOKEN;
    },
  });
  api = await new Promise((resolve) => {
    const s = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, () => resolve(s));
  });
  base = `http://127.0.0.1:${api.address().port}`;
  const saved = await fetch(`${base}/surveys`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(survey) });
  assert.equal(saved.status, 201);
  reachable = await fetch("https://challenges.cloudflare.com/turnstile/v0/api.js", { signal: AbortSignal.timeout(8000) }).then((r) => r.ok, () => false);
  browser = watched(await playwright[process.env.KVESTO_E2E_BROWSER ?? "chromium"].launch());
});

afterEach(noPageErrors);

after(async () => {
  await browser?.close();
  api?.close();
});

test("a survey with a CAPTCHA is answered through the widget, and the token reaches the server", async (t) => {
  if (!reachable) return t.skip("Cloudflare can't be reached from here");
  const page = await browser.newPage();
  await page.goto(`${base}/s/guarded`);
  await page.getByLabel("Your name").fill("Ana");
  await page.getByRole("button", { name: /submit|complete|send/i }).click();
  await page.getByText(/thank you/i).waitFor({ timeout: 30000 });
  assert.deepEqual(checked, [TEST_TOKEN]);
  const list = await (await fetch(`${base}/surveys/guarded/responses`)).json();
  assert.equal((list.items ?? list).length, 1);
  await page.close();
});
