import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { createPostgresDb } from "../src/index.js";

describe("createPostgresDb's migration lock", () => {
  it("throws away the connection when the lock can't be given back, so no pooled connection keeps holding it", async () => {
    const server = new PGLiteSocketServer({ db: await PGlite.create(), port: 0, host: "127.0.0.1" });
    await server.start();
    const [host, port] = server.getServerConn().split(":");
    const pool = new pg.Pool({ host, port: Number(port), user: "postgres", database: "postgres", max: 1 });
    const released: unknown[] = [];
    const connect = pool.connect.bind(pool) as () => Promise<pg.PoolClient>;
    pool.connect = (async () => {
      const client = await connect();
      const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
      const release = client.release.bind(client);
      client.query = ((...args: unknown[]) =>
        typeof args[0] === "string" && args[0].includes("pg_advisory_unlock") ? Promise.reject(new Error("connection lost")) : query(...args)) as never;
      client.release = ((err?: Error | boolean) => {
        released.push(err);
        release(err);
      }) as never;
      return client;
    }) as never;
    try {
      await createPostgresDb(pool);
      expect(released).toHaveLength(1);
      expect(released[0]).toBeInstanceOf(Error);
    } finally {
      await pool.end();
      await server.stop();
    }
  });
});

const url = process.env.KVESTO_TEST_POSTGRES_URL;

// Two servers starting at once on an empty database: needs a real Postgres (PGlite takes one connection).
describe.skipIf(!url)("createPostgresDb on a real Postgres", () => {
  it("migrates once when two servers start together", async () => {
    const admin = await createPostgresDb(url!);
    const name = `kvesto_mig_${randomUUID().replace(/-/g, "")}`;
    await admin.$client.query(`create database ${name}`);
    const fresh = new URL(url!);
    fresh.pathname = `/${name}`;
    try {
      const both = await Promise.all([createPostgresDb(fresh.toString()), createPostgresDb(fresh.toString())]);
      const { rows } = await both[0].$client.query("select count(*)::int as n from drizzle.__drizzle_migrations");
      expect(rows[0].n).toBeGreaterThan(0);
      await Promise.all(both.map((db) => db.$client.end()));
    } finally {
      await admin.$client.query(`drop database ${name} with (force)`);
      await admin.$client.end();
    }
  });
});
