// The editor in /app, in a real browser: every kind of question from the palette, undo and redo from the keyboard,
// the JSON tab both ways, reordering without a mouse, translations, themes, the issues list, templates, the library and
// the share panel. Run with `pnpm test:e2e` after `pnpm build`.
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

/** A new blank survey in the editor, on a screen wide enough for the three panes. */
async function blank() {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  await page.goto(`${base}/app`);
  await page.getByRole("button", { name: "New survey" }).click();
  await page.getByRole("button", { name: "Blank survey" }).click();
  await page.getByRole("heading", { name: "Properties" }).waitFor();
  return page;
}

/** Saves, and returns the id the survey was saved under. */
async function save(page) {
  const saved = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes("/surveys/"));
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const response = await saved;
  assert.ok(response.ok(), await response.text());
  return new URL(response.url()).pathname.split("/").pop();
}
const stored = async (id) => (await app.request(`${base}/surveys/${id}?draft=true`)).json();
/** The question titles in the outline, in order. */
const outline = (page) => page.locator("nav[aria-label='Survey outline'] .kv-outline-select").evaluateAll((buttons) => buttons.map((b) => b.textContent.replace(/^\S+\s/, "")));

test("every kind of question in the palette can be added, shows in the preview and is saved", async () => {
  const page = await blank();
  const palette = await page.locator(".kv-editor-palette button").allTextContents();
  assert.ok(palette.includes("text") && palette.includes("signature") && palette.includes("Likert scale"), palette.join(", "));
  const before = (await outline(page)).length;
  for (const kind of palette) await page.getByRole("button", { name: kind, exact: true }).first().click();
  // The preview has the survey stylesheet: a hotspot's areas stay inside their picture instead of floating over the toolbar.
  assert.equal(await page.locator(".kv-hotspot").first().evaluate((stage) => getComputedStyle(stage).position), "relative");
  // A panel brings a first question of its own, so there can be more than one element per kind.
  assert.ok((await outline(page)).length >= before + palette.length, `each kind added an element: ${(await outline(page)).length} for ${palette.length} kinds`);
  const id = await save(page);
  const survey = await stored(id);
  const types = new Set(survey.pages.flatMap((p) => p.elements.flatMap((e) => [e.type, ...(e.elements ?? []).map((c) => c.type)])));
  for (const type of ["text", "comment", "single-choice", "rating", "matrix", "ranking", "file", "signature", "location", "panel"]) assert.ok(types.has(type), `${type} is in the saved survey`);
  await page.close();
});

test("undo and redo work from the toolbar and the keyboard", async () => {
  const page = await blank();
  assert.equal((await outline(page)).length, 0);
  await page.getByRole("button", { name: "text", exact: true }).click();
  await page.getByRole("button", { name: "rating", exact: true }).click();
  assert.equal((await outline(page)).length, 2);
  await page.getByRole("button", { name: "Undo" }).click();
  assert.equal((await outline(page)).length, 1);
  await page.getByRole("button", { name: "Redo" }).click();
  assert.equal((await outline(page)).length, 2);
  // From the keyboard, with the focus in the outline rather than in a field.
  await page.getByRole("button", { name: /^rating Question/ }).focus();
  await page.keyboard.press("Control+z");
  assert.equal((await outline(page)).length, 1);
  await page.locator(".kv-outline-select").first().focus(); // the focused button went with the undone question
  await page.keyboard.press("Control+z");
  assert.equal((await outline(page)).length, 0);
  assert.equal(await page.getByRole("button", { name: "Undo" }).isDisabled(), true);
  await page.getByRole("button", { name: "Redo" }).focus();
  await page.keyboard.press("Control+Shift+z");
  assert.equal((await outline(page)).length, 1);
  await page.getByRole("button", { name: "Redo" }).focus();
  await page.keyboard.press("Control+y");
  assert.equal((await outline(page)).length, 2);
  assert.equal(await page.getByRole("button", { name: "Redo" }).isDisabled(), true);
  await page.close();
});

