// What a survey's owner and a respondent do, end to end in a real browser: build and publish in /app, answer on the
// hosted page (also on a phone), and read the result in the dashboard. Run with `pnpm test:e2e` after `pnpm build`.
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { serve } from "@hono/node-server";
import * as playwright from "playwright";
import { noPageErrors, watched } from "../../../../scripts/e2e-watch.mjs";
import { createApp, createSqliteDb, drizzleRepository, openAccess } from "../../dist/index.js";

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

test("a survey built in the editor, published and answered shows up in the results", async () => {
  const owner = await browser.newPage();
  owner.on("dialog", (d) => d.accept()); // "Published: …"
  await owner.goto(`${base}/app`);
  await owner.getByRole("button", { name: "New survey" }).click();
  await owner.getByRole("button", { name: "Blank survey" }).click();
  await owner.getByRole("button", { name: "text", exact: true }).click();
  const saved = owner.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes("/surveys/"));
  await owner.getByRole("button", { name: "Save", exact: true }).click();
  const id = new URL((await saved).url()).pathname.split("/").pop();
  await owner.getByRole("button", { name: "Back to surveys" }).click();
  const published = owner.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith(`/surveys/${id}/publish`));
  await owner.getByRole("button", { name: "Publish" }).click();
  assert.ok((await published).ok());

  const guest = await browser.newPage();
  await guest.goto(`${base}/s/${id}`);
  await guest.getByRole("textbox").first().fill("Ana");
  await guest.getByRole("button", { name: "Submit" }).click();
  await guest.getByText("Thank you!").waitFor();
  assert.equal((await (await app.request(`${base}/surveys/${id}/responses`)).json()).total, 1);

  await owner.getByRole("button", { name: "Results" }).click();
  await owner.getByText("Ana").first().waitFor();
  await owner.close();
  await guest.close();
});

test("a phone can fill in a survey with several kinds of question, and the page does not scroll sideways", async () => {
  const id = "phone";
  const put = await app.request(`${base}/surveys/${id}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      schemaVersion: 1,
      id,
      title: "On a phone",
      pages: [
        {
          id: "p1",
          elements: [
            { id: "name", type: "text", title: "Your name", required: true },
            { id: "mail", type: "text", inputType: "email", title: "Your email" },
            { id: "age", type: "text", inputType: "number", title: "Your age" },
            { id: "like", type: "single-choice", title: "Do you like it?", choices: [{ value: "y", label: "Yes" }, { value: "n", label: "No" }] },
            { id: "why", type: "multiple-choice", title: "Why?", choices: [{ value: "a", label: "Price" }, { value: "b", label: "Quality" }] },
            { id: "stars", type: "rating", title: "Stars" },
            { id: "note", type: "comment", title: "Anything else?" },
          ],
        },
      ],
    }),
  });
  assert.ok(put.ok);
  assert.ok((await app.request(`${base}/surveys/${id}/publish`, { method: "POST" })).ok);
  const context = await browser.newContext({ viewport: { width: 375, height: 667 }, hasTouch: true });
  const page = await context.newPage();
  await page.goto(`${base}/s/${id}`);
  await page.getByLabel("Your name").fill("Bo");
  await page.getByLabel("Your email").fill("bo@example.com");
  await page.getByLabel("Your age").fill("41");
  await page.getByLabel("Yes").check();
  await page.getByLabel("Quality").check();
  await page.getByLabel("Anything else?").fill("Nice");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 0, `the page is ${overflow}px wider than the screen`);
  await page.getByRole("button", { name: "Submit" }).click();
  await page.getByText("Thank you!").waitFor();
  const [stored] = (await (await app.request(`${base}/surveys/${id}/responses`)).json()).items;
  assert.equal(stored.answers.name, "Bo");
  assert.equal(stored.answers.like, "y");
  assert.deepEqual(stored.answers.why, ["b"]);
  assert.equal(String(stored.answers.age), "41");
  await context.close();
});
