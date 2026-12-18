import { defineConfig } from "vitest/config";

// `*.test-d.ts` files are type tests (`expectTypeOf`): they are only compiled, never run.
// Node 25 and later have a `localStorage` of their own, which is undefined without a file to keep it in and hides the
// one a test's DOM environment brings: the tests run without it.
export default defineConfig({ test: { environment: "node", poolOptions: { forks: { execArgv: ["--no-experimental-webstorage"] } }, typecheck: { enabled: true, include: ["test/**/*.test-d.ts"], tsconfig: "./tsconfig.test.json" } } });
