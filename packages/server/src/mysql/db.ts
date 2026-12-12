import { fileURLToPath } from "node:url";
import type { MySqlDatabase } from "drizzle-orm/mysql-core";
import type { MySql2PreparedQueryHKT, MySql2QueryResultHKT } from "drizzle-orm/mysql2";
import type { Pool, PoolOptions } from "mysql2/promise";
import * as schema from "./schema.js";

/** A Drizzle MySQL database: from `createMysqlDb`, or Drizzle's `mysql2` driver with the tables of `./schema.js` migrated. */
export type MysqlDb = MySqlDatabase<MySql2QueryResultHKT, MySql2PreparedQueryHKT, typeof schema>;

export const mysqlMigrationsFolder = fileURLToPath(new URL("../../drizzle-mysql", import.meta.url));

/** How many rows an UPDATE or DELETE matched (MySQL has no RETURNING). `mysql2` counts matched rows, not changed ones. */
export const affected = (result: unknown): number => (result as [{ affectedRows: number }])[0].affectedRows;

/**
 * Open a MySQL database (a connection URI, a `mysql2` pool config or a pool) and apply pending migrations. It needs
 * the `mysql2` package, which `@kvesto/server` does not install for you, and MySQL 8.0.13 or newer.
 */
export async function createMysqlDb(connection: string | PoolOptions | Pool): Promise<MysqlDb & { $client: Pool }> {
  // Loaded here, so a server that only uses SQLite never needs `mysql2`.
  const mysql = await import("mysql2/promise");
  const { drizzle } = await import("drizzle-orm/mysql2");
  const { migrate } = await import("drizzle-orm/mysql2/migrator");
  const pool = typeof connection === "string" ? mysql.createPool({ uri: connection }) : "getConnection" in connection ? connection : mysql.createPool(connection);
  const db = drizzle(pool, { schema, mode: "default" });
  await migrate(db, { migrationsFolder: mysqlMigrationsFolder });
  return db;
}
