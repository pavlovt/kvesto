import type { DrizzleRepository, DrizzleRepositoryOptions } from "../repository.js";
import type { PgDb } from "../pg/db.js";
import type { PgTables } from "../shared/dialect.js";
import { sharedRepository } from "../shared/repository.js";
import { mysqlDialect } from "./dialect.js";
import * as mysqlSchema from "./schema.js";
import type { MysqlDb } from "./db.js";

/**
 * The repository on MySQL (M68): the same as `drizzleRepository`, for a database from `createMysqlDb` (or
 * Drizzle's own `mysql2` driver, with the tables of `./schema.js` migrated). MySQL 8.0.13 or newer.
 */
export function mysqlRepository(db: MysqlDb, options: DrizzleRepositoryOptions = {}): DrizzleRepository {
  // The shared code is typed against Postgres' database and tables; this is the one place MySQL's stand in for them.
  return sharedRepository(db as unknown as PgDb, mysqlSchema as unknown as PgTables, mysqlDialect, options);
}
