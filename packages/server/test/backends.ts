import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { createMysqlDb, createPostgresDb, createSqliteDb, drizzleRepository, mysqlRepository, postgresMigrationsFolder, postgresRepository, type DrizzleRepository, type DrizzleRepositoryOptions, type PgDb } from "../src/index.js";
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

/** Empties every table but the migrations', on one connection (the foreign key checks are a setting of the connection). */
async function emptyMysql(db: Awaited<ReturnType<typeof createMysqlDb>>) {
  const conn = await db.$client.getConnection();
  try {
    const [tables] = await conn.query("select table_name as name from information_schema.tables where table_schema = database() and table_name <> '__drizzle_migrations'");
    await conn.query("set foreign_key_checks = 0");
    for (const t of tables as { name: string }[]) await conn.query(`truncate table \`${t.name}\``);
    await conn.query("set foreign_key_checks = 1");
  } finally {
    conn.release();
  }
}

let pglite: PgDb | undefined;
let real: Promise<PgDb> | undefined;
let wire: Promise<PgDb> | undefined;
let mysql: ReturnType<typeof createMysqlDb> | undefined;

/**
 * The databases the repository tests run against: SQLite in memory, Postgres in-process (PGlite), and, when
 * `KVESTO_TEST_POSTGRES_URL` is set (CI starts one in a container), a real Postgres server, and, with
 * `KVESTO_TEST_MYSQL_URL`, a real MySQL server (there is no in-process MySQL to run them against otherwise).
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
  ...(process.env.KVESTO_TEST_MYSQL_URL
    ? [
        {
          name: "mysql (server)",
          async make(options?: DrizzleRepositoryOptions) {
            mysql ??= createMysqlDb(process.env.KVESTO_TEST_MYSQL_URL!);
            const db = await mysql;
            await emptyMysql(db);
            return mysqlRepository(db, options);
          },
        },
      ]
    : []),
];
