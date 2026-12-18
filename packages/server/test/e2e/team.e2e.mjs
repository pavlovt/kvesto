// A team on one server, in a real browser: inviting someone, joining from the link, what a viewer may not do, a
// password reset, a session that ends, API tokens and the audit log. Run with `pnpm test:e2e` after `pnpm build`.
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { serve } from "@hono/node-server";
import * as playwright from "playwright";
import { noPageErrors, watched } from "../../../../scripts/e2e-watch.mjs";
import { anyAuthorize, createApp, createSqliteDb, drizzleRepository, tokenAuth, userAuth } from "../../dist/index.js";

// The session cookie is Secure, and WebKit keeps no Secure cookie over http, not even on localhost.
const noSecureCookie = process.env.KVESTO_E2E_BROWSER === "webkit" && "WebKit does not keep a Secure cookie over http";
const SECRET = "session-secret-for-the-team-tests";
const SETUP_CODE = "setup-code-for-the-team-tests";
const PASSWORD = "a long enough password";
let browser;
const servers = [];

/** A server of its own with local accounts, so that a test starts from nothing. */
async function start(localAccounts = {}) {
  const repository = drizzleRepository(createSqliteDb(":memory:"));
  const app = createApp({
    repository,
    authorize: anyAuthorize(userAuth({ store: repository, sessionSecret: SECRET }), tokenAuth({ store: repository, workspaces: repository })),
    app: true,
    localAccounts: { sessionSecret: SECRET, setupCode: SETUP_CODE, ...localAccounts },
  });
  const api = await new Promise((resolve) => {
    const s = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, () => resolve(s));
  });
  servers.push(api);
  return { app, base: `http://127.0.0.1:${api.address().port}` };
}

before(async () => {
  browser = watched(await playwright[process.env.KVESTO_E2E_BROWSER ?? "chromium"].launch());
});

afterEach(noPageErrors);

after(async () => {
  await browser?.close();
  for (const s of servers) s.close();
});

/** What the page's own session may do: the cookie is Secure, so a request goes out from the page, not from the test. */
const call = (page, method, path, body) =>
  page.evaluate(
    async ([m, u, data]) => {
      const res = await fetch(u, { method: m, headers: data ? { "content-type": "application/json" } : {}, body: data ? JSON.stringify(data) : undefined });
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null };
    },
    [method, path, body],
  );

