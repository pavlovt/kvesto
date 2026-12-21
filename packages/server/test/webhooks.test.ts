import { createServer } from "node:http";
import { describe, expect, it, vi } from "vitest";
import { createApp, createSqliteDb, drizzleRepository, guardOutboundUrl, isPrivateAddress, openAccess, signWebhook, verifyWebhook } from "../src/index.js";
import { getGuarded, postGuarded } from "../src/outbound.js";

const survey = {
  schemaVersion: 1,
  id: "hooked",
  title: "Hooked",
  pages: [{ id: "p", elements: [{ id: "name", type: "text", title: "Name" }] }],
};

/** A public-looking host for tests: the resolver says where it points. */
function setup(addresses: Record<string, string[]>, respond: (url: string) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = vi.fn(async (url: URL | string, init?: RequestInit) => {
    calls.push({ url: String(url), init: init! });
    return respond(String(url));
  });
  const onResponse = vi.fn();
  const app = createApp({
    repository: drizzleRepository(createSqliteDb(":memory:")),
    authorize: openAccess,
    onResponse,
    webhooks: { fetch: fetch as unknown as typeof globalThis.fetch, retryDelays: [0, 0], outbound: { resolve: async (h) => addresses[h] ?? [] } },
  });
  const send = (method: string, path: string, body?: unknown) =>
    app.request(path, { method, ...(body !== undefined ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}) });
  return { app, send, calls, onResponse };
}

