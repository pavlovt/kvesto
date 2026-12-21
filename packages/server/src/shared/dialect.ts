/**
 * What differs between Postgres and MySQL in the repository that the two share (`./repository.ts`). The shared code is
 * typed against Postgres (`PgDb`, the tables of `../pg/schema.js`); `../mysql/dialect.ts` casts at its edge, so the
 * MySQL tables and database are what run underneath. Each member is one place where the SQL differs.
 */
import type { SQL } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import type { PgDb } from "../pg/db.js";
import type * as pgSchema from "../pg/schema.js";

/** The tables, as the shared code sees them: Postgres', which MySQL's are cast to. */
export type PgTables = typeof pgSchema;

/** The transaction `PgDb.transaction` hands out. */
export type Tx = Parameters<Parameters<PgDb["transaction"]>[0]>[0];

/** An UPDATE or DELETE that is not run yet. */
export type Mutation = PromiseLike<unknown> & { returning(fields: { id: AnyPgColumn }): PromiseLike<unknown[]> };

/** An INSERT of one new row that is not run yet. */
export type Insert = PromiseLike<unknown> & { onConflictDoNothing(config: { target: AnyPgColumn }): { returning(fields: { id: AnyPgColumn }): PromiseLike<unknown[]> } };

/** An INSERT with its values that is not run yet. */
export type Upsert = { onConflictDoUpdate(config: { target: AnyPgColumn | AnyPgColumn[]; set: never }): PromiseLike<unknown> };

export interface Dialect {
  transaction<T>(db: PgDb, run: (tx: Tx) => Promise<T>): Promise<T>;
  /** Rows an UPDATE/DELETE matched; Postgres counts them with RETURNING `id`. */
  changed(q: Mutation, id: AnyPgColumn): Promise<number>;
  /** Insert, or update the row that has the same `target` (Postgres; MySQL goes by its keys) with `set`. */
  upsert(q: Upsert, target: AnyPgColumn | AnyPgColumn[], set: Record<string, unknown>): Promise<void>;
  /**
   * Insert a row unless one with the same key is there. With `id` (a column of the row), the number of rows inserted;
   * without it, 0.
   */
  insertIgnore(db: Pick<PgDb, "insert">, table: PgTable, row: Record<string, unknown>, id?: AnyPgColumn): Promise<number>;
  /** Holds a lock named `key` until the transaction ends, so the checks that follow can't race another transaction's. */
  lock(tx: Tx, key: string): Promise<void>;
  /** Insert a row that must not be there yet, unless a row has this `target` (a unique column) already: false then. */
  insertNew(q: Insert, target: AnyPgColumn, id: AnyPgColumn): Promise<boolean>;
  /** Held until the transaction ends, so another server's append to the audit log waits, then reads the tail this one wrote. */
  auditLock(tx: Tx): Promise<void>;
  /** A stored file whose bytes are in the file store. */
  emptyBytes(data: AnyPgColumn): SQL;
  /** A condition nothing meets. */
  never(): SQL;
  hiddenIs(meta: AnyPgColumn, name: string, value: string): SQL;
  answerIs(answers: AnyPgColumn, q: string, value: string): SQL;
  /** The list of personal paths (`responses.pii_keys`) does not hold `q`; true for a null list. */
  lacksKey(keys: AnyPgColumn, q: string): SQL;
  isTest(meta: AnyPgColumn, only: boolean): SQL;
  hasTag(responseId: AnyPgColumn, tag: string): SQL;
  hasFlag(meta: AnyPgColumn, flag: string): SQL;
  unflagged(meta: AnyPgColumn): SQL;
  /** The answers contain the file id (a response refers to a file through its URL, which ends in the id). */
  mentions(answers: AnyPgColumn, fileId: AnyPgColumn): SQL;
}
