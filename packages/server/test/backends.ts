import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { sql } from "drizzle-orm";
import { onTestFinished } from "vitest";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { createMysqlDb, createPostgresDb, createSqliteDb, drizzleRepository, mysqlRepository, postgresMigrationsFolder, postgresRepository, type DrizzleRepository, type DrizzleRepositoryOptions, type PgDb } from "../src/index.js";
import * as schema from "../src/pg/schema.js";

export interface Backend {
  name: string;
  /** A repository on an empty database. */
  make(options?: DrizzleRepositoryOptions): Promise<DrizzleRepository>;
  /**
   * Two repositories on one empty database, as two servers sharing it have: each on its own connection, but for
   * PGlite (one connection in all) and the `pg` driver test (a pool of one on PGlite's socket).
   */
  pair(): Promise<[DrizzleRepository, DrizzleRepository]>;
  /** One repository per set of options, all on one empty database (servers with different encryption keys, say). */
  share(options: DrizzleRepositoryOptions[]): Promise<DrizzleRepository[]>;
}

/**
 * What a test needs of the database under a repository that the repository itself can't do: run a statement, and read
 * a response's stored `pii_keys` (null when the column is null).
 */
export interface RawAccess {
  exec(statement: string): Promise<void>;
  piiKeys(responseId: string): Promise<string[] | null>;
  /** A text column of a row as it is stored. */
  cell(table: string, column: string, id: string): Promise<string | null>;
}
const raws = new WeakMap<DrizzleRepository, RawAccess>();
/** The raw access of a repository made by `make` or `share`. */
export const rawOf = (repo: DrizzleRepository): RawAccess => raws.get(repo)!;
const parsed = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : (v ?? null)) as string[] | null;
const rawSql = (db: PgDb | Awaited<ReturnType<typeof createMysqlDb>>, repo: DrizzleRepository): DrizzleRepository => {
  const run = db as unknown as { execute(q: unknown): Promise<unknown> };
  const rowsOf = (r: unknown) => (Array.isArray(r) ? (Array.isArray(r[0]) ? r[0] : r) : (r as { rows: unknown[] }).rows) as Record<string, unknown>[];
  raws.set(repo, {
    exec: async (statement) => void (await run.execute(sql.raw(statement))),
    piiKeys: async (id) => parsed(rowsOf(await run.execute(sql`select pii_keys from responses where id = ${id}`))[0]?.pii_keys),
    cell: async (table, column, id) => (rowsOf(await run.execute(sql`select ${sql.raw(column)} as v from ${sql.raw(table)} where id = ${id}`))[0]?.v ?? null) as string | null,
  });
  return repo;
};
const rawSqlite = (db: ReturnType<typeof createSqliteDb>, repo: DrizzleRepository): DrizzleRepository => {
  const one = (statement: string, id: string) => db.$client.prepare(statement).get(id) as Record<string, unknown> | undefined;
  raws.set(repo, {
    exec: async (statement) => void db.$client.exec(statement),
    piiKeys: async (id) => parsed(one("select pii_keys from responses where id = ?", id)?.pii_keys),
    cell: async (table, column, id) => (one(`select ${column} as v from ${table} where id = ?`, id)?.v ?? null) as string | null,
  });
  return repo;
};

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
    for (const t of tables as { name: string }[]) await conn.query(`delete from \`${t.name}\``);
    await conn.query("set foreign_key_checks = 1");
  } finally {
    conn.release();
  }
}

let pglite: PgDb | undefined;
let real: Promise<PgDb> | undefined;
let wire: Promise<PgDb> | undefined;
let realTwin: Promise<PgDb> | undefined;
let mysql: ReturnType<typeof createMysqlDb> | undefined;
let mysqlTwin: ReturnType<typeof createMysqlDb> | undefined;

/** PGlite in-process, emptied. */
async function pgliteDb() {
  if (!pglite) {
    pglite = drizzle(new PGlite(), { schema }) as unknown as PgDb;
    await migrate(pglite as never, { migrationsFolder: postgresMigrationsFolder });
  }
  await empty(pglite);
  return pglite;
}

/** PGlite behind a socket, emptied, so the real `pg` driver and `createPostgresDb` (its pool and migrations) are what runs. */
async function wireDb() {
  wire ??= (async () => {
    const server = new PGLiteSocketServer({ db: await PGlite.create(), port: 0, host: "127.0.0.1" });
    await server.start();
    const [host, port] = server.getServerConn().split(":");
    return createPostgresDb({ host, port: Number(port), user: "postgres", database: "postgres", max: 1 });
  })();
  const db = await wire;
  await empty(db);
  return db;
}