test("the JSON tab shows the survey, and a change there or in the design shows in the other", async () => {
  const page = await blank();
  await page.getByRole("button", { name: "text", exact: true }).click();
  await page.getByRole("tab", { name: "JSON" }).click();
  const json = page.getByRole("textbox", { name: "Survey JSON" });
  const survey = JSON.parse(await json.inputValue());
  assert.equal(survey.title, "Untitled survey");
  assert.equal(survey.pages[0].elements[0].type, "text");

  // A title typed as JSON is the title in the design; invalid JSON is refused and keeps the last good survey.
  survey.title = "Typed as JSON";
  await json.fill(JSON.stringify(survey, null, 2));
  await page.getByRole("tab", { name: "Design" }).click();
  await page.getByRole("heading", { name: "Typed as JSON" }).waitFor();
  await page.getByRole("tab", { name: "JSON" }).click();
  await json.fill("{ not json");
  await page.getByRole("tab", { name: "Design" }).click();
  await page.getByRole("heading", { name: "Typed as JSON" }).waitFor();
  await page.getByRole("button", { name: "boolean", exact: true }).click();
  await page.getByText("Fix the JSON before adding.").waitFor();
  assert.deepEqual(await outline(page), ["Question 1"], "nothing was added while the JSON is broken");

  // Fixed, the design takes questions again and the JSON tab has them.
  await page.getByRole("tab", { name: "JSON" }).click();
  await json.fill(JSON.stringify(survey, null, 2));
  await page.getByRole("tab", { name: "Design" }).click();
  await page.getByRole("button", { name: "boolean", exact: true }).click();
  await page.getByRole("tab", { name: "JSON" }).click();
  await page.waitForFunction(() => { try { return JSON.parse(document.querySelector("textarea[aria-label='Survey JSON']").value).pages[0].elements.length === 2; } catch { return false; } });
  assert.deepEqual(JSON.parse(await json.inputValue()).pages[0].elements.map((e) => e.type), ["text", "boolean"]);
  const id = await save(page);
  assert.equal((await stored(id)).title, "Typed as JSON");
  await page.close();
});

test("questions are moved, duplicated and deleted from the outline with the buttons", async () => {
  const page = await blank();
  for (const kind of ["text", "rating", "boolean"]) await page.getByRole("button", { name: kind, exact: true }).click();
  const titles = await outline(page);
  assert.equal(titles.length, 3);
  const [first, second, third] = titles;
  await page.getByRole("button", { name: `Move ${third} up` }).click();
  assert.deepEqual(await outline(page), [first, third, second]);
  await page.getByRole("button", { name: `Move ${first} down` }).click();
  assert.deepEqual(await outline(page), [third, first, second]);
  await page.getByRole("button", { name: `Duplicate ${second}` }).click();
  assert.equal((await outline(page)).length, 4);
  await page.getByRole("button", { name: `Delete ${first}` }).click();
  assert.equal((await outline(page)).length, 3);
  assert.ok(!(await outline(page)).includes(first));
  // The same, undone.
  await page.getByRole("button", { name: "Undo" }).click();
  assert.equal((await outline(page)).length, 4);
  await page.close();
});

/** What the hosted page does with a published survey: opened in a page of its own. */
async function hosted(id, query = "") {
  assert.ok((await app.request(`${base}/surveys/${id}/publish`, { method: "POST" })).ok);
  const page = await browser.newPage();
  await page.goto(`${base}/s/${id}${query}`);
  return page;
}

