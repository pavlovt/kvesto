import { build } from "esbuild";
import { describe, expect, it } from "vitest";

const root = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

async function bundle(entry: string | { contents: string }, format: "iife" | "esm" = "iife") {
  const result = await build({
    ...(typeof entry === "string" ? { entryPoints: [`${root}/${entry}`] } : { stdin: { contents: entry.contents, resolveDir: root } }),
    bundle: true,
    format,
    platform: "browser",
    target: "es2020",
    minify: true,
    charset: "utf8",
    write: false,
    metafile: true,
    ...(format === "iife" ? { globalName: "Kvesto" } : {}),
    outfile: "out.js",
  });
  return { code: result.outputFiles[0].text, inputs: Object.entries(Object.values(result.metafile.outputs)[0].inputs)
      .filter(([, v]) => v.bytesInOutput > 0)
      .map(([k]) => k) };
}

describe("bundles", () => {
  it("the runner bundle leaves out the locales, the JSON Schema and the analytics code", async () => {
    const { code, inputs } = await bundle("scripts/browser-runner-entry.ts");
    const forbidden = [
      /zod[\\/]v4[\\/]locales[\\/](?!en\.js)/,
      /schema[\\/]dist[\\/]json-schema\.js/,
      /core[\\/]dist[\\/](locales[\\/]|(lint|summary|crosstab|export)\.js)/,
    ];
    for (const pattern of forbidden) expect(inputs.filter((f) => pattern.test(f))).toEqual([]);
    expect(code).not.toContain("Напред");
    expect(code.length).toBeLessThan(400_000);
  });

  it("the full bundle keeps every locale, surveyJsonSchema and toJSONSchema", async () => {
    const { code } = await bundle("scripts/browser-entry.ts");
    expect(code).toContain("Напред");
    expect(code).toContain("surveyJsonSchema");
    expect(code).toContain("toJSONSchema");
  });

  it("a bundler keeps the locale packs registered by the root entry of @kvesto/core", async () => {
    const { code } = await bundle({ contents: 'import { labelsFor } from "@kvesto/core"; export const n = labelsFor("bg").next;' }, "esm");
    expect(code).toContain("Напред");
  });
});
