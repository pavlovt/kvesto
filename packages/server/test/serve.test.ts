import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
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
afterAll(() => vi.restoreAllMocks());

const until = async (done: () => boolean, ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (done()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return done();
};

/** The command itself, in this process: only the listening is left out, and `process.exit` is watched. */
async function command(file: string, env: Record<string, string> = {}, exitStops = false) {
  const exit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    // A real exit ends the program there: with `exitStops` the start stops at the first exit, as it would.
    if (exitStops) throw new Error(`exit ${code}`);
  }) as never);
  exit.mockClear();
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  for (const [name, value] of Object.entries({ KVESTO_DB: file, KVESTO_API_KEYS: "test-key", KVESTO_APP: "off", KVESTO_DATABASE_URL: "", KVESTO_SURVEYS_DIR: "", KVESTO_PURGE_HOURS: "", KVESTO_SECRET: "", ...env })) {
    if (value) vi.stubEnv(name, value);
    else vi.stubEnv(name, undefined);
  }
  vi.resetModules();
  let handler: ((request: Request) => Response | Promise<Response>) | undefined;
  vi.doMock("@hono/node-server", () => ({
    serve: (options: { fetch: typeof handler }) => {
      handler = options.fetch;
      return { close: (done: () => void) => done() };
    },
  }));
  const before = new Set(process.listeners("SIGTERM"));
  const restore = () => {
    for (const l of process.listeners("SIGTERM")) if (!before.has(l)) process.off("SIGTERM", l);
    for (const l of process.listeners("SIGINT")) if (!before.has(l)) process.off("SIGINT", l);
    vi.doUnmock("@hono/node-server");
    vi.unstubAllEnvs();
    // `exit` stays mocked until the file ends: an earlier start's 10-second shutdown timer may fire after this.
    log.mockRestore();
  };
  cleanup.push(restore);
  try {
    await import("../src/serve.js");
  } catch (e) {
    if (!exitStops || !String(e).includes("exit ")) throw e;
  }
  return {
    exit,
    logged: () => log.mock.calls.map((c) => String(c[0])),
    /** A request to the app it serves. */
    request: (path: string, init: RequestInit = {}) => Promise.resolve(handler!(new Request(`http://kvesto.test${path}`, init))),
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

  it.each(["1.5", "-1", "abc"])("refuses KVESTO_TRUST_PROXY=%s: it must be a whole number, 0 or more (M93)", async (value) => {
    const dir = mkdtempSync(join(tmpdir(), "kvesto-serve-"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    cleanup.push(() => {
      errors.mockRestore();
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });
    const server = await command(join(dir, "kvesto.db"), { KVESTO_TRUST_PROXY: value });
    expect(server.exit).toHaveBeenCalledWith(1);
    expect(errors.mock.calls.map((c) => String(c[0])).join("\n")).toContain("KVESTO_TRUST_PROXY must be a whole number, 0 or more");
    await server.stop();
  }, 15_000);

  it("says which setting `reencrypt` is missing, and runs before the seeding (M93)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kvesto-serve-"));
    const surveys = join(dir, "surveys");
    mkdirSync(surveys);
    writeFileSync(join(surveys, "s.json"), JSON.stringify(survey()));
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const argv = process.argv;
    cleanup.push(() => {
      process.argv = argv;
      errors.mockRestore();
      // The start stopped before it could shut down, so its database file may stay locked on Windows.
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      } catch {
        // Left in the temporary folder.
      }
    });
    process.argv = [argv[0]!, "serve.js", "reencrypt"];
    const server = await command(join(dir, "kvesto.db"), { KVESTO_SURVEYS_DIR: surveys }, true);
    expect(server.exit).toHaveBeenCalledWith(1);
    expect(errors.mock.calls.map((c) => String(c[0])).join("\n")).toContain("KVESTO_ENCRYPTION_KEYS");
    expect(server.logged().some((l) => l.startsWith("Added the survey"))).toBe(false);
  }, 15_000);

  it("gives no localhost origins by default when sign-in is on (M93)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kvesto-serve-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
    const server = await command(join(dir, "kvesto.db"), { KVESTO_API_KEYS: "", KVESTO_LOCAL_ACCOUNTS: "on", KVESTO_SECRET: "a-long-random-secret" });
    const res = await server.request("/surveys", { method: "OPTIONS", headers: { origin: "http://localhost:5173", "access-control-request-method": "GET" } });
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    await server.stop();
  }, 15_000);

  it("passes KVESTO_SESSION_HOURS to the OIDC sign-in too (M93)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kvesto-serve-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
    let options: { sessionSeconds?: number } | undefined;
    vi.doMock("../src/oidc.js", async (original) => ({
      ...(await original<typeof import("../src/oidc.js")>()),
      oidcLogin: (o: { sessionSeconds?: number }) => {
        options = o;
        return { routes: new Hono() };
      },
    }));
    cleanup.push(() => vi.doUnmock("../src/oidc.js"));
    const server = await command(join(dir, "kvesto.db"), {
      KVESTO_SESSION_HOURS: "2",
      KVESTO_SECRET: "a-long-random-secret",
      KVESTO_OIDC_ISSUER: "https://idp.example.com",
      KVESTO_OIDC_CLIENT_ID: "kvesto",
      KVESTO_PUBLIC_URL: "https://forms.example.com",
    });
    expect(options?.sessionSeconds).toBe(7200);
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

  it("warns once about a KVESTO_SECRET shorter than 32 characters, and starts anyway (M93)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kvesto-serve-"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    cleanup.push(() => {
      warn.mockRestore();
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });
    const short = await command(join(dir, "kvesto.db"), { KVESTO_SECRET: "only-twenty-chars-ok" });
    expect(warn.mock.calls.filter((c) => String(c[0]).includes("KVESTO_SECRET"))).toHaveLength(1);
    expect(String(warn.mock.calls[0]![0])).toContain("32");
    expect(String(warn.mock.calls[0]![0])).not.toContain("only-twenty-chars-ok");
    expect((await short.request("/health")).status).toBe(200);
    expect(await short.stop()).toBe(0);

    warn.mockClear();
    const long = await command(join(dir, "kvesto.db"), { KVESTO_SECRET: "x".repeat(32) });
    expect(warn.mock.calls.filter((c) => String(c[0]).includes("KVESTO_SECRET"))).toHaveLength(0);
    expect(await long.stop()).toBe(0);
  }, 20_000);

  it.each(["maybe", "2"])("refuses KVESTO_LEGACY_KEYS=%s: it must be on or off (M93)", async (value) => {
    const dir = mkdtempSync(join(tmpdir(), "kvesto-serve-"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    cleanup.push(() => {
      errors.mockRestore();
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });
    const server = await command(join(dir, "kvesto.db"), { KVESTO_LEGACY_KEYS: value });
    expect(server.exit).toHaveBeenCalledWith(1);
    expect(errors.mock.calls.map((c) => String(c[0])).join("\n")).toContain("KVESTO_LEGACY_KEYS must be on or off");
    await server.stop();
  }, 15_000);

  it("passes KVESTO_LEGACY_KEYS to createApp, on unless it says off (M93)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kvesto-serve-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
    const seen: (boolean | undefined)[] = [];
    vi.doMock("../src/app.js", async (original) => {
      const real = await original<typeof import("../src/app.js")>();
      return { ...real, createApp: (o: Parameters<typeof real.createApp>[0]) => (seen.push(o.legacyKeys), real.createApp(o)) };
    });
    cleanup.push(() => vi.doUnmock("../src/app.js"));
    for (const value of ["", "off", "on"]) {
      const server = await command(join(dir, "kvesto.db"), { KVESTO_LEGACY_KEYS: value });
      expect((await server.request("/health")).status).toBe(200);
      expect(await server.stop()).toBe(0);
    }
    expect(seen).toEqual([true, false, true]);
  }, 30_000);

  it.each([
    [{ KVESTO_SEALED_FORMAT: "3" }, "KVESTO_SEALED_FORMAT must be 1 or 2"],
    [{ KVESTO_SEALED_FORMAT: "two" }, "KVESTO_SEALED_FORMAT must be 1 or 2"],
    [{ KVESTO_SEALED_V1: "maybe" }, "KVESTO_SEALED_V1 must be on or off"],
    [{ KVESTO_SEALED_FORMAT: "1", KVESTO_SEALED_V1: "off" }, "KVESTO_SEALED_FORMAT=1 needs KVESTO_SEALED_V1 on"],
  ])("refuses %o: %s (M93)", async (env, message) => {
    const dir = mkdtempSync(join(tmpdir(), "kvesto-serve-"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    cleanup.push(() => {
      errors.mockRestore();
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      } catch {
        // The start stopped before it could shut down, so its database file may stay locked on Windows.
      }
    });
    const server = await command(join(dir, "kvesto.db"), { KVESTO_ENCRYPTION_KEYS: `k1:${Buffer.alloc(32, 1).toString("base64")}`, ...env }, true);
    expect(server.exit).toHaveBeenCalledWith(1);
    expect(errors.mock.calls.map((c) => String(c[0])).join("\n")).toContain(message);
  }, 15_000);

  it("writes the second sealed format unless KVESTO_SEALED_FORMAT=1, `reencrypt` follows it, and KVESTO_SEALED_V1=off refuses the first (M93)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kvesto-serve-"));
    const file = join(dir, "kvesto.db");
    const key = Buffer.alloc(32, 1).toString("base64");
    const db = createSqliteDb(file);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const argv = process.argv;
    cleanup.push(() => {
      process.argv = argv;
      errors.mockRestore();
      db.$client.close();
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      } catch {
        // The `reencrypt` runs exited without closing their database, so the file may stay locked on Windows.
      }
    });
    const pii = { ...survey(), pages: [{ id: "p", elements: [{ id: "q", type: "text" as const, title: "Q", pii: true }] }] };
    const env = { KVESTO_ENCRYPTION_KEYS: `k1:${key}` };
    const stored = () => (db.$client.prepare("select answers from responses order by created_at").all() as { answers: string }[]).map((r) => /kv:enc:\d:k1:/.exec(r.answers)?.[0]);
    const post = (server: Awaited<ReturnType<typeof command>>, path: string, body: unknown) =>
      server.request(path, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer test-key" }, body: JSON.stringify(body) });
    const list = async (server: Awaited<ReturnType<typeof command>>) => server.request("/surveys/s/responses", { headers: { authorization: "Bearer test-key" } });

    // A careful upgrade: the new release keeps writing the first format.
    const careful = await command(file, { ...env, KVESTO_SEALED_FORMAT: "1" });
    expect((await post(careful, "/surveys", pii)).status).toBe(201);
    expect((await post(careful, "/surveys/s/publish", {})).status).toBe(201);
    expect((await post(careful, "/surveys/s/responses", { answers: { q: "one" } })).status).toBe(201);
    expect(await careful.stop()).toBe(0);
    expect(stored()).toEqual(["kv:enc:1:k1:"]);

    // The default: new values in the second format, the first still read.
    const server = await command(file, env);
    expect((await post(server, "/surveys/s/responses", { answers: { q: "two" } })).status).toBe(201);
    expect(((await (await list(server)).json()) as { items: { answers: { q: string } }[] }).items.map((r) => r.answers.q).sort()).toEqual(["one", "two"]);
    expect(await server.stop()).toBe(0);
    expect(stored()).toEqual(["kv:enc:1:k1:", "kv:enc:2:k1:"]);

    // With the first format refused before `reencrypt` ran, reading fails rather than show a value that is not tied to its place.
    const early = await command(file, { ...env, KVESTO_SEALED_V1: "off" });
    expect((await list(early)).status).toBe(500);
    expect(await early.stop()).toBe(0);

    process.argv = [argv[0]!, "serve.js", "reencrypt"];
    const moved = await command(file, { ...env, KVESTO_SEALED_V1: "off" }, true);
    expect(moved.exit).toHaveBeenCalledWith(0);
    expect(moved.logged().join("\n")).toMatch(/Re-encrypted 1 responses, .* with key "k1" in format 2; nothing is left in format 1/);
    expect(stored()).toEqual(["kv:enc:2:k1:", "kv:enc:2:k1:"]);
    process.argv = argv;
    const strict = await command(file, { ...env, KVESTO_SEALED_V1: "off" });
    expect(((await (await list(strict)).json()) as { items: unknown[] }).items).toHaveLength(2);
    expect(await strict.stop()).toBe(0);

    // The way back before installing an older version.
    process.argv = [argv[0]!, "serve.js", "reencrypt"];
    const back = await command(file, { ...env, KVESTO_SEALED_FORMAT: "1" }, true);
    expect(back.exit).toHaveBeenCalledWith(0);
    expect(back.logged().join("\n")).toMatch(/Re-encrypted 2 responses, .* with key "k1" in format 1; nothing is left in format 2/);
    expect(stored()).toEqual(["kv:enc:1:k1:", "kv:enc:1:k1:"]);
  }, 60_000);

  it("accepts tokens made with POST /tokens when only KVESTO_API_KEYS is set, limited as in the sign-in setup (M92)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kvesto-serve-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
    const server = await command(join(dir, "kvesto.db"));
    const call = (method: string, path: string, key?: string, body?: unknown) =>
      server.request(path, {
        method,
        headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const make = async (body: unknown) => (await (await call("POST", "/tokens", "test-key", body)).json()) as { id: string; token: string };

    const { token: editor } = await make({ name: "ed", role: "editor" });
    expect(editor).toMatch(/^kvt_/);
    expect((await call("POST", "/surveys", editor, survey())).status).toBe(201);
    expect((await call("GET", "/surveys", editor)).status).toBe(200);
    expect((await call("POST", "/surveys/s/publish", editor, {})).status).toBe(201);
    expect((await call("GET", "/surveys/s/responses", editor)).status).toBe(200);
    // Making tokens is still for the admin key.
    expect((await call("POST", "/tokens", editor, { name: "more", role: "owner" })).status).toBe(403);
    expect((await call("GET", "/surveys", "test-key")).status).toBe(200);

    // A token for one survey reaches only that one, and an action it doesn't have is refused.
    const { token: reader } = await make({ name: "r", actions: ["response:read"], surveyIds: ["s"] });
    expect((await call("GET", "/surveys/s/responses", reader)).status).toBe(200);
    expect((await call("GET", "/surveys", reader)).status).toBe(403);
    expect((await call("POST", "/surveys/s/publish", reader, {})).status).toBe(403);

    // An unknown or revoked token, or no token at all, is a 401.
    expect((await call("GET", "/surveys", "kvt_nope_nope")).status).toBe(401);
    expect((await call("GET", "/surveys")).status).toBe(401);
    const revoked = await make({ name: "gone", role: "viewer" });
    expect((await call("DELETE", `/tokens/${revoked.id}`, "test-key")).status).toBe(204);
    expect((await call("GET", "/surveys", revoked.token)).status).toBe(401);
    expect(await server.stop()).toBe(0);
  }, 15_000);

  it("stays open with neither KVESTO_API_KEYS nor sign-in", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kvesto-serve-"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    cleanup.push(() => {
      warn.mockRestore();
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });
    const server = await command(join(dir, "kvesto.db"), { KVESTO_API_KEYS: "" });
    expect((await server.request("/surveys")).status).toBe(200);
    expect(await server.stop()).toBe(0);
  }, 15_000);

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
