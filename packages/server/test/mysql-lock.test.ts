import { describe, expect, it, vi } from "vitest";
import { createMysqlDb } from "../src/mysql/db.js";

describe("createMysqlDb migration lock", () => {
  const fakePool = (got: unknown) => {
    const queries: string[] = [];
    const conn = { query: vi.fn(async (q: string) => (queries.push(q), q.includes("get_lock") ? [[{ got }]] : [[{}]])), release: vi.fn() };
    return { pool: { getConnection: async () => conn, query: async () => [[]] }, queries, conn };
  };
  it.each([0, null, undefined])("refuses to go on when GET_LOCK returned %s", async (got) => {
    const { pool, conn } = fakePool(got);
    await expect(createMysqlDb(pool as never)).rejects.toThrow(/migration lock/);
    expect(conn.release).toHaveBeenCalled();
  });
});
