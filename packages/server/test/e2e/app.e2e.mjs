// The self-hosted app at /app in a real browser. Run with `pnpm test:e2e` after `pnpm build`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { serve } from "@hono/node-server";
import { chromium } from "playwright";
import { createApp, createSqliteDb, drizzleRepository, openAccess, userAuth } from "../../dist/index.js";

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
  browser = await chromium.launch();
});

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
  await context.addCookies([{ name: "kvesto_session", value: `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`, url }]);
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