async function realDb() {
  real ??= createPostgresDb(process.env.KVESTO_TEST_POSTGRES_URL!);
  const db = await real;
  await empty(db);
  return db;
}

async function mysqlDb() {
  mysql ??= createMysqlDb(process.env.KVESTO_TEST_MYSQL_URL!);
  const db = await mysql;
  await emptyMysql(db);
  return db;
}

/**
 * The databases the repository tests run against: SQLite in memory, Postgres in-process (PGlite), and, when
 * `KVESTO_TEST_POSTGRES_URL` is set (CI starts one in a container), a real Postgres server, and, with
 * `KVESTO_TEST_MYSQL_URL`, a real MySQL server (there is no in-process MySQL to run them against otherwise).
 */
export const backends: Backend[] = [
  {
    name: "sqlite",
    make: async (options) => {
      const db = createSqliteDb(":memory:");
      return rawSqlite(db, drizzleRepository(db, options));
    },
    async pair() {
      // Two connections to one file (an in-memory database belongs to its connection).
      const dir = mkdtempSync(join(tmpdir(), "kvesto-pair-"));
      const dbs = [createSqliteDb(join(dir, "kvesto.db")), createSqliteDb(join(dir, "kvesto.db"))];
      onTestFinished(() => {
        for (const db of dbs) db.$client.close();
        rmSync(dir, { recursive: true, force: true });
      });
      return [drizzleRepository(dbs[0]!), drizzleRepository(dbs[1]!)];
    },
    async share(options) {
      const dir = mkdtempSync(join(tmpdir(), "kvesto-share-"));
      const dbs = options.map(() => createSqliteDb(join(dir, "kvesto.db")));
      onTestFinished(() => {
        for (const db of dbs) db.$client.close();
        rmSync(dir, { recursive: true, force: true });
      });
      return dbs.map((db, i) => rawSqlite(db, drizzleRepository(db, options[i])));
    },
  },
  {
    name: "postgres (pglite)",
    make: async (options) => {
      const db = await pgliteDb();
      return rawSql(db, postgresRepository(db, options));
    },
    async pair() {
      const db = await pgliteDb();
      return [postgresRepository(db), postgresRepository(db)];
    },
    async share(options) {
      const db = await pgliteDb();
      return options.map((o) => rawSql(db, postgresRepository(db, o)));
    },
  },
  {
    name: "postgres (pg driver)",
    make: async (options) => {
      const db = await wireDb();
      return rawSql(db, postgresRepository(db, options));
    },
    async pair() {
      const db = await wireDb();
      return [postgresRepository(db), postgresRepository(db)];
    },
    async share(options) {
      const db = await wireDb();
      return options.map((o) => rawSql(db, postgresRepository(db, o)));
    },
  },
  ...(process.env.KVESTO_TEST_POSTGRES_URL
    ? [
        {
          name: "postgres (server)",
          make: async (options?: DrizzleRepositoryOptions) => {
            const db = await realDb();
            return rawSql(db, postgresRepository(db, options));
          },
          async pair(): Promise<[DrizzleRepository, DrizzleRepository]> {
            const db = await realDb(); // migrated before the second pool starts, so the two don't migrate at once
            realTwin ??= createPostgresDb(process.env.KVESTO_TEST_POSTGRES_URL!);
            return [postgresRepository(db), postgresRepository(await realTwin)];
          },
          async share(options: DrizzleRepositoryOptions[]) {
            const db = await realDb();
            return options.map((o) => rawSql(db, postgresRepository(db, o)));
          },
        },
      ]
    : []),
  ...(process.env.KVESTO_TEST_MYSQL_URL
    ? [
        {
          name: "mysql (server)",
          make: async (options?: DrizzleRepositoryOptions) => {
            const db = await mysqlDb();
            return rawSql(db, mysqlRepository(db, options));
          },
          async pair(): Promise<[DrizzleRepository, DrizzleRepository]> {
            const db = await mysqlDb();
            mysqlTwin ??= createMysqlDb(process.env.KVESTO_TEST_MYSQL_URL!);
            return [mysqlRepository(db), mysqlRepository(await mysqlTwin)];
          },
          async share(options: DrizzleRepositoryOptions[]) {
            const db = await mysqlDb();
            return options.map((o) => rawSql(db, mysqlRepository(db, o)));
          },
        },
      ]
    : []),
];