test("a language added in Translations, with the title translated, is what the survey shows in that language", async () => {
  const page = await blank();
  await page.getByRole("button", { name: "text", exact: true }).click();
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("Your name");
  await page.getByRole("tab", { name: "Translations" }).click();
  await page.getByLabel("Language to add").fill("de");
  await page.getByRole("button", { name: "Add language" }).click();
  await page.getByText(/\d+ missing/).waitFor();
  const missing = async () => Number(/(\d+) missing/.exec(await page.getByText(/\d+ missing/).innerText())[1]);
  const before = await missing();
  await page.getByRole("textbox", { name: "survey.title in de" }).fill("Deutsche Umfrage");
  await page.getByRole("textbox", { name: "q1.title in de" }).fill("Ihr Name");
  assert.equal(await missing(), before - 2, "each translation is counted off");
  const id = await save(page);
  const survey = await stored(id);
  assert.ok(survey.locales.includes("de"), JSON.stringify(survey.locales));

  const german = await hosted(id, "?lang=de");
  await german.getByLabel("Ihr Name").waitFor();
  await german.getByRole("heading", { name: "Deutsche Umfrage" }).waitFor();
  await german.getByRole("button", { name: "Absenden" }).waitFor();
  const english = await browser.newPage();
  await english.goto(`${base}/s/${id}?lang=en`);
  await english.getByLabel("Your name").waitFor();
  await english.getByRole("button", { name: "Submit" }).waitFor();
  await english.close();
  await german.close();
  await page.close();
});

test("the issues tab lists what stops a survey from being saved, and goes empty when it is fixed", async () => {
  const page = await blank();
  await page.getByRole("button", { name: "text", exact: true }).click();
  assert.equal(await page.getByRole("button", { name: "Save", exact: true }).isEnabled(), true);
  const title = page.getByRole("textbox", { name: "Title", exact: true });
  await title.fill("");
  await page.getByRole("tab", { name: "Issues" }).click();
  await page.getByText(/title: Too small/).waitFor();
  assert.equal(await page.getByRole("button", { name: "Save", exact: true }).isDisabled(), true, "a survey with an issue is not saved");
  await page.getByRole("tab", { name: "Design" }).click();
  await title.fill("Back again");
  await page.getByRole("tab", { name: "Issues" }).click();
  assert.equal(await page.getByText(/Too small/).count(), 0);
  assert.equal(await page.getByRole("button", { name: "Save", exact: true }).isEnabled(), true);
  await page.close();
});

test("a question shown only when another has an answer is hidden on the hosted page until it does", async () => {
  const page = await blank();
  await page.getByRole("button", { name: "single-choice", exact: true }).click();
  await page.getByRole("button", { name: "text", exact: true }).click();
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("Why?");
  await page.getByRole("button", { name: "Show only when…" }).click();
  await page.getByRole("combobox", { name: "Value" }).selectOption({ label: "Option B" });
  await page.getByText('Question 1 is "Option B"').waitFor();
  const id = await save(page);
  assert.deepEqual((await stored(id)).pages[0].elements[1].visibleIf, { question: "q1", op: "eq", value: "b" });

  const guest = await hosted(id);
  await guest.getByRole("radio", { name: "Option A" }).waitFor();
  assert.equal(await guest.getByLabel("Why?").isVisible(), false);
  await guest.getByRole("radio", { name: "Option B" }).check();
  await guest.getByLabel("Why?").waitFor();
  await guest.getByRole("radio", { name: "Option A" }).check();
  await guest.getByLabel("Why?").waitFor({ state: "hidden" });
  await guest.close();
  await page.close();
});

