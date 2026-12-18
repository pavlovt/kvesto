import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, createSqliteDb, drizzleRepository, openAccess } from "../src/index.js";
import { shutdown } from "../src/shutdown.js";

const survey = (settings: Record<string, unknown> = {}) => ({
  schemaVersion: 1 as const,
  id: "s",
  title: "T",
  settings,
  pages: [{ id: "p", elements: [{ id: "q", type: "text" as const, title: "Q" }] }],
});

const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).forEach((f) => f()));

const until = async (done: () => boolean, ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (done()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return done();
};

/** The command itself, in this process: only the listening is left out, and `process.exit` is watched. */
async function command(file: string, env: Record<string, string> = {}) {
  const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  for (const [name, value] of Object.entries({ KVESTO_DB: file, KVESTO_API_KEYS: "test-key", KVESTO_APP: "off", KVESTO_DATABASE_URL: "", KVESTO_SURVEYS_DIR: "", KVESTO_PURGE_HOURS: "", KVESTO_SECRET: "", ...env })) {
    if (value) vi.stubEnv(name, value);
    else vi.stubEnv(name, undefined);
  }
  vi.resetModules();
  vi.doMock("@hono/node-server", () => ({ serve: () => ({ close: (done: () => void) => done() }) }));
  const before = new Set(process.listeners("SIGTERM"));
  const restore = () => {
    for (const l of process.listeners("SIGTERM")) if (!before.has(l)) process.off("SIGTERM", l);
    for (const l of process.listeners("SIGINT")) if (!before.has(l)) process.off("SIGINT", l);
    vi.doUnmock("@hono/node-server");
    vi.unstubAllEnvs();
    exit.mockRestore();
    log.mockRestore();
  };
  cleanup.push(restore);
  await import("../src/serve.js");
  return {
    exit,
    logged: () => log.mock.calls.map((c) => String(c[0])),
    /** Its own shutdown, which closes its database. */
    async stop() {
      for (const l of process.listeners("SIGTERM")) if (!before.has(l)) (l as (signal: string) => void)("SIGTERM");
      // Its own exit(0) ends the shutdown: wait for that one (a refused start called exit(1) before).
      const stopped = await until(() => exit.mock.calls.some((c) => c[0] === 0), 5000);
      restore();
      return stopped ? 0 : "still running";
    },
  };
}

describe("kvesto-server", () => {
  it("deletes responses older than the survey's retentionDays without being asked", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kvesto-serve-"));
    const file = join(dir, "kvesto.db");
    const db = createSqliteDb(file);
    const repo = drizzleRepository(db);
    await repo.saveSurvey(survey({ retentionDays: 30 }));
    await repo.saveResponse("s", { answers: { q: "old" } });
    await repo.saveResponse("s", { answers: { q: "new" } });
    const old = new Date(Date.now() - 40 * 86_400_000).toISOString();
    db.$client.prepare("update responses set created_at = ? where id = (select id from responses limit 1)").run(old);
    const count = () => (db.$client.prepare("select count(*) as n from responses").get() as { n: number }).n;
    expect(count()).toBe(2);

    cleanup.push(() => {
      db.$client.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });
    const server = await command(file);
    expect(await until(() => count() === 1, 5000)).toBe(true);
    // Its own shutdown closes its database, so the file can be removed.
    expect(await server.stop()).toBe(0);
  }, 15_000);

  it("prints a reset link for a local account with `reset-password <email>`, and refuses an unknown email (audit T10)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kvesto-serve-"));
    const file = join(dir, "kvesto.db");
    const db = createSqliteDb(file);
    const repo = drizzleRepository(db);
    const owner = await repo.createFirstOwner({ email: "ana@example.com", name: null, passwordHash: "x" }, new Date().toISOString());
    expect(owner).toBeTruthy();
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const argv = process.argv;
    cleanup.push(() => {
      process.argv = argv;
      errors.mockRestore();
      db.$client.close();
      // The second command's server was never shut down, so its database file may stay locked on Windows.
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      } catch {
        // Left in the temporary folder.
      }
    });
    process.argv = [argv[0]!, "serve.js", "reset-password", "Ana@Example.com"];
    const known = await command(file, { KVESTO_PUBLIC_URL: "https://forms.example.com/" });
    expect(known.logged().some((l) => /^https:\/\/forms\.example\.com\/app#reset=.+\nThe link works once/.test(l))).toBe(true);
    expect(known.exit).toHaveBeenCalledWith(0);
    await known.stop();
    process.argv = [argv[0]!, "serve.js", "reset-password", "nobody@example.com"];
    const unknown = await command(file);
    expect(unknown.exit).toHaveBeenCalledWith(1);
    expect(errors.mock.calls.map((c) => String(c[0])).join("\n")).toContain("There is no local account for nobody@example.com");
  }, 20_000);

  it.each([
    ["KVESTO_SESSION_HOURS", "abc"],
    ["KVESTO_SESSION_HOURS", "0"],
    ["KVESTO_MIN_PASSWORD_LENGTH", "-3"],
    ["KVESTO_MIN_PASSWORD_LENGTH", "x"],
    ["PORT", "http"],
    ["PORT", "0"],
  ])("refuses to start with %s=%s", async (name, value) => {
    const dir = mkdtempSync(join(tmpdir(), "kvesto-serve-"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    cleanup.push(() => {
      errors.mockRestore();
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });
    const server = await command(join(dir, "kvesto.db"), { [name]: value });
    // `process.exit` is mocked, so the server went on: close its database through its own shutdown.
    expect(server.exit).toHaveBeenCalledWith(1);
    expect(errors.mock.calls.map((c) => String(c[0])).join("\n")).toContain(`${name} must be a positive number`);
    await server.stop();
  }, 15_000);

  it("makes a secret once and keeps it when KVESTO_SECRET is not set", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kvesto-serve-"));
    const file = join(dir, "kvesto.db");
    const db = createSqliteDb(file);
    cleanup.push(() => {
      db.$client.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });
    const kept = () => (db.$client.prepare("select value from settings where key = 'secret'").get() as { value: string } | undefined)?.value;

    const first = await command(file);
    const secret = kept();
    expect(secret).toMatch(/^[\w-]{43}$/);
    expect(first.logged().filter((l) => l.includes("KVESTO_SECRET"))).toHaveLength(1);
    expect(first.logged().join("\n")).not.toContain(secret);
    expect(await first.stop()).toBe(0);

    const second = await command(file);
    expect(kept()).toBe(secret);
    expect(await second.stop()).toBe(0);

    // A secret that is given is used, and none is made.
    db.$client.prepare("delete from settings").run();
    const given = await command(file, { KVESTO_SECRET: "a-long-secret-from-the-environment" });
    expect(kept()).toBeUndefined();
    expect(given.logged().filter((l) => l.includes("KVESTO_SECRET"))).toHaveLength(0);
    expect(await given.stop()).toBe(0);
  }, 20_000);

  it("shuts down while an editor's live stream is open, after writing the audit log", async () => {
    const db = createSqliteDb(":memory:");
    const app = createApp({ repository: drizzleRepository(db), authorize: openAccess });
    await app.request("http://kvesto.test/surveys", { method: "POST", body: JSON.stringify(survey()), headers: { "content-type": "application/json" } });
    const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
      const s = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, () => resolve(s));
    });
    cleanup.push(() => (server as unknown as { closeAllConnections(): void }).closeAllConnections());
    const stream = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/surveys/s/live`);
    expect(stream.status).toBe(200);
    const reader = stream.body!.getReader();

    const steps: string[] = [];
    const flush = app.audit.flush;
    app.audit.flush = () => flush().then(() => void steps.push("audit"));
    const done = shutdown(server, app, () => void steps.push("database")).then(() => "closed");
    expect(await Promise.race([done, new Promise((r) => setTimeout(() => r("still open"), 3000))])).toBe("closed");
    expect(steps.at(0)).toBe("audit");
    expect(steps.at(-1)).toBe("database");
    // The editor's stream was ended, not cut: it reads to its end.
    for (let part = await reader.read(); !part.done; part = await reader.read());
  }, 10_000);
});
