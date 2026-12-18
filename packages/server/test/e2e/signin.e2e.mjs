// The first run of a server with its own accounts, in a real browser: create the first account with the setup code,
// sign out, fail to sign back in, and sign in. Run with `pnpm test:e2e` after `pnpm build`.
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { serve } from "@hono/node-server";
import * as playwright from "playwright";
import { noPageErrors, watched } from "../../../../scripts/e2e-watch.mjs";
import { createApp, createSqliteDb, drizzleRepository, userAuth } from "../../dist/index.js";
import { totpCode, totpStep } from "../../dist/totp.js";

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

// Uses the account the first test made.
test("two-step sign-in is set up from the Account screen, asked for at sign-in, and turned off with a recovery code", { skip: noSecureCookie }, async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${base}/app`);
  await page.getByLabel("Email").fill("owner@example.com");
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "Account" }).click();
  await page.getByText("Two-step sign-in is off.").waitFor();

  // The password first, then the key for the app, then a code from it.
  await page.getByLabel("Password").fill("not the password");
  await page.getByRole("button", { name: "Set up two-step sign-in" }).click();
  await page.getByRole("alert").filter({ hasText: /\S/ }).waitFor();
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Set up two-step sign-in" }).click();
  const secret = (await page.locator("code.app-code").innerText()).trim();
  assert.match(secret, /^[A-Z2-7]{32}$/);
  await page.getByLabel("Code from the app").fill("000000");
  await page.getByRole("button", { name: "Turn on" }).click();
  await page.getByRole("alert").filter({ hasText: /Wrong code/ }).waitFor();
  await page.getByLabel("Code from the app").fill(totpCode(secret, totpStep(Date.now())));
  await page.getByRole("button", { name: "Turn on" }).click();
  await page.getByRole("heading", { name: "Recovery codes" }).waitFor();
  const recovery = (await page.locator("pre.app-code").innerText()).trim().split("\n");
  assert.equal(recovery.length, 10);
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByText(/Two-step sign-in is on/).waitFor();

  // Signing in now needs the code, and a code is good once: the step that set it up is spent, the next one is not.
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByLabel("Email").fill("owner@example.com");
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: /code from your authenticator app/ }).waitFor();
  assert.equal(await page.getByRole("button", { name: "New survey" }).count(), 0);
  await page.getByLabel("Authenticator code").fill(totpCode(secret, totpStep(Date.now()) + 1));
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "New survey" }).waitFor();

  // Turned off with the password and a recovery code; then the password alone is enough again.
  await page.getByRole("button", { name: "Account" }).click();
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByLabel("Code or recovery code").fill(recovery[0]);
  await page.getByRole("button", { name: "Turn it off" }).click();
  await page.getByText("Two-step sign-in is off.").waitFor();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByLabel("Email").fill("owner@example.com");
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "New survey" }).waitFor();
  await context.close();
});