/** The first account, made with the setup code: a context that is signed in as its owner. */
async function owner(base) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${base}/app`);
  await page.getByLabel("Setup code").fill(SETUP_CODE);
  await page.getByLabel("Email").fill("olga@example.com");
  await page.getByLabel("Name").fill("Olga");
  await page.getByLabel("New password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create the account" }).click();
  await page.getByRole("button", { name: "Team" }).waitFor();
  return { context, page };
}

/** Owner: a workspace "Research" and an invitation to `email` with `role` (the text of its option); returns the link. */
async function invite(page, email, role) {
  await page.getByRole("button", { name: "Team" }).click();
  if (!(await page.getByRole("button", { name: "Members" }).count())) {
    await page.getByLabel("Name").fill("Research");
    await page.getByRole("button", { name: "Create workspace" }).click();
  }
  await page.getByRole("button", { name: "Members" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByRole("combobox", { name: "Role", exact: true }).selectOption({ label: role });
  await page.getByRole("button", { name: "Invite" }).click();
  return page.getByLabel("Invitation link").inputValue();
}

/** Someone with no account opens an invitation link and makes one. */
async function join(link, name) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(link);
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("New password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create my account" }).click();
  await page.getByRole("button", { name: "Sign out" }).waitFor();
  return { context, page };
}

test("an invitation link makes an account that has the invited role and no more", { skip: noSecureCookie }, async () => {
  const { base } = await start();
  const boss = await owner(base);
  const link = await invite(boss.page, "bo@example.com", "Viewer: read results");
  assert.match(link, /\/accept-invitation#token=/);

  const bo = await join(link, "Bo");
  await bo.page.getByText("Bo", { exact: true }).first().waitFor();
  // The workspace is there, and its role is the invited one.
  await bo.page.getByLabel("Workspace").selectOption({ label: "Research (viewer)" });

  // A survey made by the owner in that workspace can be read by the viewer but not changed or answered for.
  await boss.page.getByRole("button", { name: "Back to surveys" }).click();
  await boss.page.getByLabel("Workspace").selectOption({ label: "Research (owner)" });
  await boss.page.getByRole("button", { name: "New survey" }).click();
  await boss.page.getByRole("button", { name: "Blank survey" }).click();
  const saved = boss.page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes("/surveys/"));
  await boss.page.getByRole("button", { name: "Save", exact: true }).click();
  const id = new URL((await saved).url()).pathname.split("/").pop();

  await bo.page.reload();
  await bo.page.getByLabel("Workspace").selectOption({ label: "Research (viewer)" });
  await bo.page.getByRole("cell", { name: "Untitled survey" }).waitFor();
  assert.equal((await call(bo.page, "GET", `/surveys/${id}/responses`)).status, 200, "a viewer reads the results");
  assert.equal((await call(bo.page, "PUT", `/surveys/${id}`, { schemaVersion: 1, id, title: "Mine now", pages: [{ id: "p", elements: [] }] })).status, 403);
  assert.equal((await call(bo.page, "DELETE", `/surveys/${id}`)).status, 403);
  assert.equal((await call(bo.page, "POST", `/surveys/${id}/publish`)).status, 403);

  // The owner raises the role in Members; the viewer can then change the survey.
  await boss.page.getByRole("button", { name: "Team" }).click();
  await boss.page.getByRole("button", { name: "Members" }).click();
  await boss.page.getByRole("combobox", { name: "Role of Bo" }).selectOption({ label: "Editor" });
  await boss.page.waitForFunction(() => document.querySelector('select[aria-label="Role of Bo"]')?.value === "editor");
  await bo.page.reload();
  await bo.page.getByLabel("Workspace").selectOption({ label: "Research (editor)" });
  assert.equal((await call(bo.page, "PUT", `/surveys/${id}`, { schemaVersion: 1, id, title: "Bo's title", pages: [{ id: "p", elements: [] }] })).status, 200);

  // Removed, Bo is out of the workspace.
  await boss.page.getByRole("button", { name: "Remove Bo" }).click(); // the first press arms it
  await boss.page.getByRole("button", { name: "Remove Bo" }).click();
  await boss.page.getByRole("cell", { name: "Bo", exact: true }).waitFor({ state: "detached" });
  assert.equal((await call(bo.page, "GET", `/surveys/${id}/responses`)).status, 403, "a removed member reads nothing");
  await bo.context.close();
  await boss.context.close();
});

test("a password reset link sets a new password once, and the old password stops working", { skip: noSecureCookie }, async () => {
  const { base } = await start();
  const boss = await owner(base);
  const bo = await join(await invite(boss.page, "bo@example.com", "Editor: surveys and results"), "Bo");
  await bo.context.close();

  const [workspace] = (await call(boss.page, "GET", "/workspaces")).body.items;
  const members = (await call(boss.page, "GET", `/workspaces/${workspace.id}/members`)).body.items;
  const member = members.find((m) => m.user.email === "bo@example.com");
  assert.ok(member, JSON.stringify(members));
  const made = await call(boss.page, "POST", `/users/${member.user.id}/password-reset`);
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.match(made.body.link, /\/app#reset=/);

  const guest = await browser.newContext();
  const page = await guest.newPage();
  await page.goto(made.body.link);
  await page.getByRole("heading", { name: "Set a new password" }).waitFor();
  await page.getByLabel("New password").fill("a different long password");
  await page.getByRole("button", { name: "Save the password" }).click();
  // The link signs the person in with the new password; signing out shows what each password does.
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("heading", { name: "Sign in" }).waitFor();

  await page.getByLabel("Email").fill("bo@example.com");
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: /\S/ }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Sign out" }).count(), 0, "the old password is refused");
  await page.getByLabel("Password").fill("a different long password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "Sign out" }).waitFor();

  // The link works once.
  const again = await (await browser.newContext()).newPage();
  await again.goto(made.body.link);
  await again.getByLabel("New password").fill("yet another long password");
  await again.getByRole("button", { name: "Save the password" }).click();
  await again.getByRole("alert").filter({ hasText: /\S/ }).waitFor();
  assert.equal(await again.getByRole("heading", { name: "Sign in" }).count(), 0, "a used link does not lead to sign-in");
  await again.context().close();
  await guest.close();
  await boss.context.close();
});

test("a session that has run out sends the user back to sign in", { skip: noSecureCookie }, async () => {
  const { base } = await start({ sessionSeconds: 2 });
  const boss = await owner(base);
  await boss.page.waitForTimeout(3000);
  await boss.page.reload();
  await boss.page.getByRole("heading", { name: "Sign in" }).waitFor();
  assert.equal(await boss.page.getByRole("button", { name: "New survey" }).count(), 0);
  assert.equal((await call(boss.page, "GET", "/surveys")).status, 401);
  await boss.context.close();
});

test("an API token is shown once, works for scripts with its role, and stops when revoked", { skip: noSecureCookie }, async () => {
  const { app, base } = await start();
  const boss = await owner(base);
  await boss.page.getByRole("button", { name: "Team" }).click();
  await boss.page.getByRole("button", { name: "API tokens" }).click();
  await boss.page.getByLabel("Name", { exact: true }).fill("CI");
  await boss.page.getByRole("combobox", { name: "Role" }).selectOption({ label: "Viewer: read results" });
  await boss.page.getByRole("button", { name: "Create token" }).click();
  const token = await boss.page.locator(".kv-dash-token-value").inputValue();
  assert.ok(token.length > 20, `a token: ${token}`);

  const asScript = (method, path) => app.request(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}` } });
  assert.equal((await asScript("GET", "/surveys")).status, 200);
  await call(boss.page, "PUT", "/surveys/kept", { schemaVersion: 1, id: "kept", title: "Kept", pages: [{ id: "p", elements: [] }] });
  const refused = (await asScript("DELETE", "/surveys/kept")).status;
  assert.ok(refused === 401 || refused === 403, `a viewer token cannot delete (${refused})`);
  assert.equal((await call(boss.page, "GET", "/surveys/kept")).status, 200);

  // It is not shown again after a reload; the list has the name.
  await boss.page.reload();
  await boss.page.getByRole("button", { name: "Team" }).click();
  await boss.page.getByRole("button", { name: "API tokens" }).click();
  await boss.page.getByRole("cell", { name: "CI", exact: true }).waitFor();
  assert.equal(await boss.page.getByText(token).count(), 0);

  await boss.page.getByRole("button", { name: /^Revoke/ }).click();
  await boss.page.getByRole("button", { name: /^Revoke/ }).click().catch(() => {}); // a second press if the first only armed it
  await boss.page.getByText(/revoked/i).first().waitFor();
  assert.equal((await asScript("GET", "/surveys")).status, 401);
  await boss.context.close();
});

