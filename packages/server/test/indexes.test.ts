import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { describe, expect, it } from "vitest";
import { createSqliteDb, postgresMigrationsFolder } from "../src/index.js";

/** The lookups that filtered a whole table before M93 (audit G2). */
const wanted = {
  survey_invites: ["survey_invites_response_idx"],
  invitations: ["invitations_workspace_idx"],
  api_tokens: ["api_tokens_user_idx"],
};

describe("indexes (M93)", () => {
  it("exist after the SQLite migrations", () => {
    const db = createSqliteDb(":memory:");
    for (const [table, names] of Object.entries(wanted)) {
      const rows = db.$client.prepare(`PRAGMA index_list(${table})`).all() as { name: string }[];
      for (const name of names) expect(rows.map((r) => r.name)).toContain(name);
    }
  });

  it("exist after the Postgres migrations", async () => {
    const pglite = await PGlite.create();
    try {
      await migrate(drizzle(pglite), { migrationsFolder: postgresMigrationsFolder });
      const { rows } = await pglite.query<{ indexname: string }>("select indexname from pg_indexes where schemaname = 'public'");
      for (const names of Object.values(wanted)) for (const name of names) expect(rows.map((r) => r.indexname)).toContain(name);
    } finally {
      await pglite.close();
    }
  });
});
