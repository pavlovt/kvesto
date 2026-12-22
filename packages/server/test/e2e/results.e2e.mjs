// What the owner of a survey does with its responses, in a real browser: read the results, narrow them down, open a
// response, download the CSV, and share a report that works for someone with no account. Run with `pnpm test:e2e`
// after `pnpm build`.
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { serve } from "@hono/node-server";
import * as playwright from "playwright";
import { noPageErrors, watched } from "../../../../scripts/e2e-watch.mjs";
import { apiKeyAuth, createApp, createSqliteDb, drizzleRepository } from "../../dist/index.js";

const KEY = "e2e-admin-key-for-the-results-tests";
let api;
let browser;
let base;
let app;

const survey = {
  schemaVersion: 1,
  id: "poll",
  title: "Colour poll",
  settings: { reportMinimum: 3 },
  pages: [
    {
      id: "p1",
      elements: [
        { id: "colour", type: "single-choice", title: "Favourite colour", choices: [{ value: "red", label: "Red" }, { value: "green", label: "Green" }, { value: "blue", label: "Blue" }] },
        { id: "why", type: "comment", title: "Why that one?" },
      ],
    },
  ],
};
// Three red, two green and one blue: only the red group reaches the report's minimum of three.
const votes = [["red", "Like fire"], ["red", "Like roses"], ["red", "Like a fox"], ["green", "Like grass"], ["green", "Like frogs"], ["blue", "Like the sea"]];

before(async () => {
  app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: apiKeyAuth({ keys: [KEY] }), app: true });
  api = await new Promise((resolve) => {
    const s = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, () => resolve(s));
  });
  base = `http://127.0.0.1:${api.address().port}`;
  const admin = { "content-type": "application/json", authorization: `Bearer ${KEY}` };
  assert.ok((await app.request(`${base}/surveys/poll`, { method: "PUT", headers: admin, body: JSON.stringify(survey) })).ok);
  const published = await app.request(`${base}/surveys/poll/publish`, { method: "POST", headers: { authorization: admin.authorization } });
  assert.ok(published.ok, await published.text());
  for (const [colour, why] of votes) {
    const sent = await app.request(`${base}/surveys/poll/responses`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ answers: { colour, why } }) });
    assert.equal(sent.status, 201);
  }
  browser = watched(await playwright[process.env.KVESTO_E2E_BROWSER ?? "chromium"].launch());
});

afterEach(noPageErrors);

after(async () => {
  await browser?.close();
  api?.close();
});

/** The owner, signed in with the admin key, on the results of a survey (the poll unless another is named). */
async function results(context, id = "poll", count = 6) {
  const open = async () => {
    const page = await context.newPage();
    await page.goto(`${base}/app#/results/${id}`);
    return page;
  };
  let page = await open();
  try {
    await page.getByPlaceholder("Admin key").fill(KEY, { timeout: 15_000 });
  } catch (e) {
    // Firefox only: now and then the app page never finishes loading, also after `goto` came back (see e2e-watch.mjs).
    // One new page; a second hang fails.
    if (process.env.KVESTO_E2E_BROWSER !== "firefox" || e?.name !== "TimeoutError") throw e;
    await page.close();
    page = await open();
    await page.getByPlaceholder("Admin key").fill(KEY);
  }
  await page.getByRole("button", { name: "Use key" }).click();
  await page.getByText(`${count} responses`).waitFor();
  return page;
}

/** A survey of its own with `n` responses, so that a test can change them. */
async function seed(id, n, extra = {}) {
  const admin = { "content-type": "application/json", authorization: `Bearer ${KEY}` };
  assert.ok((await app.request(`${base}/surveys/${id}`, { method: "PUT", headers: admin, body: JSON.stringify({ ...survey, id, title: `Survey ${id}`, ...extra }) })).ok);
  assert.ok((await app.request(`${base}/surveys/${id}/publish`, { method: "POST", headers: { authorization: admin.authorization } })).ok);
  for (let i = 0; i < n; i++) {
    const colour = ["red", "green", "blue"][i % 3];
    const sent = await app.request(`${base}/surveys/${id}/responses`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ answers: { colour, why: `Reason ${String(i).padStart(2, "0")}` } }) });
    assert.equal(sent.status, 201);
  }
}

