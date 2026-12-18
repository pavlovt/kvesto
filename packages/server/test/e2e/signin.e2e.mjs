// The first run of a server with its own accounts, in a real browser: create the first account with the setup code,
// sign out, fail to sign back in, and sign in. Run with `pnpm test:e2e` after `pnpm build`.
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { serve } from "@hono/node-server";
import * as playwright from "playwright";
import { noPageErrors, watched } from "../../../../scripts/e2e-watch.mjs";
import { createApp, createSqliteDb, drizzleRepository, userAuth } from "../../dist/index.js";

const SECRET = "session-secret-for-the-sign-in-test";
const SETUP_CODE = "setup-code-for-the-sign-in-test";
const PASSWORD = "a long enough password";
// The session cookie is Secure, and WebKit keeps no Secure cookie over http, not even on localhost.
const noSecureCookie = process.env.KVESTO_E2E_BROWSER === "webkit" && "WebKit does not keep a Secure cookie over http";

let api;
let browser;
let base;

before(async () => {
  const repository = drizzleRepository(createSqliteDb(":memory:"));
  const app = createApp({
    repository,
    authorize: userAuth({ store: repository, sessionSecret: SECRET }),
    app: true,
    localAccounts: { sessionSecret: SECRET, setupCode: SETUP_CODE },
  });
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

test("the first account is made with the setup code, and signing out, a wrong password and signing in work", { skip: noSecureCookie }, async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${base}/app`);

  // Before anyone has an account, the only screen is the one that makes the first.
  await page.getByRole("heading", { name: "Set up this server" }).waitFor();
  await page.getByLabel("Setup code").fill("not the code");
  await page.getByLabel("Email").fill("owner@example.com");
  await page.getByLabel("Name").fill("Olga");
  await page.getByLabel("New password").fill("too short");
  await page.getByRole("button", { name: "Create the account" }).click();
  await page.getByRole("alert").filter({ hasText: /\S/ }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Sign out" }).count(), 0, "a refused setup signs nobody in");

  await page.getByLabel("Setup code").fill(SETUP_CODE);
  await page.getByLabel("New password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create the account" }).click();
  await page.getByRole("button", { name: "New survey" }).waitFor();
  await page.getByText("Olga").first().waitFor();

  // The session survives a reload, and ends with Sign out.
  await page.reload();
  await page.getByRole("button", { name: "New survey" }).waitFor();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("heading", { name: "Sign in" }).waitFor();
  assert.equal(await page.getByRole("heading", { name: "Set up this server" }).count(), 0, "the setup screen is gone for good");

  // A wrong password says so and stays on the form; the right one gets in.
  await page.getByLabel("Email").fill("owner@example.com");
  await page.getByLabel("Password").fill("not the password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: /\S/ }).waitFor();
  assert.equal(await page.getByRole("button", { name: "New survey" }).count(), 0);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "New survey" }).waitFor();

  // A signed-out browser reaching for a survey's results is sent to the sign-in screen, not shown anything.
  const stranger = await (await browser.newContext()).newPage();
  await stranger.goto(`${base}/app#/results/anything`);
  await stranger.getByRole("heading", { name: "Sign in" }).waitFor();
  await stranger.context().close();
  await context.close();
});
