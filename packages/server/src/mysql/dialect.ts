/** What is MySQL's own in the repository it shares with Postgres. See `../shared/dialect.ts`. */
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { isUniqueViolation } from "../workspaces.js";
import type { Dialect } from "../shared/dialect.js";
import { affected, type MysqlDb } from "./db.js";
import { locks } from "./schema.js";

type MysqlTx = Parameters<Parameters<MysqlDb["transaction"]>[0]>[0];

export const mysqlDialect: Dialect = {
  // Each statement of a transaction sees what has been committed so far: with the survey row locked first, a quota or limit check sees the response that was stored just before it.
  transaction: (db, run) => (db as unknown as MysqlDb).transaction(run as never, { isolationLevel: "read committed" }),
  async changed(q) {
    return affected(await q);
  },
  async upsert(q, _target, set) {
    await (q as unknown as { onDuplicateKeyUpdate(config: { set: Record<string, unknown> }): PromiseLike<unknown> }).onDuplicateKeyUpdate({ set });
  },
  async insertIgnore(db, table, row) {
    // `insert ignore` leaves a row that is there already as it is, and counts no row for it.
    return affected(await (db as unknown as MysqlDb).insert(table as never).ignore().values(row as never));
  },
  async lock(tx, key) {
    // The upsert takes an exclusive lock on the row, kept until the transaction ends, so the next one waits here.
    const name = createHash("sha256").update(key).digest("hex").slice(0, 64);
    await (tx as unknown as MysqlTx).insert(locks).values({ name }).onDuplicateKeyUpdate({ set: { name } });
  },
  async insertNew(q) {
    try {
      await q;
      return true;
    } catch (e) {
      if (isUniqueViolation(e)) return false;
      throw e;
    }
  },
  async auditLock(tx) {
    // The upsert locks the `audit-log` row until the transaction ends (as `workspaces.ts` does for its names, which
    // are hashes, so they can't be this one): another server's append waits here, then reads the tail this one wrote.
    await (tx as unknown as MysqlTx).insert(locks).values({ name: "audit-log" }).onDuplicateKeyUpdate({ set: { name: "audit-log" } });
  },
  emptyBytes: (data) => sql`length(${data}) = 0`,
  never: () => sql`1 = 0`,
  hiddenIs: (meta, name, value) => sql`json_unquote(json_extract(${meta}, ${`$.hidden.${JSON.stringify(name)}`})) = ${value} collate utf8mb4_bin`,
  answerIs(answers, q, value) {
    const path = `$.${JSON.stringify(q)}`;
    return sql`(json_unquote(json_extract(${answers}, ${path})) = ${value} collate utf8mb4_bin OR (json_type(json_extract(${answers}, ${path})) = 'ARRAY' AND json_contains(json_extract(${answers}, ${path}), json_quote(${value}))))`;
  },
  lacksKey: (keys, q) => sql`coalesce(json_contains(${keys}, json_quote(${q})), 0) = 0`,
  isTest: (meta, only) => sql`coalesce(json_contains(${meta}, 'true', '$.test'), 0) = ${only ? 1 : 0}`,
  hasTag: (responseId, tag) => sql`EXISTS (SELECT 1 FROM response_reviews rr WHERE rr.response_id = ${responseId} AND json_contains(rr.tags, json_quote(${tag})))`,
  hasFlag: (meta, flag) => sql`coalesce(json_contains(${meta}, json_quote(${flag}), '$.quality.flags'), 0) = 1`,
  unflagged: (meta) => sql`COALESCE(json_length(${meta}, '$.quality.flags'), 0) = 0`,
  mentions: (answers, fileId) => sql`locate(${fileId}, cast(${answers} as char character set utf8mb4) collate utf8mb4_bin) > 0`,
};
