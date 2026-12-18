// The screens and the less usual questions of the hosted page, in a real browser: a survey that is not open, closed,
// full or answered; a quiz and its clock; the question layout, themes, the dark scheme and a right-to-left language;
// choices fetched from the host; and the questions that need a pointer. Run with `pnpm test:e2e` after `pnpm build`.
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
const cityCalls = [];

before(async () => {
  app = createApp({
    repository: drizzleRepository(createSqliteDb(":memory:")),
    authorize: openAccess,
    app: true,
    choiceSources: { cities: { url: "https://api.example.com/cities?country={country}", items: "data", valueField: "id", labelField: "name" } },
    webhooks: { outbound: { resolve: async () => ["93.184.216.34"] } },
    choiceFetch: async (url) => {
      cityCalls.push(String(url));
      const cities = new URL(url).searchParams.get("country") === "bg" ? [{ id: "sofia", name: "Sofia" }, { id: "varna", name: "Varna" }] : [{ id: "berlin", name: "Berlin" }];
      return new Response(JSON.stringify({ data: cities }));
    },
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

const json = { "content-type": "application/json" };
async function publish(survey) {
  assert.ok((await app.request(`${base}/surveys/${survey.id}`, { method: "PUT", headers: json, body: JSON.stringify({ schemaVersion: 1, ...survey }) })).ok);
  assert.ok((await app.request(`${base}/surveys/${survey.id}/publish`, { method: "POST" })).ok);
}
const responses = async (id) => (await (await app.request(`${base}/surveys/${id}/responses`)).json()).items;
const one = (id, extra = {}) => ({ id, title: id, pages: [{ id: "p", elements: [{ id: "q", type: "text", title: "Anything?" }] }], ...extra });
const abc = [{ value: "a", label: "Apple" }, { value: "b", label: "Banana" }];

test("a survey that is not open yet, closed, full or already answered says so instead of showing its questions", async () => {
  const day = 86_400_000;
  await publish(one("later", { settings: { opensAt: new Date(Date.now() + day).toISOString() } }));
  await publish(one("over", { settings: { closesAt: new Date(Date.now() - day).toISOString() } }));
  await publish(one("limited", { settings: { maxResponses: 1 } }));
  await publish(one("once", { settings: { oneResponsePer: "browser" } }));

  const page = await browser.newPage();
  await page.goto(`${base}/s/later`);
  await page.getByText("This survey isn't open yet.").waitFor();
  assert.equal(await page.getByRole("button", { name: "Submit" }).count(), 0);
  await page.goto(`${base}/s/over`);
  await page.getByText("This survey is closed.").waitFor();
  assert.equal(await page.getByRole("button", { name: "Submit" }).count(), 0);

  // The first respondent fills the only place; the next one is told it is full as soon as the page opens.
  await page.goto(`${base}/s/limited`);
  await page.getByLabel("Anything?").fill("Me");
  await page.getByRole("button", { name: "Submit" }).click();
  await page.getByText("Thank you!").waitFor();
  const other = await browser.newPage();
  await other.goto(`${base}/s/limited`);
  await other.getByText("This survey has all the responses it needs. Thank you!").waitFor();
  assert.equal(await other.getByLabel("Anything?").count(), 0);
  assert.equal(await other.getByRole("button", { name: "Submit" }).count(), 0);
  assert.equal((await responses("limited")).length, 1);

  // One response per browser: the same browser is told it has answered, another one is not.
  await page.goto(`${base}/s/once`);
  await page.getByLabel("Anything?").fill("Me");
  await page.getByRole("button", { name: "Submit" }).click();
  await page.getByText("Thank you!").waitFor();
  await page.goto(`${base}/s/once`);
  await page.getByText("You have already answered this survey. Thank you!").waitFor();
  const fresh = await (await browser.newContext()).newPage();
  await fresh.goto(`${base}/s/once`);
  await fresh.getByLabel("Anything?").waitFor();
  await fresh.context().close();
  await other.close();
  await page.close();
});

test("a quiz shows the score, whether it was passed and the right answers, and its time limit submits what was answered", async () => {
  await publish({
    id: "quiz",
    title: "Quiz",
    settings: { quiz: { showScore: true, showCorrect: true, passMark: 0.5 } },
    pages: [
      {
        id: "p",
        elements: [
          { id: "capital", type: "single-choice", title: "Capital of France?", points: 1, correctAnswer: "paris", choices: [{ value: "paris", label: "Paris" }, { value: "rome", label: "Rome" }] },
          { id: "four", type: "single-choice", title: "Two plus two?", points: 1, correctAnswer: "4", choices: [{ value: "4", label: "Four" }, { value: "5", label: "Five" }] },
        ],
      },
    ],
  });
  const page = await browser.newPage();
  await page.goto(`${base}/s/quiz`);
  await page.getByRole("radio", { name: "Paris" }).check();
  await page.getByRole("radio", { name: "Five" }).check();
  await page.getByRole("button", { name: "Submit" }).click();
  await page.getByText("Your score: 1 of 2.").waitFor();
  await page.getByText("You passed.").waitFor();
  await page.getByText("Correct answer: Four").waitFor();
  assert.equal(await page.getByText("Correct answer: Paris").count(), 0, "only the wrong answer is corrected");

  await publish({
    id: "timed",
    title: "Timed",
    settings: { quiz: { timeLimit: 2 } },
    pages: [{ id: "p", elements: [{ id: "a", type: "text", title: "Quick" }, { id: "b", type: "text", title: "Slow" }] }],
  });
  await page.goto(`${base}/s/timed`);
  await page.getByRole("timer").waitFor();
  await page.getByLabel("Quick").fill("In time");
  await page.getByText("Thank you!").waitFor({ timeout: 10_000 });
  const [stored] = await responses("timed");
  assert.deepEqual(stored.answers, { a: "In time" });
  await page.close();
});

test("the question layout shows one question at a time with a progress bar, and ?layout=page puts them back", async () => {
  await publish({
    id: "steps",
    title: "Steps",
    pages: [{ id: "p", elements: [{ id: "one", type: "text", title: "First" }, { id: "two", type: "text", title: "Second" }, { id: "three", type: "text", title: "Third" }] }],
  });
  const page = await browser.newPage();
  await page.goto(`${base}/s/steps?layout=question`);
  await page.getByLabel("First").waitFor();
  assert.equal(await page.getByLabel("Second").isVisible(), false);
  const progress = page.locator(".kv-progress-text");
  const start = await progress.textContent();
  await page.getByLabel("First").fill("1");
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByLabel("Second").waitFor();
  assert.equal(await page.getByLabel("First").isVisible(), false);
  assert.notEqual(await progress.textContent(), start);
  await page.getByRole("button", { name: "Back" }).click();
  assert.equal(await page.getByLabel("First").inputValue(), "1");
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByLabel("Third").fill("3");
  await page.getByRole("button", { name: "Submit" }).click();
  await page.getByText("Thank you!").waitFor();
  assert.deepEqual((await responses("steps"))[0].answers, { one: "1", three: "3" });

  await page.goto(`${base}/s/steps?layout=page`);
  for (const name of ["First", "Second", "Third"]) await page.getByLabel(name).waitFor();
  await page.close();
});

test("a theme and the dark scheme change the colours, and a right-to-left language turns the form round", async () => {
  await publish(one("themed"));
  const colours = (page) =>
    page.evaluate(() => {
      const form = document.querySelector("form.kv-survey");
      const luminance = (css) => {
        // rgb(…) in 0 to 255, or color(srgb …) in 0 to 1, as a browser serialises what the page asked for.
        const scale = css.startsWith("color(") ? 1 : 255;
        const [r, g, b] = css.match(/\d*\.?\d+/g).slice(0, 3).map(Number);
        return (0.2126 * r + 0.7152 * g + 0.0722 * b) / scale;
      };
      return { text: luminance(getComputedStyle(form).color), page: luminance(getComputedStyle(document.body).backgroundColor === "rgba(0, 0, 0, 0)" ? getComputedStyle(document.documentElement).backgroundColor : getComputedStyle(document.body).backgroundColor) };
    });
  const look = async (query, scheme) => {
    const context = await browser.newContext({ colorScheme: scheme });
    const page = await context.newPage();
    await page.goto(`${base}/s/themed${query}`);
    await page.getByLabel("Anything?").waitFor();
    // Firefox loses the context's scheme when the page's Cross-Origin-Opener-Policy moves it to a new browsing context.
    await page.emulateMedia({ colorScheme: scheme });
    const result = await colours(page);
    await context.close();
    return result;
  };
  const light = await look("", "light");
  const plainDark = await look("", "dark");
  const darkTheme = await look("?theme=dark", "light");
  const auto = await look("?theme=auto", "dark");
  assert.ok(light.text < 0.5, `light: dark text on a light page (${JSON.stringify(light)})`);
  assert.ok(darkTheme.text > 0.5, `?theme=dark has light text (${JSON.stringify(darkTheme)})`);
  assert.ok(auto.text > 0.5, `?theme=auto follows a dark device (${JSON.stringify(auto)})`);
  assert.ok(plainDark.text < 0.5, `without a theme the survey stays light (${JSON.stringify(plainDark)})`);
  const contrast = await look("?theme=contrast", "light");
  assert.ok(contrast.text < 0.2, `?theme=contrast has black text (${JSON.stringify(contrast)})`);

  await publish(one("arabic", { defaultLocale: "ar", locales: ["ar"] }));
  const page = await browser.newPage({ viewport: { width: 375, height: 667 } });
  await page.goto(`${base}/s/arabic`);
  const form = page.locator("form.kv-survey");
  await form.waitFor();
  assert.equal(await form.getAttribute("dir"), "rtl");
  assert.equal(await page.evaluate(() => document.documentElement.lang), "ar");
  const box = await page.getByLabel("Anything?").boundingBox();
  assert.ok(box.x + box.width > 375 - 40, `the field sits against the right edge: ${JSON.stringify(box)}`);
  assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0);
  await page.close();
});

test("choices from the host load when the question they depend on is answered, and change with it", async () => {
  await publish({
    id: "where",
    title: "Where",
    pages: [
      {
        id: "p",
        elements: [
          { id: "country", type: "dropdown", title: "Country", choices: [{ value: "bg", label: "Bulgaria" }, { value: "de", label: "Germany" }] },
          { id: "city", type: "dropdown", title: "City", choicesFrom: { source: "cities", dependsOn: ["country"] } },
        ],
      },
    ],
  });
  const page = await browser.newPage();
  await page.goto(`${base}/s/where`);
  await page.getByRole("combobox", { name: "Country" }).selectOption("bg");
  await page.getByRole("option", { name: "Sofia" }).waitFor({ state: "attached" });
  const city = page.getByRole("combobox", { name: "City" });
  const names = await city.locator("option").allTextContents();
  assert.ok(names.includes("Sofia") && names.includes("Varna") && !names.includes("Berlin"), names.join(", "));
  await city.selectOption("varna");
  await page.getByRole("combobox", { name: "Country" }).selectOption("de");
  await page.getByRole("option", { name: "Berlin" }).waitFor({ state: "attached" });
  assert.equal(await city.inputValue(), "", "a pick that no longer applies is cleared");
  await city.selectOption("berlin");
  await page.getByRole("button", { name: "Submit" }).click();
  await page.getByText("Thank you!").waitFor();
  assert.deepEqual((await responses("where"))[0].answers, { country: "de", city: "berlin" });
  assert.ok(cityCalls.some((u) => u.endsWith("country=bg")) && cityCalls.some((u) => u.endsWith("country=de")), cityCalls.join(" "));
  await page.close();
});

test("a ranking dragged with the mouse, a card sort, a best-worst set, a hotspot and a picture are answered and sent", async () => {
  await publish({
    id: "pointer",
    title: "Pointer",
    pages: [
      {
        id: "p",
        elements: [
          { id: "rank", type: "ranking", title: "Rank them", choices: abc },
          { id: "cards", type: "card-sort", title: "Sort the cards", cards: abc, groups: [{ value: "g1", label: "One" }, { value: "g2", label: "Two" }] },
          { id: "md", type: "maxdiff", title: "Best and worst", choices: [...abc, { value: "c", label: "Cherry" }], sets: 1, perSet: 3 },
          { id: "spot", type: "hotspot", title: "Spot", image: "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='200' height='100'/>", alt: "A plan", regions: [{ shape: "rect", value: "room", label: "Room", x: 10, y: 10, width: 30, height: 30 }] },
          { id: "pic", type: "image-choice", title: "Picture", choices: [{ value: "a", label: "Apple", imageUrl: "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='20' height='20'/>" }] },
        ],
      },
    ],
  });
  const page = await browser.newPage();
  await page.goto(`${base}/s/pointer`);
  const items = page.locator('[data-question="rank"] li');
  await items.nth(1).waitFor();
  await items.nth(1).dragTo(items.nth(0), { targetPosition: { x: 20, y: 2 } });
  await page.waitForFunction(() => document.querySelector('[data-question="rank"] li')?.textContent?.includes("Banana"));

  await page.getByRole("combobox", { name: "Group for Apple" }).selectOption({ label: "One" });
  await page.getByRole("combobox", { name: "Group for Banana" }).selectOption({ label: "Two" });
  await page.getByRole("radio", { name: "Best: Cherry" }).check();
  await page.getByRole("radio", { name: "Worst: Apple" }).check();
  await page.getByRole("button", { name: "Room" }).click();
  await page.getByRole("radio", { name: "Apple" }).last().check();
  await page.getByRole("button", { name: "Submit" }).click();
  await page.getByText("Thank you!").waitFor();
  const [{ answers }] = await responses("pointer");
  assert.deepEqual(answers.rank, ["b", "a"], "dragging the second item above the first reorders them");
  assert.deepEqual(answers.cards, { a: "g1", b: "g2" });
  assert.ok(JSON.stringify(answers.md).includes("c") && JSON.stringify(answers.md).includes("a"), JSON.stringify(answers.md));
  assert.ok(JSON.stringify(answers.spot).includes("room"), JSON.stringify(answers.spot));
  assert.equal(answers.pic, "a");
  await page.close();
});

test("a signature is drawn with the mouse, can be cleared, and is required until it is made", async () => {
  await publish({ id: "sign", title: "Sign", pages: [{ id: "p", elements: [{ id: "sig", type: "signature", title: "Sign here", required: true }] }] });
  const page = await browser.newPage();
  await page.goto(`${base}/s/sign`);
  const pad = page.locator("canvas.kv-signature-pad");
  await pad.waitFor();
  await page.getByRole("button", { name: "Submit" }).click();
  await page.locator(".kv-error-summary").waitFor();

  const draw = async () => {
    const box = await pad.boundingBox();
    await page.mouse.move(box.x + 20, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + 20, { steps: 6 });
    await page.mouse.move(box.x + box.width - 20, box.y + box.height - 20, { steps: 6 });
    await page.mouse.up();
  };
  await draw();
  await page.getByText("Signed").first().waitFor();
  await page.getByRole("button", { name: "Clear" }).click();
  assert.equal(await page.getByRole("button", { name: "Clear" }).isHidden(), true);
  await page.getByRole("button", { name: "Submit" }).click();
  await page.locator(".kv-error-summary").waitFor();

  await draw();
  await page.getByText("Signed").first().waitFor();
  await page.getByRole("button", { name: "Submit" }).click();
  await page.getByText("Thank you!").waitFor();
  const [{ answers }] = await responses("sign");
  assert.equal(answers.sig[0].type, "image/png");
  const bytes = Buffer.from(await (await app.request(answers.sig[0].url)).arrayBuffer());
  assert.ok(bytes.length > 400, "the stored picture holds the drawing");
  await page.close();
});
