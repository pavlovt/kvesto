// A personal invitation link opened in a real browser: the response counts for that person, the link works once,
// and the unsubscribe link stops further messages. Run with `pnpm test:e2e` after `pnpm build`.
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { serve } from "@hono/node-server";
import * as playwright from "playwright";
import { noPageErrors, watched } from "../../../../scripts/e2e-watch.mjs";
import { createApp, createSqliteDb, drizzleRepository, openAccess } from "../../dist/index.js";

const survey = {
  schemaVersion: 1,
  id: "invited",
  title: "Invited",
  pages: [{ id: "p", elements: [{ id: "name", type: "text", title: "Your name", required: true }] }],
};

const sent = [];
let api;
let browser;
let base;
let app;

before(async () => {
  app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess, sendMessage: (m) => void sent.push(m) });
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

const call = (method, path, body) =>
  app.request(`${base}${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}), headers: { "content-type": "application/json" } });

test("an invitation link completes once and an unsubscribe link stops the messages", async () => {
  await call("POST", "/surveys", survey);
  const list = await (await call("POST", "/surveys/invited/contact-lists", { name: "Staff", contacts: [{ email: "ana@example.com" }, { email: "ivo@example.com" }] })).json();
  const result = await (await call("POST", `/surveys/invited/contact-lists/${list.id}/send`, { channel: "email", message: "{link}" })).json();
  assert.deepEqual(result, { sent: 2, skipped: 0, failed: 0 });
  assert.match(sent[0].link, /\/s\/invited#invite=kvi_/);

  const page = await browser.newPage();
  await page.goto(sent[0].link);
  await page.getByLabel("Your name").fill("Ana");
  await page.getByRole("button", { name: "Submit" }).click();
  await page.getByText("Thank you!").waitFor();
  const [lists] = [(await (await call("GET", "/surveys/invited/contact-lists")).json()).items[0]];
  assert.equal(lists.completed, 1);

  // The same link a second time: the survey says it was answered already.
  await page.goto("about:blank");
  await page.goto(sent[0].link);
  await page.getByLabel("Your name").fill("Ana again");
  await page.getByRole("button", { name: "Submit" }).click();
  await page.getByText("You have already answered this survey. Thank you!").waitFor();
  assert.equal((await (await call("GET", "/surveys/invited/responses")).json()).total, 1);

  // Ivo unsubscribes from his message.
  const other = await browser.newPage();
  await other.goto(sent[1].unsubscribeUrl);
  await other.getByRole("button", { name: "Stop invitations and reminders for this survey" }).click();
  await other.getByText("You won't get these messages any more.").waitFor();
  const second = await (await call("POST", "/surveys/invited/contact-lists", { name: "Again", contacts: [{ email: "ivo@example.com" }] })).json();
  const again = await (await call("POST", `/surveys/invited/contact-lists/${second.id}/send`, { channel: "email", message: "{link}" })).json();
  assert.deepEqual(again, { sent: 0, skipped: 1, failed: 0 });
  await page.close();
  await other.close();
});
