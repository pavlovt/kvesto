import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { createPostgresDb, createSqliteDb, drizzleRepository, postgresMigrationsFolder, postgresRepository, type DrizzleRepository, type DrizzleRepositoryOptions, type PgDb } from "../src/index.js";
import * as schema from "../src/pg/schema.js";

export interface Backend {
  name: string;
  /** A repository on an empty database. */
  make(options?: DrizzleRepositoryOptions): Promise<DrizzleRepository>;
}

/** Empties every table, so one Postgres serves a whole test file. */
async function empty(db: PgDb) {
  const rows = await db.execute<{ tablename: string }>(sql`select tablename from pg_tables where schemaname = 'public'`);
  const names = (Array.isArray(rows) ? rows : (rows as unknown as { rows: { tablename: string }[] }).rows).map((r) => `"${r.tablename}"`);
  if (names.length) await db.execute(sql.raw(`truncate ${names.join(", ")} restart identity cascade`));
}

let pglite: PgDb | undefined;
let real: Promise<PgDb> | undefined;
let wire: Promise<PgDb> | undefined;

/**
 * The databases the repository tests run against: SQLite in memory, Postgres in-process (PGlite), and, when
 * `KVESTO_TEST_POSTGRES_URL` is set (CI starts one in a container), a real Postgres server.
 */
export const backends: Backend[] = [
  { name: "sqlite", make: async (options) => drizzleRepository(createSqliteDb(":memory:"), options) },
  {
    name: "postgres (pglite)",
    async make(options) {
      if (!pglite) {
        pglite = drizzle(new PGlite(), { schema }) as unknown as PgDb;
        await migrate(pglite as never, { migrationsFolder: postgresMigrationsFolder });
      }
      await empty(pglite);
      return postgresRepository(pglite, options);
    },
  },
  {
    // PGlite behind a socket, so the real `pg` driver and `createPostgresDb` (its pool and migrations) are what runs.
    name: "postgres (pg driver)",
    async make(options) {
      wire ??= (async () => {
        const server = new PGLiteSocketServer({ db: await PGlite.create(), port: 0, host: "127.0.0.1" });
        await server.start();
        const [host, port] = server.getServerConn().split(":");
        return createPostgresDb({ host, port: Number(port), user: "postgres", database: "postgres", max: 1 });
      })();
      const db = await wire;
      await empty(db);
      return postgresRepository(db, options);
    },
  },
  ...(process.env.KVESTO_TEST_POSTGRES_URL
    ? [
        {
          name: "postgres (server)",
          async make(options?: DrizzleRepositoryOptions) {
            real ??= createPostgresDb(process.env.KVESTO_TEST_POSTGRES_URL!);
            const db = await real;
            await empty(db);
            return postgresRepository(db, options);
          },
        },
      ]
    : []),
];