test("the audit log lists what was done, narrows to one action, and downloads as CSV", { skip: noSecureCookie }, async () => {
  const { base } = await start();
  const boss = await owner(base);
  await call(boss.page, "PUT", "/surveys/logged", { schemaVersion: 1, id: "logged", title: "Logged", pages: [{ id: "p", elements: [] }] });
  await boss.page.getByRole("button", { name: "Team" }).click();
  await boss.page.getByRole("button", { name: "Audit log" }).click();
  await boss.page.getByRole("cell", { name: "account:setup" }).waitFor();
  await boss.page.getByRole("cell", { name: "logged", exact: true }).first().waitFor();

  await boss.page.getByLabel("Action").fill("account:setup");
  await boss.page.getByRole("button", { name: "Search" }).click();
  await boss.page.waitForFunction(() => ![...document.querySelectorAll("td")].some((td) => td.textContent === "logged"));
  assert.equal(await boss.page.getByRole("cell", { name: "account:setup" }).count(), 1);

  const download = boss.page.waitForEvent("download");
  await boss.page.getByRole("link", { name: "Download CSV" }).click();
  const csv = readFileSync(await (await download).path(), "utf8");
  assert.match(csv, /account:setup/);
  assert.doesNotMatch(csv, /survey:write/, "the file holds the filtered rows");
  await boss.context.close();
});
