import { createRawSnippet } from "svelte";
import { render } from "svelte/server";
import { describe, expect, it } from "vitest";
import Layout from "../src/routes/+layout.svelte";
import Page from "../src/routes/+page.svelte";

// The first screen of the dashboard app, rendered on the server side of Svelte (the app itself is client-only):
// the shell with its title, and the survey list inside it.
describe("dashboard app", () => {
  it("shows its shell and the survey list on the first screen", () => {
    const children = createRawSnippet(() => ({ render: () => "<p>page</p>" }));
    const shell = render(Layout, { props: { children } }).body;
    expect(shell).toContain("Kvesto Dashboard");
    expect(shell).toContain("<main");

    expect(render(Page).body).toContain("<h1>Surveys</h1>");
  });
});
