import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [svelte()], // reads svelte.config.js, so BraceML is compiled
  resolve: { conditions: ["browser"] },
  // Node 25 and later have a `localStorage` of their own, which is undefined without a file to keep it in and hides
  // the one happy-dom brings: the tests run without it.
  test: { environment: "happy-dom", include: ["test/**/*.test.ts"], poolOptions: { forks: { execArgv: ["--no-experimental-webstorage"] } } },
});