test("a theme chosen in the editor is saved with the survey and is what the hosted page looks like", async () => {
  const page = await blank();
  await page.getByRole("button", { name: "text", exact: true }).click();
  await page.getByRole("tab", { name: "Theme" }).click();
  await page.getByRole("combobox", { name: "Preset" }).selectOption({ label: "dark" }).catch(() => page.getByRole("combobox", { name: "Preset" }).selectOption("dark"));
  await page.getByRole("textbox", { name: "JSON (settings.theme)" }).waitFor();
  assert.match(await page.getByRole("textbox", { name: "JSON (settings.theme)" }).inputValue(), /dark/);
  const id = await save(page);
  assert.match(JSON.stringify((await stored(id)).settings?.theme), /dark/);

  const guest = await hosted(id);
  await guest.getByLabel("Question 1").waitFor();
  const text = await guest.locator("form.kv-survey").evaluate((form) => getComputedStyle(form).color);
  const [r, g, b] = text.match(/\d+/g).map(Number);
  assert.ok((r + g + b) / 3 > 128, `dark theme, light text: ${text}`);
  await guest.close();

  await page.getByRole("tab", { name: "Theme" }).click();
  await page.getByRole("textbox", { name: "color-primary", exact: true }).fill("#ff0000");
  await page.getByRole("button", { name: "Reset to the default look" }).click();
  assert.match(await page.getByRole("textbox", { name: "JSON (settings.theme)" }).inputValue(), /light/);
  await page.close();
});

test("a template and a spreadsheet each make a survey, and a question can be kept in the library and used again", async () => {
  const page = await blank();
  await page.getByRole("tab", { name: "Templates" }).click();
  await page.getByRole("button", { name: "Use Customer feedback" }).click();
  await page.getByRole("tab", { name: "Design" }).click();
  await page.getByRole("heading", { name: "How are we doing?" }).first().waitFor();
  assert.ok((await outline(page)).length >= 2);

  // A list of questions in a CSV file.
  await page.getByRole("tab", { name: "Templates" }).click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Spreadsheet" }).click();
  await (await chooser).setFiles({ name: "questions.csv", mimeType: "text/csv", buffer: Buffer.from("Question,Type,Choices,Required\nYour name,text,,yes\nYour colour,single-choice,Red|Green,no\n") });
  await page.getByText("read as a list of questions: 2 questions").waitFor();
  await page.getByRole("button", { name: "Use this survey" }).click();
  await page.getByRole("tab", { name: "Design" }).click();
  await page.getByRole("button", { name: /^text Your name$/ }).waitFor();
  await page.getByRole("button", { name: /^single-choice Your colour$/ }).waitFor();
  assert.equal((await outline(page)).length, 2);

  // The library keeps a question for other surveys.
  await page.getByRole("button", { name: /^single-choice Your colour$/ }).click();
  await page.getByRole("tab", { name: "Library" }).click();
  await page.getByRole("textbox", { name: "Name in the library" }).fill("Colour question");
  await page.getByRole("button", { name: "Save the selected question" }).click();
  await page.getByText("Colour question").first().waitFor();
  const other = await blank();
  await other.getByRole("tab", { name: "Library" }).click();
  await other.getByText("Colour question").first().waitFor();
  await other.getByRole("button", { name: "Add to survey", exact: true }).click();
  await other.getByRole("tab", { name: "Design" }).click();
  await other.getByRole("button", { name: /^single-choice Your colour$/ }).waitFor();
  await other.close();
  await page.close();
});

test("the share panel gives a link that opens the survey, snippets that name it and a QR code", async () => {
  const page = await blank();
  await page.getByRole("button", { name: "text", exact: true }).click();
  const id = await save(page);
  await page.getByRole("tab", { name: "Theme" }).click();
  const link = await page.getByRole("textbox", { name: "Link snippet", exact: true }).inputValue();
  assert.equal(link, `${base}/s/${id}`);
  assert.equal(await page.getByRole("img", { name: "QR code" }).isVisible(), true);
  assert.match(await page.getByRole("link", { name: "Download SVG" }).getAttribute("href"), /^data:image\/svg\+xml/);
  const snippets = await page.locator("textarea[aria-label], input[aria-label]").evaluateAll((els) => els.map((e) => e.value).filter((v) => /data-kvesto-survey|embed\.js|iframe/.test(v)));
  assert.ok(snippets.length >= 1 && snippets.every((s) => s.includes(id)), JSON.stringify(snippets));
  const guest = await hosted(id);
  await guest.getByLabel("Question 1").waitFor();
  await guest.close();
  await page.close();
});

