// Shared by the browser tests (`packages/*/test/e2e/*.e2e.mjs`): a test fails when a page it opened had an uncaught
// error or wrote an error to the console, which is also where a browser reports what a Content Security Policy
// blocked. Use: `browser = watched(await playwright.chromium.launch())` and `afterEach(noPageErrors)`.
import assert from "node:assert/strict";

const problems = [];
const seen = new WeakSet();

function watch(context) {
  if (seen.has(context)) return;
  seen.add(context);
  context.on("weberror", (e) => problems.push(`uncaught error: ${e.error().message}`));
  context.on("console", (m) => {
    // The browser's own note about a request that failed or was answered with an error status: tests cause those on purpose.
    if (m.type() === "error" && !/^Failed to load resource/.test(m.text())) problems.push(`console error: ${m.text()}`);
  });
}

/** The same browser, with every context and page made from it watched. */
export function watched(browser) {
  const newContext = browser.newContext.bind(browser);
  const newPage = browser.newPage.bind(browser);
  browser.newContext = async (options) => {
    const context = await newContext(options);
    watch(context);
    return context;
  };
  browser.newPage = async (options) => {
    const page = await newPage(options);
    watch(page.context());
    return page;
  };
  return browser;
}

/** For `afterEach`: fails the test that just ran when its pages had errors. */
export function noPageErrors() {
  assert.deepEqual(problems.splice(0), [], "a page had errors");
}
