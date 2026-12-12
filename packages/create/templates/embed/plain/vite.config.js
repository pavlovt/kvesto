import { defineConfig } from "vite";

export default defineConfig({
{{#if server}}
  server: { proxy: { "/api": { target: "http://localhost:3000", rewrite: (path) => path.replace(/^\/api/, "") } } },
{{/if}}
});
