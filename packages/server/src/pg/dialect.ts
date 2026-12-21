/** What is Postgres' own in the repository it shares with MySQL. See `../shared/dialect.ts`. */
import { sql } from "drizzle-orm";
import type { Dialect } from "../shared/dialect.js";

export const pgDialect: Dialect = {
  transaction: (db, run) => db.transaction(run),
  async changed(q, id) {
    return (await q.returning({ id })).length;
  },
  async upsert(q, target, set) {
    await q.onConflictDoUpdate({ target, set: set as never });
  },
  async insertIgnore(db, table, row, id) {
    const q = db.insert(table).values(row as never).onConflictDoNothing();
    if (id) return (await q.returning({ id })).length;
    await q;
    return 0;
  },
  async lock(tx, key) {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${key}))`);
  },
  async insertNew(q, target, id) {
    return (await q.onConflictDoNothing({ target }).returning({ id })).length > 0;
  },
  async auditLock(tx) {
    // Held until the transaction ends, so another server's append waits here, then reads the tail this one wrote.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('audit-log'))`);
  },
  emptyBytes: (data) => sql`octet_length(${data}) = 0`,
  never: () => sql`false`,
  hiddenIs: (meta, name, value) => sql`jsonb_extract_path_text(${meta}, 'hidden', ${name}) = ${value}`,
  answerIs: (answers, q, value) => sql`(jsonb_extract_path_text(${answers}, ${q}) = ${value} OR (jsonb_typeof(jsonb_extract_path(${answers}, ${q})) = 'array' AND jsonb_extract_path(${answers}, ${q}) @> jsonb_build_array(${value}::text)))`,
  lacksKey: (keys, q) => sql`NOT coalesce(${keys} @> jsonb_build_array(${q}::text), false)`,
  isTest: (meta, only) => sql`${only ? sql`` : sql`NOT `}coalesce(${meta} @> '{"test":true}'::jsonb, false)`,
  hasTag: (responseId, tag) => sql`EXISTS (SELECT 1 FROM response_reviews rr, jsonb_array_elements_text(rr.tags) t(value) WHERE rr.response_id = ${responseId} AND t.value = ${tag})`,
  hasFlag: (meta, flag) => sql`EXISTS (SELECT 1 FROM jsonb_array_elements_text(${meta} #> '{quality,flags}') f(value) WHERE f.value = ${flag})`,
  unflagged: (meta) => sql`COALESCE(jsonb_array_length(${meta} #> '{quality,flags}'), 0) = 0`,
  mentions: (answers, fileId) => sql`strpos(${answers}::text, ${fileId}) > 0`,
};