test("the results open with the summary, a filter narrows them, a response opens and the CSV holds what is shown", async () => {
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await results(context);
  await page.getByRole("heading", { name: "Favourite colour" }).waitFor();

  // The filter by answer changes the count, the table and the file.
  await page.getByLabel("Question to filter by").selectOption({ label: "Favourite colour" });
  await page.getByLabel("Answer to filter by").selectOption({ label: "Red" });
  await page.getByText("3 responses").waitFor();
  await page.getByRole("button", { name: "Table" }).click();
  await page.getByRole("button", { name: /^Open response / }).first().waitFor();
  assert.equal(await page.getByRole("button", { name: /^Open response / }).count(), 3);
  assert.equal(await page.getByText("Like the sea").count(), 0);

  await page.getByRole("button", { name: /^Open response / }).first().click();
  const detail = page.getByRole("region", { name: /^Response / });
  await detail.waitFor();
  assert.match(await detail.innerText(), /Like (fire|roses|a fox)/);
  await detail.getByRole("button", { name: "Close" }).click();

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "CSV", exact: true }).click();
  const csv = readFileSync(await (await download).path(), "utf8").replace(/^\uFEFF/, "").trim().split(/\r?\n/);
  assert.equal(csv.length, 4, `a header and the three red responses: ${csv.join(" | ")}`);
  assert.ok(csv.slice(1).every((line) => /red/i.test(line) && !/green|blue/i.test(line)), csv.join(" | "));

  // Clearing the filter brings everything back.
  await page.getByLabel("Question to filter by").selectOption({ label: "Any question" });
  await page.getByText("6 responses").waitFor();
  await context.close();
});

