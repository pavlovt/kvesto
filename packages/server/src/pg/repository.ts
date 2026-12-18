import type { DrizzleRepository, DrizzleRepositoryOptions } from "../repository.js";
import { sharedRepository } from "../shared/repository.js";
import { pgDialect } from "./dialect.js";
import * as pgSchema from "./schema.js";
import type { PgDb } from "./db.js";

/**
 * The repository on Postgres (M68): the same as `drizzleRepository`, for a database from `createPostgresDb` (or
 * Drizzle's own `pglite` and `node-postgres` drivers, with the tables of `./schema.js` migrated).
 */
export function postgresRepository(db: PgDb, options: DrizzleRepositoryOptions = {}): DrizzleRepository {
  return sharedRepository(db, pgSchema, pgDialect, options);
}
