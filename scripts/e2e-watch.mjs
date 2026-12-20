// Shared by the browser tests (`packages/*/test/e2e/*.e2e.mjs`): a test fails when a page it opened had an uncaught
// error or wrote an error to the console, which is also where a browser reports what a Content Security Policy
// blocked. Use: `browser = watched(await playwright.chromium.launch())` and `afterEach(noPageErrors)`.
import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const problems = [];
const seen = new WeakSet();
// A trace (screenshots, DOM snapshots, network) is recorded for every context and kept only for a test that failed:
// open it with `npx playwright show-trace <file>`. CI uploads the folder.
const TRACES = join(process.cwd(), "test-results", "traces");
const open = new Set();
const traces = [];
let counter = 0;
async function stopTrace(context) {
  open.delete(context);
  const path = join(TRACES, `${Date.now()}-${counter++}.zip`);
  try {
    await context.tracing.stop({ path });
    traces.push(path);
  } catch {
    // the context is already gone
  }
}

// Resolves once tracing runs: a page must not navigate while it is still starting (in Firefox that left `goto` waiting
// for a `load` that never came).
async function watch(context) {
  if (seen.has(context)) return;
  seen.add(context);
  mkdirSync(TRACES, { recursive: true });
  open.add(context);
  const started = context.tracing.start({ screenshots: true, snapshots: true }).catch(() => open.delete(context));
  const close = context.close.bind(context);
  context.close = async (options) => {
    if (open.has(context)) await stopTrace(context);
    return close(options);
  };
  context.on("weberror", (e) => problems.push(`uncaught error: ${e.error().message}`));
  context.on("console", (m) => {
    // The browser's own note about a request that failed or was answered with an error status: tests cause those on purpose.
    if (m.type() === "error" && !/^Failed to load resource/.test(m.text())) problems.push(`console error: ${m.text()}`);
  });
  await started;
}

/** The same browser, with every context and page made from it watched. */
export function watched(browser) {
  const newContext = browser.newContext.bind(browser);
  const newPage = browser.newPage.bind(browser);
  browser.newContext = async (options) => {
    const context = await newContext(options);
    await watch(context);
    return context;
  };
  browser.newPage = async (options) => {
    const page = await newPage(options);
    await watch(page.context());
    return page;
  };
  return browser;
}

/** For `afterEach`: fails the test that just ran when its pages had errors, and keeps the traces of a failed test. */
export async function noPageErrors(t) {
  for (const context of [...open]) await stopTrace(context);
  const found = problems.splice(0);
  const failed = found.length > 0 || t?.passed === false;
  const files = traces.splice(0);
  if (failed) console.error(`traces of the failed test: ${files.join(", ")}`);
  else for (const f of files) rmSync(f, { force: true });
  assert.deepEqual(found, [], "a page had errors");
}