describe("outbound URL guard", () => {
  it.each([
    ["10.1.2.3", true],
    ["172.16.0.1", true],
    ["172.32.0.1", false],
    ["192.168.1.1", true],
    ["127.0.0.1", true],
    ["169.254.169.254", true],
    ["100.64.0.1", true],
    ["0.0.0.0", true],
    ["8.8.8.8", false],
    ["::1", true],
    ["fd00::1", true],
    ["fe80::1", true],
    ["::ffff:10.0.0.1", true],
    // The URL parser writes IPv4-mapped addresses in hex: [::ffff:169.254.169.254] becomes [::ffff:a9fe:a9fe].
    ["::ffff:a9fe:a9fe", true],
    ["::ffff:7f00:1", true],
    ["::7f00:1", true],
    ["0:0:0:0:0:ffff:7f00:1", true],
    ["2002:7f00:1::", true],
    ["::ffff:808:808", false],
    ["2606:4700::1111", false],
    // Teredo 2001::/32, the discard prefix 100::/64 and the deprecated site-local fec0::/10.
    ["2001::1", true],
    ["2001:0:4136:e378:8000:63bf:3fff:fdd2", true],
    ["2001:2::1", false],
    ["100::1", true],
    ["100:0:0:0:1::", true],
    ["100:0:0:1::", false],
    ["fec0::1", true],
    ["feff::1", true],
    ["fbff::1", false],
  ])("%s private: %s", (ip, expected) => {
    expect(isPrivateAddress(ip)).toBe(expected);
  });

  it("postGuarded closes the connection once it has the status, even if the body keeps coming", async () => {
    let serverSideClosed!: () => void;
    const closed = new Promise<void>((r) => (serverSideClosed = r));
    const server = createServer((req, res) => {
      req.socket.on("close", serverSideClosed);
      res.writeHead(200, { "content-type": "text/plain" });
      const timer = setInterval(() => res.write("x".repeat(1024)), 10);
      res.on("close", () => clearInterval(timer));
      req.socket.on("error", () => {});
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const { port } = server.address() as { port: number };
      const status = await postGuarded(
        new URL(`http://127.0.0.1:${port}/hook`),
        { headers: {}, body: "{}", signal: AbortSignal.timeout(5000) },
        { allowHttp: true, allowPrivate: true },
      );
      expect(status).toBe(200);
      await expect(Promise.race([closed.then(() => "closed"), new Promise((r) => setTimeout(() => r("open"), 1000))])).resolves.toBe("closed");
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it("refuses http, credentials, local names and names that resolve to private addresses", async () => {
    const resolve = async (h: string) => ({ "good.test": ["93.184.216.34"], "mixed.test": ["93.184.216.34", "10.0.0.5"], "evil.test": ["127.0.0.1"] })[h] ?? [];
    await expect(guardOutboundUrl("http://good.test/x", { resolve })).rejects.toThrow("Only https URLs are allowed");
    await expect(guardOutboundUrl("https://u:p@good.test/x", { resolve })).rejects.toThrow("credentials");
    await expect(guardOutboundUrl("https://localhost/x", { resolve })).rejects.toThrow("not reachable");
    await expect(guardOutboundUrl("https://evil.test/x", { resolve })).rejects.toThrow("private network");
    await expect(guardOutboundUrl("https://mixed.test/x", { resolve })).rejects.toThrow("private network");
    await expect(guardOutboundUrl("https://[::1]/x", { resolve })).rejects.toThrow("private network");
    await expect(guardOutboundUrl("https://[::ffff:169.254.169.254]/x", { resolve })).rejects.toThrow("private network");
    await expect(guardOutboundUrl("https://[::ffff:127.0.0.1]/x", { resolve })).rejects.toThrow("private network");
    await expect(guardOutboundUrl("https://nowhere.test/x", { resolve })).rejects.toThrow("Could not resolve");
    expect((await guardOutboundUrl("https://good.test/x", { resolve })).hostname).toBe("good.test");
    expect((await guardOutboundUrl("http://127.0.0.1:9/x", { allowHttp: true, allowPrivate: true })).port).toBe("9");
  });
});

describe("webhooks", () => {
  it("refuses a webhook to a private address, and shows the secret only once", async () => {
    const { send } = setup({ "hooks.test": ["93.184.216.34"], "inside.test": ["10.0.0.1"] }, () => new Response("ok"));
    await send("POST", "/surveys", survey);
    const bad = await send("POST", "/surveys/hooked/webhooks", { url: "https://inside.test/h" });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(await bad.json())).toContain("private network");
    const created = await send("POST", "/surveys/hooked/webhooks", { url: "https://hooks.test/h" });
    expect(created.status).toBe(201);
    const hook = await created.json();
    expect(hook.secret).toMatch(/^whsec_/);
    expect(hook.events).toEqual(["response.completed"]);
    const list = await (await send("GET", "/surveys/hooked/webhooks")).json();
    expect(list.items).toEqual([{ id: hook.id, url: "https://hooks.test/h", events: ["response.completed"], createdAt: hook.createdAt }]);
  });

  it("delivers a signed event on completion, logs it, and calls onResponse", async () => {
    const { app, send, calls, onResponse } = setup({ "hooks.test": ["93.184.216.34"] }, () => new Response("ok"));
    await send("POST", "/surveys", survey);
    const hook = await (await send("POST", "/surveys/hooked/webhooks", { url: "https://hooks.test/h", events: ["response.completed", "response.updated"] })).json();
    await send("POST", "/surveys/hooked/responses", { answers: { name: "Ana" } });
    await new Promise((r) => setTimeout(r, 10));
    await app.webhooks.flush();
    expect(calls).toHaveLength(1);
    const { init } = calls[0]!;
    const headers = init.headers as Record<string, string>;
    expect(headers["kvesto-event"]).toBe("response.completed");
    expect(init.redirect).toBe("manual");
    const body = init.body as string;
    expect(JSON.parse(body)).toMatchObject({ event: "response.completed", surveyId: "hooked", response: { answers: { name: "Ana" } } });
    expect(verifyWebhook(hook.secret, headers["kvesto-signature"], body)).toBe(true);
    expect(verifyWebhook(hook.secret, headers["kvesto-signature"], body + " ")).toBe(false);
    expect(verifyWebhook("whsec_other", headers["kvesto-signature"], body)).toBe(false);
    expect(onResponse).toHaveBeenCalledWith("response.completed", expect.objectContaining({ answers: { name: "Ana" } }), expect.objectContaining({ id: "hooked" }));
    const log = await (await send("GET", `/surveys/hooked/webhooks/${hook.id}/deliveries`)).json();
    expect(log.items[0]).toMatchObject({ event: "response.completed", status: "succeeded", attempts: 1, lastStatusCode: 200 });
    expect(log.items[0].payload).toBeUndefined();
  });

  it("retries failures with backoff, then gives up", async () => {
    const { app, send, calls } = setup({ "hooks.test": ["93.184.216.34"] }, () => new Response("down", { status: 503 }));
    await send("POST", "/surveys", survey);
    const hook = await (await send("POST", "/surveys/hooked/webhooks", { url: "https://hooks.test/h" })).json();
    await send("POST", "/surveys/hooked/responses", { answers: {} });
    await new Promise((r) => setTimeout(r, 10));
    for (let i = 0; i < 5; i++) {
      await app.webhooks.flush();
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(calls).toHaveLength(3);
    const log = await (await send("GET", `/surveys/hooked/webhooks/${hook.id}/deliveries`)).json();
    expect(log.items[0]).toMatchObject({ status: "failed", attempts: 3, lastStatusCode: 503, lastError: "HTTP 503" });
    app.webhooks.stop();
  });

  it("does not deliver when the host has started resolving to a private address", async () => {
    const addresses: Record<string, string[]> = { "hooks.test": ["93.184.216.34"] };
    const { app, send, calls } = setup(addresses, () => new Response("ok"));
    await send("POST", "/surveys", survey);
    const hook = await (await send("POST", "/surveys/hooked/webhooks", { url: "https://hooks.test/h" })).json();
    addresses["hooks.test"] = ["169.254.169.254"];
    await send("POST", "/surveys/hooked/responses", { answers: {} });
    await new Promise((r) => setTimeout(r, 10));
    await app.webhooks.flush();
    expect(calls).toHaveLength(0);
    const log = await (await send("GET", `/surveys/hooked/webhooks/${hook.id}/deliveries`)).json();
    expect(log.items[0]).toMatchObject({ status: "failed", attempts: 1, lastError: "That address is inside a private network" });
  });

  it("can be removed, and needs the webhook:manage action", async () => {
    const { send } = setup({ "hooks.test": ["93.184.216.34"] }, () => new Response("ok"));
    await send("POST", "/surveys", survey);
    const hook = await (await send("POST", "/surveys/hooked/webhooks", { url: "https://hooks.test/h" })).json();
    expect((await send("DELETE", `/surveys/hooked/webhooks/${hook.id}`)).status).toBe(204);
    expect((await send("DELETE", `/surveys/hooked/webhooks/${hook.id}`)).status).toBe(404);
    const seen: string[] = [];
    const locked = createApp({
      repository: drizzleRepository(createSqliteDb(":memory:")),
      authorize: (_c, r) => (seen.push(r.action), r.action !== "webhook:manage"),
    });
    expect((await locked.request("/surveys/hooked/webhooks")).status).toBe(403);
    expect(seen).toContain("webhook:manage");
  });

  it("logs a failing delivery run instead of crashing the process", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on("unhandledRejection", onUnhandled);
    try {
      const repository = drizzleRepository(createSqliteDb(":memory:"));
      const app = createApp({
        repository: { ...repository, dueDeliveries: () => Promise.reject(new Error("database is locked")) },
        authorize: openAccess,
        webhooks: { fetch: (async () => new Response("ok")) as typeof globalThis.fetch, outbound: { resolve: async () => ["93.184.216.34"] } },
      });
      const send = (method: string, path: string, body?: unknown) =>
        app.request(path, { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });
      await send("POST", "/surveys", survey);
      await send("POST", "/surveys/hooked/webhooks", { url: "https://hooks.test/h" });
      await send("POST", "/surveys/hooked/responses", { answers: {} });
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toEqual([]);
      expect(error).toHaveBeenCalledWith("[kvesto] delivering webhooks failed", expect.any(Error));
    } finally {
      process.off("unhandledRejection", onUnhandled);
      error.mockRestore();
    }
  });

  it("sends deliveries left waiting by an earlier process", async () => {
    const repository = drizzleRepository(createSqliteDb(":memory:"));
    const first = createApp({ repository, authorize: openAccess, webhooks: { outbound: { resolve: async () => ["93.184.216.34"] } } });
    await first.request("/surveys", { method: "POST", body: JSON.stringify(survey), headers: { "content-type": "application/json" } });
    const hook = await (
      await first.request("/surveys/hooked/webhooks", { method: "POST", body: JSON.stringify({ url: "https://hooks.test/h" }), headers: { "content-type": "application/json" } })
    ).json();
    // Queued, but the process stopped before sending it.
    await repository.createDelivery({ webhookId: hook.id, event: "response.completed", payload: "{}" });
    const calls: string[] = [];
    const second = createApp({
      repository,
      authorize: openAccess,
      webhooks: { fetch: (async (url: string) => (calls.push(String(url)), new Response("ok"))) as unknown as typeof globalThis.fetch, outbound: { resolve: async () => ["93.184.216.34"] } },
    });
    await second.request("/health");
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toEqual(["https://hooks.test/h"]);
  });

  it("checks for waiting deliveries on a timer, with no requests coming in", async () => {
    vi.useFakeTimers();
    try {
      const repository = drizzleRepository(createSqliteDb(":memory:"));
      const calls: string[] = [];
      const app = createApp({
        repository,
        authorize: openAccess,
        webhooks: {
          pollEverySeconds: 60,
          fetch: (async (url: string) => (calls.push(String(url)), new Response("ok"))) as unknown as typeof globalThis.fetch,
          outbound: { resolve: async () => ["93.184.216.34"] },
        },
      });
      await repository.createSurvey(survey as never);
      const hook = await repository.createWebhook({ surveyId: "hooked", url: "https://hooks.test/h", secret: "s", events: ["response.completed"] });
      await repository.createDelivery({ webhookId: hook.id, event: "response.completed", payload: "{}" });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(calls).toEqual(["https://hooks.test/h"]);
      app.webhooks.stop();
      await repository.createDelivery({ webhookId: hook.id, event: "response.completed", payload: "{}" });
      await vi.advanceTimersByTimeAsync(120_000);
      expect(calls).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  /** Submits to a survey with one webhook at `url`, sent by Kvesto itself, and returns its delivery log entry. */
  async function deliver(url: string, outbound: Record<string, unknown>) {
    const app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess, webhooks: { retryDelays: [], outbound } });
    const send = (method: string, path: string, body?: unknown) =>
      app.request(path, { method, ...(body !== undefined ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}) });
    await send("POST", "/surveys", survey);
    const hook = await (await send("POST", "/surveys/hooked/webhooks", { url })).json();
    await send("POST", "/surveys/hooked/responses", { answers: { name: "Ana" } });
    await new Promise((r) => setTimeout(r, 10));
    await app.webhooks.flush();
    const log = await (await send("GET", `/surveys/hooked/webhooks/${hook.id}/deliveries`)).json();
    return log.items[0] as { status: string; lastStatusCode: number | null; lastError: string | null };
  }

  it("connects only to an address that passed the check, even when the name then resolves elsewhere", async () => {
    // Registering resolves once, the delivery's check once more; the connection's own lookup gets the private address.
    let asked = 0;
    const resolve = async () => (++asked <= 2 ? ["93.184.216.34"] : ["127.0.0.1"]);
    const entry = await deliver("https://rebind.test/h", { resolve });
    expect(entry).toMatchObject({ status: "failed", lastError: "That address is inside a private network" });
    expect(asked).toBe(3);
  });

  it("sends the signed body to the address the resolver gave", async () => {
    const received: { host?: string; signature?: unknown; body: string }[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        received.push({ host: req.headers.host, signature: req.headers["kvesto-signature"], body });
        res.writeHead(302, { location: "http://127.0.0.1:1/elsewhere" }).end();
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const { port } = server.address() as { port: number };
      const entry = await deliver(`http://hooks.test:${port}/h`, { allowHttp: true, allowPrivate: true, resolve: async () => ["127.0.0.1"] });
      // A redirect is a failed delivery, not a second request.
      expect(entry).toMatchObject({ status: "failed", lastStatusCode: 302 });
      expect(received).toHaveLength(1);
      expect(received[0]).toMatchObject({ host: `hooks.test:${port}`, signature: expect.stringMatching(/^t=\d+,v1=/) });
      expect(JSON.parse(received[0]!.body)).toMatchObject({ response: { answers: { name: "Ana" } } });
    } finally {
      server.close();
    }
  });

  describe("getGuarded (remote choice lists)", () => {
    const local = { allowHttp: true, allowPrivate: true, resolve: async () => ["127.0.0.1"] };
    const serve = async (handler: Parameters<typeof createServer>[1]) => {
      const server = createServer(handler);
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      return { server, port: (server.address() as { port: number }).port };
    };
    const get = (url: string, options: object, maxBytes = 1000) =>
      getGuarded(new URL(url), { headers: { accept: "application/json" }, signal: AbortSignal.timeout(5000), maxBytes }, options);

    it("connects to the address the resolver gave and returns the status and body", async () => {
      const seen: (string | undefined)[] = [];
      const { server, port } = await serve((req, res) => (seen.push(req.headers.host), res.writeHead(200).end('{"a":1}')));
      try {
        expect(await get(`http://lists.test:${port}/x`, local)).toEqual({ status: 200, body: '{"a":1}' });
        expect(seen).toEqual([`lists.test:${port}`]);
      } finally {
        server.close();
      }
    });

    it("refuses a name that resolves to a private address when the connection is made", async () => {
      let asked = 0;
      const resolve = async () => (++asked <= 1 ? ["93.184.216.34"] : ["127.0.0.1"]);
      await guardOutboundUrl("https://rebind.test/x", { resolve });
      await expect(get("https://rebind.test/x", { resolve })).rejects.toThrow("private network");
    });

    it("does not follow a redirect", async () => {
      const { server, port } = await serve((_req, res) => res.writeHead(302, { location: "http://127.0.0.1:1/elsewhere" }).end());
      try {
        expect((await get(`http://lists.test:${port}/x`, local)).status).toBe(302);
      } finally {
        server.close();
      }
    });

    it("stops reading after the limit instead of loading the whole answer", async () => {
      let sent = 0;
      let closed = false;
      const { server, port } = await serve((req, res) => {
        res.writeHead(200);
        req.socket.on("close", () => (closed = true));
        const timer = setInterval(() => {
          sent += 1000;
          if (!res.write("x".repeat(1000))) return;
          if (sent > 50_000_000) clearInterval(timer);
        }, 0);
        req.socket.on("close", () => clearInterval(timer));
      });
      try {
        await expect(get(`http://lists.test:${port}/x`, local, 5000)).rejects.toThrow("too large");
        await new Promise((r) => setTimeout(r, 50));
        expect(closed).toBe(true);
      } finally {
        server.closeAllConnections();
        server.close();
      }
    });
  });

  it("signs with a timestamp that receivers can check for replays", () => {
    const header = signWebhook("s", "{}", 1_000);
    expect(verifyWebhook("s", header, "{}", 300, 1_000_000)).toBe(true);
    expect(verifyWebhook("s", header, "{}", 300, 2_000_000)).toBe(false);
  });
});
