import { createRawSnippet } from "svelte";
import { render } from "svelte/server";
import { describe, expect, it } from "vitest";
import Layout from "../src/routes/+layout.svelte";
import Page from "../src/routes/+page.svelte";

// The first screen of the editor app, rendered on the server side of Svelte (the app itself is client-only):
// the shell with its title, and the editor inside it.
describe("editor app", () => {
  it("shows its shell and the editor on the first screen", () => {
    const children = createRawSnippet(() => ({ render: () => "<p>page</p>" }));
    const shell = render(Layout, { props: { children } }).body;
    expect(shell).toContain("Kvesto Editor");
    expect(shell).toContain("<main");

    const first = render(Page).body;
    expect(first).toContain("kv-editor");
  });
});
