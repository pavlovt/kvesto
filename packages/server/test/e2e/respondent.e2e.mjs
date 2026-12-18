// What a respondent does on the hosted page, in a real browser: every kind of question at two sizes, the keyboard
// alone (with axe), pages with skipped logic and a refused page, and files. Run with `pnpm test:e2e` after `pnpm build`.
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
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

const json = { "content-type": "application/json" };
async function publish(survey) {
  assert.ok((await app.request(`${base}/surveys/${survey.id}`, { method: "PUT", headers: json, body: JSON.stringify({ schemaVersion: 1, ...survey }) })).ok);
  assert.ok((await app.request(`${base}/surveys/${survey.id}/publish`, { method: "POST" })).ok);
}
const responses = async (id) => (await (await app.request(`${base}/surveys/${id}/responses`)).json()).items;
const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const abc = [{ value: "a", label: "Apple" }, { value: "b", label: "Banana" }];

test("a survey with every kind of question can be filled in and sent, on a desktop and on a phone", async () => {
  const id = "every";
  await publish({
    id,
    title: "Every kind",
    pages: [
      {
        id: "p1",
        elements: [
          { id: "intro", type: "content", markdown: "Hello, **welcome**." },
          { id: "name", type: "text", title: "Your name", required: true },
          { id: "bio", type: "comment", title: "About you" },
          { id: "fruit", type: "single-choice", title: "Fruit", choices: abc },
          { id: "fruits", type: "multiple-choice", title: "Fruits", choices: abc },
          { id: "pick", type: "dropdown", title: "Pick one", choices: abc },
          { id: "stars", type: "rating", title: "Stars", min: 1, max: 5 },
          { id: "ok", type: "boolean", title: "Fine?" },
          { id: "vol", type: "slider", title: "Volume", min: 0, max: 10 },
          { id: "rank", type: "ranking", title: "Rank them", choices: abc },
          { id: "tags", type: "tags", title: "Tags", choices: abc },
          { id: "split", type: "constant-sum", title: "Split", choices: abc, total: 10 },
          { id: "sig", type: "signature", title: "Sign" },
          { id: "grid", type: "matrix", title: "Matrix", rows: [{ value: "r", label: "Speed" }], columns: abc },
          { id: "multi", type: "multi-text", title: "Contact", items: [{ value: "first", label: "First name" }] },
          { id: "kids", type: "panel", title: "Children", repeat: { min: 1 }, elements: [{ id: "kid", type: "text", title: "Child name" }] },
          { id: "sum", type: "computed", title: "Total", expr: "1 + 1" },
        ],
      },
    ],
  });
  const questions = ["name", "bio", "fruit", "fruits", "pick", "stars", "ok", "vol", "rank", "tags", "split", "sig", "grid", "multi"];

  for (const [label, viewport, touch] of [["a desktop", { width: 1280, height: 800 }, false], ["a phone", { width: 375, height: 667 }, true]]) {
    const context = await browser.newContext({ viewport, hasTouch: touch });
    const page = await context.newPage();
    await page.goto(`${base}/s/${id}`);
    for (const q of questions) await page.locator(`[data-question="${q}"]`).waitFor();
    await page.getByRole("group", { name: "Children" }).waitFor();
    assert.ok((await sideways(page)) <= 0, `${label}: the page scrolls sideways`);

    await page.getByRole("textbox", { name: "Your name", exact: true }).fill(label);
    await page.getByRole("textbox", { name: "About you" }).fill("Some words");
    await page.getByRole("radio", { name: "Banana", exact: true }).first().check();
    await page.getByRole("checkbox", { name: "Apple" }).check();
    await page.getByRole("combobox", { name: "Pick one" }).selectOption({ label: "Banana" });
    await page.getByRole("radio", { name: "4", exact: true }).check();
    await page.getByRole("radio", { name: "Yes", exact: true }).check();
    await page.getByRole("slider", { name: "Volume" }).focus();
    await page.keyboard.press("Home"); // browsers differ in where an untouched slider starts
    await page.getByRole("button", { name: "Move down: Apple" }).click();
    await page.getByRole("spinbutton", { name: "Apple" }).fill("6");
    await page.getByRole("spinbutton", { name: "Banana" }).fill("4");
    await page.getByRole("textbox", { name: "Type your full name to sign" }).fill("Ana Bo");
    await page.getByRole("radio", { name: "Speed: Banana" }).click();
    await page.getByRole("textbox", { name: "First name" }).fill("Ana");
    await page.getByRole("textbox", { name: "Child name" }).fill("Kim");
    await page.getByRole("combobox", { name: "Tags" }).fill("Banana");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Add" }).click();
    await page.getByRole("textbox", { name: "Child name" }).nth(1).fill("Lee");
    assert.ok((await sideways(page)) <= 0, `${label}: the filled page scrolls sideways`);

    await page.getByRole("button", { name: "Submit" }).click();
    await page.getByText("Thank you!").waitFor();
    await context.close();
  }

  const sent = await responses(id);
  assert.equal(sent.length, 2);
  for (const r of sent) {
    const { sig, split, ...rest } = r.answers;
    assert.deepEqual(rest, {
      name: rest.name,
      bio: "Some words",
      fruit: "b",
      fruits: ["a"],
      pick: "b",
      stars: 4,
      ok: true,
      vol: 0,
      rank: ["b", "a"],
      tags: ["b"],
      grid: { r: "b" },
      multi: { first: "Ana" },
      kids: [{ kid: "Kim" }, { kid: "Lee" }],
      sum: 2,
    });
    assert.deepEqual(Object.values(split).map(Number), [6, 4]);
    assert.equal(sig[0].type, "image/png");
  }
  assert.deepEqual(sent.map((r) => r.answers.name).sort(), ["a desktop", "a phone"]);
});

