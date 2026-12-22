// The self-hosted app at /app in a real browser. Run with `pnpm test:e2e` after `pnpm build`.
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { serve } from "@hono/node-server";
import * as playwright from "playwright";
import { noPageErrors, watched } from "../../../../scripts/e2e-watch.mjs";
import { createApp, createSqliteDb, drizzleRepository, openAccess, userAuth } from "../../dist/index.js";
import { purposeKey } from "../../dist/keys.js";

let api;
let browser;
let base;
let app;

before(async () => {
  app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess, app: true });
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

const surveys = async () => (await (await app.request(`${base}/surveys`)).json()).items;

test("New survey offers a blank one and the templates, and never overwrites an earlier survey", async () => {
  const page = await browser.newPage();
  await page.goto(`${base}/app`);
  for (const choice of ["Blank survey", "Customer feedback", "Customer feedback"]) {
    await page.getByRole("button", { name: "New survey" }).click();
    await page.getByRole("button", { name: choice }).click();
    const saved = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes("/surveys/"));
    await page.getByRole("button", { name: "Save", exact: true }).click();
    assert.ok((await saved).ok());
    await page.getByRole("button", { name: "Back to surveys" }).click();
  }
  const saved = await surveys();
  assert.equal(saved.length, 3);
  assert.equal(new Set(saved.map((s) => s.id)).size, 3);
  assert.deepEqual(saved.map((s) => s.title).sort(), ["How are we doing?", "How are we doing?", "Untitled survey"]);
  await page.close();
});

test("a survey that is not saved yet is not lost without a question (audit T8)", async () => {
  const page = await browser.newPage();
  await page.goto(`${base}/app`);
  await page.getByRole("button", { name: "New survey" }).click();
  await page.getByRole("button", { name: "Blank survey" }).click();
  await page.getByRole("textbox", { name: /title/i }).first().fill("Changed before saving");
  const asked = [];
  page.on("dialog", (d) => (asked.push(d.message()), d.dismiss()));
  await page.getByRole("button", { name: "Back to surveys" }).click();
  assert.equal(asked.length, 1);
  assert.match(asked[0], /Leave without saving/);
  assert.equal(await page.getByRole("button", { name: "Save", exact: true }).count(), 1); // still in the editor
  page.removeAllListeners("dialog");
  page.on("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Back to surveys" }).click();
  await page.getByRole("button", { name: "New survey" }).waitFor();
  await page.close();
});

