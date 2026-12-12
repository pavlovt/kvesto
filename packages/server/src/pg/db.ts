import { fileURLToPath } from "node:url";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { Pool, PoolConfig } from "pg";
import * as schema from "./schema.js";

/** A Drizzle Postgres database: from `createPostgresDb`, or Drizzle's `pglite` and `node-postgres` drivers. */
export type PgDb = PgDatabase<PgQueryResultHKT, typeof schema>;

export const postgresMigrationsFolder = fileURLToPath(new URL("../../drizzle-pg", import.meta.url));

/**
 * Open a Postgres database (a connection string, a `pg` pool config or a pool) and apply pending migrations. It needs
 * the `pg` package, which `@kvesto/server` does not install for you.
 */
export async function createPostgresDb(connection: string | PoolConfig | Pool): Promise<PgDb & { $client: Pool }> {
  // Loaded here, so a server that only uses SQLite never needs `pg`.
  const { default: pg } = await import("pg");
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const { migrate } = await import("drizzle-orm/node-postgres/migrator");
  const pool = connection instanceof pg.Pool ? connection : new pg.Pool(typeof connection === "string" ? { connectionString: connection } : connection);
  const db = drizzle(pool, { schema });
  await migrate(db, { migrationsFolder: postgresMigrationsFolder });
  return db;
}