// axe-core is a dev dependency of the core package, which sits next to this one in the workspace.
const AXE = fileURLToPath(new URL("../../../core/node_modules/axe-core/axe.min.js", import.meta.url));

test("a survey can be filled in with the keyboard alone, and axe finds nothing wrong with the page", async () => {
  const id = "keys";
  await publish({
    id,
    title: "By keyboard",
    pages: [
      {
        id: "p1",
        elements: [
          { id: "name", type: "text", title: "Your name", required: true },
          { id: "color", type: "single-choice", title: "Colour", choices: [{ value: "r", label: "Red" }, { value: "g", label: "Green" }] },
          { id: "extras", type: "multiple-choice", title: "Extras", choices: abc },
          { id: "size", type: "dropdown", title: "Size", choices: [{ value: "s", label: "Small" }, { value: "m", label: "Medium" }] },
          { id: "note", type: "comment", title: "A note" },
        ],
      },
    ],
  });
  // The content security policy would stop axe from being injected.
  const context = await browser.newContext({ bypassCSP: true });
  const page = await context.newPage();
  await page.goto(`${base}/s/${id}`);
  await page.getByRole("textbox", { name: "Your name" }).waitFor();

  const focused = () => page.evaluate(() => document.activeElement?.getAttribute("aria-labelledby") ?? document.activeElement?.id ?? document.activeElement?.tagName);
  await page.keyboard.press("Tab");
  assert.match(await focused(), /name/, "the first Tab goes to the first question");
  await page.keyboard.type("Kim");
  await page.keyboard.press("Tab"); // into the radio group
  await page.keyboard.press("ArrowDown"); // Green
  await page.keyboard.press("Tab"); // out of it, onto the first checkbox
  await page.keyboard.press("Space"); // Apple
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab"); // past Banana, onto the dropdown
  await page.keyboard.type("M"); // Medium
  await page.keyboard.press("Tab");
  await page.keyboard.type("Typed, not clicked");
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Submit", "the last Tab reaches Submit");

  // The whole hosted page, its one h1 and landmarks included.
  await page.addScriptTag({ path: AXE });
  assert.equal(await page.getByRole("heading", { level: 1 }).count(), 1, "the survey's title is the page's h1");
  const result = await page.evaluate(() => window.axe.run(document, { resultTypes: ["violations"] }));
  assert.deepEqual(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`), []);

  await page.keyboard.press("Enter");
  await page.getByText("Thank you!").waitFor();
  const [stored] = await responses(id);
  assert.deepEqual(stored.answers, { name: "Kim", color: "g", extras: ["a"], size: "m", note: "Typed, not clicked" });
  await context.close();
});

test("a survey of three pages: a required answer stops the page, Back keeps the answers, and a page can be skipped", async () => {
  const id = "pages";
  await publish({
    id,
    title: "Three pages",
    settings: { progressBar: true },
    pages: [
      {
        id: "p1",
        title: "About you",
        elements: [
          { id: "name", type: "text", title: "Your name", required: true },
          { id: "drive", type: "single-choice", title: "Do you drive?", required: true, choices: [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }] },
        ],
      },
      {
        id: "p2",
        title: "Driving",
        visibleIf: { question: "drive", op: "eq", value: "yes" },
        elements: [{ id: "licence", type: "text", title: "Licence number", required: true }],
      },
      { id: "p3", title: "To finish", elements: [{ id: "more", type: "comment", title: "Anything else?" }] },
    ],
  });
  const page = await browser.newPage();
  await page.goto(`${base}/s/${id}`);
  const progress = page.locator(".kv-progress-text");
  await progress.waitFor();
  const first = await progress.textContent();

  // Nothing is answered: the page does not move, an error summary appears and the first field with an error has focus.
  await page.getByRole("button", { name: "Next" }).click();
  await page.locator(".kv-error-summary").waitFor();
  assert.equal(await page.getByRole("heading", { name: "About you" }).count(), 1);
  assert.ok(await page.locator(".kv-error-summary").evaluate((box) => box === document.activeElement), "focus is on the error summary");
  assert.equal(await page.locator(".kv-error-summary a").count(), 2);
  await page.locator(".kv-error-summary a").first().click();
  assert.equal(await page.getByRole("textbox", { name: "Your name" }).evaluate((input) => input === document.activeElement), true);
  assert.equal(await progress.textContent(), first);

  await page.getByRole("textbox", { name: "Your name" }).fill("Kim");
  await page.getByRole("radio", { name: "Yes" }).check();
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("heading", { name: "Driving" }).waitFor();
  assert.notEqual(await progress.textContent(), first);

  // Back shows the first page as it was left; going forward again needs no new answers.
  await page.getByRole("button", { name: "Back" }).click();
  assert.equal(await page.getByRole("textbox", { name: "Your name" }).inputValue(), "Kim");
  assert.ok(await page.getByRole("radio", { name: "Yes" }).isChecked());
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("textbox", { name: "Licence number" }).fill("B-123");
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("heading", { name: "To finish" }).waitFor();
  await page.getByRole("textbox", { name: "Anything else?" }).fill("No");
  await page.getByRole("button", { name: "Submit" }).click();
  await page.getByText("Thank you!").waitFor();

  // Someone who does not drive never sees the second page, and its question is not in the response.
  await page.goto(`${base}/s/${id}`);
  await page.getByRole("textbox", { name: "Your name" }).fill("Lee");
  await page.getByRole("radio", { name: "No" }).check();
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("heading", { name: "To finish" }).waitFor();
  await page.getByRole("button", { name: "Back" }).click();
  await page.getByRole("heading", { name: "About you" }).waitFor();
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("button", { name: "Submit" }).click();
  await page.getByText("Thank you!").waitFor();

  const sent = (await responses(id)).map((r) => r.answers);
  assert.equal(sent.length, 2);
  const driver = sent.find((a) => a.name === "Kim");
  const walker = sent.find((a) => a.name === "Lee");
  assert.deepEqual(driver, { name: "Kim", drive: "yes", licence: "B-123", more: "No" });
  assert.deepEqual(walker, { name: "Lee", drive: "no" });
  await page.close();
});

/** A plain RGB PNG of one colour: the bytes of a real picture the browser can decode and shrink. */
function png(width, height) {
  const table = Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n >>> 0;
  });
  const crc = (bytes) => {
    let c = 0xffffffff;
    for (const b of bytes) c = table[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8 bits, RGB
  const rows = Buffer.alloc((width * 3 + 1) * height, 0x80);
  for (let y = 0; y < height; y++) rows[y * (width * 3 + 1)] = 0; // filter: none
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

test("a file question refuses the wrong kind and a file that is too big, shrinks a wide photo and stores what it keeps", async () => {
  const id = "files";
  await publish({
    id,
    title: "Files",
    pages: [
      {
        id: "p1",
        elements: [
          { id: "cv", type: "file", title: "Your CV", accept: ["application/pdf"], maxSize: 1000 },
          { id: "photo", type: "file", title: "A photo", accept: ["image/png"], maxImageWidth: 100 },
        ],
      },
    ],
  });
  const page = await browser.newPage();
  await page.goto(`${base}/s/${id}`);
  const cv = page.getByLabel("Your CV");
  const photo = page.getByLabel("A photo");

  await cv.setInputFiles({ name: "cv.txt", mimeType: "text/plain", buffer: Buffer.from("plain") });
  await page.getByText('"cv.txt" is not an accepted file type.').waitFor();
  await cv.setInputFiles({ name: "big.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(5000, 1) });
  await page.getByText(/"big.pdf" is larger than/).waitFor();
  assert.equal(await page.locator(".kv-file").count(), 0);

  await cv.setInputFiles({ name: "cv.pdf", mimeType: "application/pdf", buffer: Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(491, 32)]) }); // the server checks the first bytes
  await page.locator(".kv-file-name", { hasText: "cv.pdf" }).waitFor();
  await photo.setInputFiles({ name: "wide.png", mimeType: "image/png", buffer: png(400, 200) });
  await page.locator(".kv-file-name", { hasText: "wide.png" }).waitFor();
  await page.getByRole("button", { name: "Submit" }).click();
  await page.getByText("Thank you!").waitFor();

  const [{ answers }] = await responses(id);
  assert.equal(answers.cv.length, 1);
  assert.equal(answers.cv[0].size, 500);
  const stored = Buffer.from(await (await app.request(answers.photo[0].url)).arrayBuffer());
  assert.deepEqual([stored.readUInt32BE(16), stored.readUInt32BE(20)], [100, 50], "the photo that was kept is 100 pixels wide");
  assert.ok(stored.length < png(400, 200).length);
  await page.close();
});

test("a survey left half-way carries on where it was after a reload, and starts over once it is sent", async () => {
  const id = "resumable";
  await publish({
    id,
    title: "Resumable",
    pages: [
      { id: "p1", title: "First", elements: [{ id: "name", type: "text", title: "Your name" }] },
      { id: "p2", title: "Second", elements: [{ id: "more", type: "text", title: "Anything else?" }] },
    ],
  });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${base}/s/${id}`);
  await page.getByRole("textbox", { name: "Your name" }).fill("Nia");
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("heading", { name: "Second" }).waitFor();
  await page.waitForFunction((key) => localStorage.getItem(key), `kvesto-progress:${id}`);

  await page.reload();
  await page.getByRole("heading", { name: "Second" }).waitFor();
  await page.getByRole("button", { name: "Back" }).click();
  assert.equal(await page.getByRole("textbox", { name: "Your name" }).inputValue(), "Nia");
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("textbox", { name: "Anything else?" }).fill("Done");
  await page.getByRole("button", { name: "Submit" }).click();
  await page.getByText("Thank you!").waitFor();
  // Finishing counts the response once (the saved progress became it), and the next visit starts clean.
  assert.deepEqual((await responses(id)).map((r) => r.answers), [{ name: "Nia", more: "Done" }]);
  assert.equal(await page.evaluate((key) => localStorage.getItem(key), `kvesto-progress:${id}`), null);
  await page.goto(`${base}/s/${id}`);
  await page.getByRole("heading", { name: "First" }).waitFor();
  assert.equal(await page.getByRole("textbox", { name: "Your name" }).inputValue(), "");

  // A kiosk never picks up what somebody else left.
  await page.getByRole("textbox", { name: "Your name" }).fill("Sam");
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("heading", { name: "Second" }).waitFor();
  await page.goto(`${base}/s/${id}?mode=kiosk`);
  await page.getByRole("heading", { name: "First" }).waitFor();
  await context.close();
});
