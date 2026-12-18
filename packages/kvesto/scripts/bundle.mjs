import { build } from "esbuild";
import { copyFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);

const common = {
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2020",
  sourcemap: false,
  legalComments: "eof",
};

for (const [entry, name] of [
  ["scripts/browser-entry.ts", "kvesto"],
  ["scripts/browser-runner-entry.ts", "kvesto.runner"],
]) {
  for (const minify of [false, true]) {
    await build({
      ...common,
      entryPoints: [entry],
      globalName: "Kvesto",
      minify,
      outfile: `dist/${name}${minify ? ".min" : ""}.js`,
    });
  }
}

// One small script per language: load it after kvesto.runner.min.js to add that language.
const localesDir = join(dirname(require.resolve("@kvesto/core/package.json")), "dist/locales");
for (const file of readdirSync(localesDir)) {
  if (!file.endsWith(".js") || file === "index.js") continue;
  const locale = file.slice(0, -3);
  await build({
    ...common,
    stdin: {
      contents: `import pack from "@kvesto/core/locales/${locale}"; globalThis.Kvesto.addLocalePack("${locale}", pack);`,
      resolveDir: process.cwd(),
    },
    minify: true,
    outfile: `dist/locales/${locale}.min.js`,
  });
}

copyFileSync(require.resolve("@kvesto/core/styles.css"), "styles.css");
