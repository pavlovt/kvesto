import { defineConfig } from "drizzle-kit";

// After generating, check that each CREATE TABLE ends with the utf8mb4_bin collation (see the first migration): ids
// must be case-sensitive, as they are in SQLite and Postgres.
export default defineConfig({
  dialect: "mysql",
  schema: "./src/mysql/schema.ts",
  out: "./drizzle-mysql",
});