test("versions: publish with a note, compare with the draft, publish again and go back to the first", async () => {
  const page = await blank();
  await page.getByRole("button", { name: "text", exact: true }).click();
  const id = await save(page);
  await page.getByRole("tab", { name: "Versions" }).click();
  await page.getByRole("textbox", { name: "Note for the new version" }).fill("first cut");
  await page.getByRole("button", { name: "Publish the draft" }).click();
  await page.getByText("Version 1", { exact: true }).waitFor();

  await page.getByRole("tab", { name: "Design" }).click();
  await page.getByRole("button", { name: "rating", exact: true }).click();
  await save(page);
  await page.getByRole("tab", { name: "Versions" }).click();
  await page.getByRole("button", { name: "Compare with the draft" }).click();
  await page.getByText("Changes from version 1 to the survey as edited now:").waitFor();
  assert.equal(await page.getByText(/added$/).count(), 1);
  await page.getByRole("button", { name: "Publish the draft" }).click();
  await page.getByText("Version 2", { exact: true }).waitFor();

  // Respondents see the latest published version: two questions.
  const guest = await hosted(id);
  await guest.getByLabel("Question 1").waitFor();
  assert.equal(await guest.locator(".kv-question").count(), 2);
  await guest.close();

  // Going back asks twice, then the draft is the first version again.
  await page.locator("li", { hasText: "Version 1" }).getByRole("button", { name: "Go back to this version" }).click();
  await page.getByRole("button", { name: "Yes, go back to version 1" }).click();
  await page.getByRole("tab", { name: "Design" }).click();
  await page.waitForFunction(() => document.querySelectorAll("nav[aria-label='Survey outline'] .kv-outline-select").length === 1);
  assert.equal((await stored(id)).pages.flatMap((p) => p.elements).length, 1);
  await page.close();
});

test("live editing carries on when the server restarts: an edit made while it was down reaches the other editor", async () => {
  const id = "live-restart";
  await app.request(`${base}/surveys/${id}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ schemaVersion: 1, id, title: "Restarting together", pages: [{ id: "p1", elements: [] }] }),
  });
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const open = async () => {
    const page = await context.newPage();
    await page.goto(`${base}/app`);
    await page.getByRole("row", { name: /Restarting together/ }).getByRole("button", { name: "Edit" }).click();
    await page.getByText("Live", { exact: true }).waitFor();
    return page;
  };
  const elements = async (page) => {
    await page.getByRole("tab", { name: "JSON" }).click();
    return JSON.parse(await page.getByLabel("Survey JSON").inputValue()).pages[0].elements.map((e) => e.type);
  };
  const [a, b] = [await open(), await open()];

  const port = api.address().port;
  api.closeAllConnections?.();
  await new Promise((resolve) => api.close(resolve));
  // Nobody has sent anything, and the badge still says the editors are not together.
  await b.getByText("Reconnecting…").waitFor({ timeout: 20000 });
  await a.getByRole("button", { name: "text", exact: true }).click();
  api = await new Promise((resolve) => {
    const s = serve({ fetch: app.fetch, port, hostname: "127.0.0.1" }, () => resolve(s));
  });

  await b.getByRole("tab", { name: "JSON" }).click();
  await b.waitForFunction(() => JSON.parse(document.querySelector('[aria-label="Survey JSON"]').value).pages[0].elements.length === 1, null, { timeout: 30000 });
  assert.deepEqual(await elements(b), ["text"]);
  assert.deepEqual(await elements(a), ["text"]);
  await b.getByText("Live", { exact: true }).waitFor();
  // And the editors keep working together after it.
  await b.getByRole("tab", { name: "Design" }).click();
  await b.getByRole("button", { name: "rating", exact: true }).click();
  await a.waitForFunction(() => JSON.parse(document.querySelector('[aria-label="Survey JSON"]').value).pages[0].elements.length === 2, null, { timeout: 30000 });
  await context.close();
});
