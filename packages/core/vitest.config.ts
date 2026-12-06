import { defineConfig } from "vitest/config";

// `*.test-d.ts` files are type tests (`expectTypeOf`): they are only compiled, never run.
export default defineConfig({ test: { environment: "node", typecheck: { enabled: true, include: ["test/**/*.test-d.ts"], tsconfig: "./tsconfig.test.json" } } });
