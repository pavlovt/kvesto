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
  // An idle client that loses its connection emits "error" on the pool, and an unhandled one would end the process.
  if (pool !== connection) pool.on("error", (e) => console.error("[kvesto] Postgres pool error", e));
  const db = drizzle(pool, { schema });
  // Drizzle's migrator takes no lock: two servers starting together both try `create schema drizzle`. An advisory lock
  // makes the second wait and find nothing left to do. The migration runs on the connection that holds it (a pool of
  // one would otherwise wait for itself).
  const lock = await pool.connect();
  try {
    await lock.query("select pg_advisory_lock(hashtext('kvesto-migrate'))");
    await migrate(drizzle(lock, { schema }), { migrationsFolder: postgresMigrationsFolder });
  } finally {
    // A session lock stays with its connection: one that can't be given back must not return to the pool (where it
    // would keep holding it and block every later migration), so the connection is closed instead.
    const failed = await lock.query("select pg_advisory_unlock(hashtext('kvesto-migrate'))").then(
      () => undefined,
      (e: unknown) => (e instanceof Error ? e : new Error(String(e))),
    );
    lock.release(failed);
  }
  return db;
}
