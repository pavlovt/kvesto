// Bundles a few lines of browser code for the e2e pages, resolved from one of the workspace packages (so `react`,
// `vue` and `@kvesto/core` are the ones that package is built against). It uses the esbuild that `@kvesto/cli`
// (packages/kvesto) already builds its browser files with; no new dependency.
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const packages = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const { build } = createRequire(join(packages, "kvesto", "package.json"))("esbuild");

/** `source` is bundled as a browser script, with imports resolved from `packages/<from>`. Returns the JavaScript. */
export async function bundle(from, source) {
  const result = await build({
    stdin: { contents: source, resolveDir: join(packages, from), loader: "js" },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: "es2020",
    define: { "process.env.NODE_ENV": '"production"', __VUE_OPTIONS_API__: "true", __VUE_PROD_DEVTOOLS__: "false", __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false" },
    logLevel: "silent",
  });
  return result.outputFiles[0].text;
}