test("an editor and a results page have an address: reload keeps them, Back returns to the list (audit T8)", async () => {
  const id = "route-e2e";
  const put = await app.request(`${base}/surveys/${id}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ schemaVersion: 1, id, title: "Linked", pages: [{ id: "p1", elements: [] }] }),
  });
  assert.ok(put.ok);
  const page = await browser.newPage();
  await page.goto(`${base}/app#/edit/${id}`);
  await page.getByRole("button", { name: "Save", exact: true }).waitFor();
  await page.reload();
  await page.getByRole("button", { name: "Save", exact: true }).waitFor();
  assert.ok(page.url().endsWith(`#/edit/${id}`));
  await page.goBack().catch(() => {});
  await page.goto(`${base}/app`);
  await page.getByRole("button", { name: "Results" }).first().waitFor();
  await page.getByRole("row", { name: /Linked/ }).getByRole("button", { name: "Results" }).click();
  assert.ok(page.url().endsWith(`#/results/${id}`));
  await page.goBack();
  await page.getByRole("button", { name: "New survey" }).waitFor();
  await page.goForward();
  await page.getByRole("button", { name: "Back to surveys" }).waitFor();
  await page.close();
});

test("the app says when the server can't be reached, and Try again carries on", async () => {
  const page = await browser.newPage();
  await page.route("**/auth/options", (route) => route.abort());
  await page.goto(`${base}/app`);
  await page.getByText("Could not reach the server.").waitFor();
  await page.unroute("**/auth/options");
  await page.getByRole("button", { name: "Try again" }).click();
  await page.getByRole("button", { name: "New survey" }).waitFor();
  await page.close();
});

test("two editors of one survey see each other's edits, and each other's comments after a reload (M67)", async () => {
  const id = "live-e2e";
  const put = await app.request(`${base}/surveys/${id}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ schemaVersion: 1, id, title: "Together", pages: [{ id: "p1", elements: [] }] }),
  });
  assert.ok(put.ok);
  const context = await browser.newContext();
  const errors = [];
  const open = async () => {
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${base}/app`);
    await page.getByRole("row", { name: /Together/ }).getByRole("button", { name: "Edit" }).click();
    await page.getByText("Live", { exact: true }).waitFor();
    return page;
  };
  const json = (page) => page.getByLabel("Survey JSON").inputValue().then(JSON.parse);
  const names = (survey) => survey.pages[0].elements.map((e) => e.type).sort();
  try {
    const a = await open();
    const b = await open();
    await a.getByRole("button", { name: "text", exact: true }).click();
    await b.getByRole("button", { name: "rating", exact: true }).click();
    for (const page of [a, b]) await page.getByRole("tab", { name: "JSON" }).click();
    // Both end with both questions, the same survey.
    for (const page of [a, b]) {
      await page.waitForFunction(() => JSON.parse(document.querySelector('[aria-label="Survey JSON"]').value).pages[0].elements.length === 2);
    }
    assert.deepEqual(names(await json(a)), ["rating", "text"]);
    assert.deepEqual(await json(a), await json(b));

    await a.getByRole("tab", { name: "Comments" }).click();
    await a.locator(".kv-comments-text").fill("Is the rating scale right?");
    await a.getByRole("button", { name: "Add comment" }).click();
    await a.getByText("Is the rating scale right?").waitFor();
    await b.reload(); // the address names the survey, so the reload stays in its editor
    await b.getByText("Live", { exact: true }).waitFor();
    await b.getByRole("tab", { name: "Comments" }).click();
    await b.getByText("Is the rating scale right?").waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("a signed-in user makes a workspace, invites someone and creates a survey in it", async () => {
  const secret = "session-secret-for-the-app-test";
  const repository = drizzleRepository(createSqliteDb(":memory:"));
  const team = createApp({ repository, authorize: userAuth({ store: repository, sessionSecret: secret }), app: true });
  const server = await new Promise((resolve) => {
    const s = serve({ fetch: team.fetch, port: 0, hostname: "127.0.0.1" }, () => resolve(s));
  });
  const url = `http://127.0.0.1:${server.address().port}`;
  const body = Buffer.from(JSON.stringify({ sub: "ana", email: "ana@example.com", name: "Ana", role: "viewer", exp: Math.floor(Date.now() / 1000) + 600 })).toString("base64url");
  const context = await browser.newContext();
  await context.addCookies([{ name: "kvesto_session", value: `${body}.${createHmac("sha256", purposeKey(secret, "session")).update(body).digest("base64url")}`, url }]);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    await page.goto(`${url}/app`);
    await page.getByRole("button", { name: "Team" }).click();
    await page.getByLabel("Name").fill("Research");
    await page.getByRole("button", { name: "Create workspace" }).click();
    await page.getByRole("button", { name: "Members" }).click();
    await page.getByLabel("Email").fill("bo@example.com");
    await page.getByRole("button", { name: "Invite" }).click();
    assert.match(await page.getByLabel("Invitation link").inputValue(), /\/accept-invitation#token=/);

    // Back in the survey list the new workspace is the chosen one, and a survey made now belongs to it.
    await page.getByRole("button", { name: "Back to surveys" }).click();
    await page.getByText("No surveys yet.").waitFor();
    assert.equal(await page.getByLabel("Workspace").locator("option:checked").textContent(), "Research (owner)");
    await page.getByRole("button", { name: "New survey" }).click();
    await page.getByRole("button", { name: "Blank survey" }).click();
    const saved = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes("/surveys/"));
    await page.getByRole("button", { name: "Save", exact: true }).click();
    assert.ok((await saved).ok());
    await page.getByRole("button", { name: "Back to surveys" }).click();
    await page.getByRole("cell", { name: "Untitled survey" }).waitFor();
    await page.getByLabel("Workspace").selectOption("");
    await page.getByRole("cell", { name: "Untitled survey" }).waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
    server.close();
  }
});