test("a shared report opens for someone with no account, and shows counts only, with small groups hidden", async () => {
  const owner = await browser.newContext();
  const page = await results(owner);
  await page.getByRole("button", { name: "Share a read-only report…" }).click();
  await page.getByLabel("Report name", { exact: true }).fill("For the board");
  await page.getByRole("button", { name: "Create link" }).click();
  const shown = await page.locator(".kv-dash-share-link").innerText();
  const link = /(https?:\/\/\S+#report=\S+)/.exec(shown)?.[1];
  assert.ok(link, `a link in: ${shown}`);

  // A second browser with nothing in it: no key, no session.
  const guest = await browser.newContext();
  const report = await guest.newPage();
  await report.goto(link);
  await report.getByRole("heading", { name: "Colour poll" }).waitFor();
  await report.getByText("6 responses. Groups under 3 are not shown.").waitFor();
  const text = await report.locator("body").innerText();
  assert.match(text, /Red\s*3/);
  assert.match(text, /Green\s*hidden/, "the group of two is hidden");
  assert.match(text, /Blue\s*hidden/, "the group of one is hidden");
  for (const [, why] of votes) assert.ok(!text.includes(why), `"${why}" is in a report that must hold counts only`);
  assert.equal(await report.getByRole("button", { name: "CSV" }).count(), 0);

  // Revoked, the link stops working.
  await page.getByRole("button", { name: "Revoke" }).click();
  await report.reload();
  await report.getByText("This link is not valid any more.").waitFor();
  await guest.close();
  await owner.close();
});

test("a response is reviewed: a status, an owner, tags and a note stay with it, and the review filter finds it", async () => {
  await seed("review", 3);
  const context = await browser.newContext();
  const page = await results(context, "review", 3);
  await page.getByRole("button", { name: "Table" }).click();
  await page.getByRole("button", { name: /^Open response / }).first().click();
  const detail = page.getByRole("region", { name: /^Response / });
  await detail.getByRole("button", { name: "Review" }).click();
  await detail.getByRole("combobox", { name: "Status" }).selectOption("approved");
  await detail.getByRole("textbox", { name: "Assigned to" }).fill("ana@example.com");
  await detail.getByRole("textbox", { name: "Assigned to" }).blur();
  await detail.getByRole("textbox", { name: "Tags" }).fill("vip, late");
  await detail.getByRole("textbox", { name: "Tags" }).blur();
  await detail.getByRole("textbox", { name: "Internal note" }).fill("Called back on Monday");
  await detail.getByRole("button", { name: "Add note" }).click();
  await detail.getByText("Called back on Monday").waitFor();
  const id = (await detail.getAttribute("aria-label")).replace("Response ", "");

  // It is all on the server: a reload and a look at the response show it again.
  const stored = await (await app.request(`${base}/surveys/review/responses/${id}/review`, { headers: { authorization: `Bearer ${KEY}` } })).json();
  assert.equal(stored.status, "approved");
  assert.deepEqual([...stored.tags].sort(), ["late", "vip"]);
  assert.equal(stored.assignee, "ana@example.com");
  await page.reload();
  await page.getByText("3 responses").waitFor();
  await page.locator(".kv-dash-filter-status").selectOption("approved");
  await page.getByText("1 responses").waitFor();
  await page.locator(".kv-dash-filter-tag").fill("vip");
  await page.locator(".kv-dash-filter-tag").blur();
  await page.getByText("1 responses").waitFor();
  await page.locator(".kv-dash-filter-tag").fill("nobody");
  await page.locator(".kv-dash-filter-tag").blur();
  await page.getByText("0 responses").waitFor();
  await context.close();
});

test("test responses are made, kept out of the results unless shown, and deleted", async () => {
  await seed("trial", 3);
  const context = await browser.newContext();
  const page = await results(context, "trial", 3);
  await page.getByRole("button", { name: "Fill with test data" }).click();
  await page.getByText(/Added 10 test responses/).waitFor();
  await page.getByText("3 responses").waitFor();
  await page.getByLabel("Show test responses").check();
  await page.getByText("13 responses").waitFor();
  page.on("dialog", (d) => d.accept()); // "Delete the test responses?"
  await page.getByRole("button", { name: "Delete test responses" }).click();
  await page.getByText(/Deleted 10 test responses/).waitFor();
  await page.getByText("3 responses").waitFor();
  assert.equal((await (await app.request(`${base}/surveys/trial/responses`, { headers: { authorization: `Bearer ${KEY}` } })).json()).total, 3, "the real responses are untouched");
  await context.close();
});

test("the table pages, sorts and exports in every file format", async () => {
  await seed("many", 30);
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await results(context, "many", 30);
  await page.getByRole("button", { name: "Table" }).click();
  const opens = page.getByRole("button", { name: /^Open response / });
  await opens.first().waitFor();
  assert.equal(await opens.count(), 25, "a page holds 25 responses");
  await page.getByText("1 of 2").waitFor();
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByText("2 of 2").waitFor();
  // The rows follow the page number a moment later.
  await opens.nth(4).waitFor();
  await opens.nth(5).waitFor({ state: "detached" });
  assert.equal(await opens.count(), 5);
  await page.getByRole("button", { name: "Previous" }).click();

  // Sorted by an answer, the first row is the smallest, then the largest.
  const firstRow = () => page.getByRole("row").nth(1).innerText();
  await page.getByRole("button", { name: "Why that one?" }).click();
  await page.getByRole("row").nth(1).filter({ hasText: /Reason 00/ }).waitFor();
  assert.match(await firstRow(), /Reason 00/);
  await page.getByRole("button", { name: "Why that one?" }).click();
  assert.match(await firstRow(), /Reason 29/);

  for (const [button, extension] of [["Excel", ".xlsx"], ["SPSS", ".sav"], ["Stata", ".dta"], ["CSV", ".csv"]]) {
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: button, exact: true }).click();
    const file = await download;
    assert.ok(file.suggestedFilename().endsWith(extension), `${button}: ${file.suggestedFilename()}`);
    assert.ok(readFileSync(await file.path()).length > 100, `${button} is not empty`);
  }
  await context.close();
});

test("printing the results hides the controls and keeps the answers", async () => {
  const context = await browser.newContext();
  const page = await results(context);
  await page.getByRole("heading", { name: "Favourite colour" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "CSV", exact: true }).isVisible(), true);
  await page.emulateMedia({ media: "print" });
  assert.equal(await page.getByRole("button", { name: "CSV", exact: true }).isVisible(), false, "the buttons stay off the paper");
  assert.equal(await page.getByLabel("Question to filter by").isVisible(), false);
  assert.equal(await page.getByRole("heading", { name: "Favourite colour" }).isVisible(), true);
  assert.equal(await page.getByRole("heading", { name: "Colour poll" }).isVisible(), true);
  await context.close();
});
