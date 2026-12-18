import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [svelte()], // reads svelte.config.js, so BraceML is compiled
  resolve: { alias: { $lib: new URL("./src/lib", import.meta.url).pathname } },
  test: { environment: "node", include: ["test/**/*.test.ts"], setupFiles: ["test/setup.ts"] },
});
