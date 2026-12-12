import { getTableName, is } from "drizzle-orm";
import { MySqlTable } from "drizzle-orm/mysql-core";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { describe, expect, it } from "vitest";
import { mysqlMigrationsFolder, mysqlTables } from "../src/index.js";

// MySQL itself only runs in CI (KVESTO_TEST_MYSQL_URL); these checks need no server.
describe("the MySQL migrations", () => {
  const statements = readMigrationFiles({ migrationsFolder: mysqlMigrationsFolder }).flatMap((m) => m.sql);
  const created = statements.filter((s) => /CREATE TABLE/i.test(s));

  it("create every table of the schema", () => {
    const tables = Object.values(mysqlTables).filter((t): t is MySqlTable => is(t, MySqlTable)).map((t) => getTableName(t));
    expect(created.map((s) => /CREATE TABLE `(\w+)`/.exec(s)![1]).sort()).toEqual(tables.sort());
  });

  it("make every table case-sensitive, so ids are as they are in SQLite", () => {
    for (const s of created) expect(s, s.slice(0, 40)).toMatch(/COLLATE utf8mb4_bin;?\s*$/);
  });

  it("keep one index on the local emails of users", () => {
    expect(statements.join("\n")).toMatch(/`local_email` varchar\(255\) GENERATED ALWAYS AS .*VIRTUAL/);
    expect(statements.join("\n")).toMatch(/users_local_email_idx` UNIQUE\(`local_email`\)/);
  });
});
