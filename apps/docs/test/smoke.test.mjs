// The docs site is prerendered: after `pnpm build` its first page is static HTML. Run with `pnpm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const file = new URL("../build/index.html", import.meta.url);

test("the build has a first page with a title, a heading and the navigation", () => {
  assert.ok(existsSync(file), "build/index.html is missing: run `pnpm build` first");
  const html = readFileSync(file, "utf8");
  assert.match(html, /<title>Getting started · Kvesto<\/title>/);
  assert.match(html, /<h1 id="getting-started">Getting started/);
  assert.match(html, /<nav/);
});
