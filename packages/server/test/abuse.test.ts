import { describe, expect, it, vi } from "vitest";
import { httpStorage, createSurvey } from "@kvesto/core";
import { clientAddress, createApp, createSqliteDb, drizzleRepository, memoryRateLimitStore, openAccess, turnstileChallenge } from "../src/index.js";
import { startTime, startToken } from "../src/abuse.js";
import { oldStartToken } from "./legacy-keys.js";

const survey = (settings: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  id: "spam",
  title: "Spam",
  settings,
  pages: [{ id: "p", elements: [{ id: "name", type: "text", title: "Name" }] }],
});

function setup(options: Partial<Parameters<typeof createApp>[0]> = {}, settings: Record<string, unknown> = {}) {
  const app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess, ...options });
  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(path, { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), headers: { "content-type": "application/json", ...headers } });
  const answer = (meta?: Record<string, unknown>, headers: Record<string, string> = {}, name = "Ana") =>
    send("POST", "/surveys/spam/responses", { answers: { name }, ...(meta ? { meta } : {}) }, headers);
  return { app, send, answer, ready: send("POST", "/surveys", survey(settings)) };
}

describe("rate limits", () => {
  it("answers 429 with Retry-After over a budget, per address and survey", async () => {
    const { answer, ready, send } = setup({
      rateLimit: { budgets: { "response:create": { limit: 2, windowSeconds: 60 } } },
      clientAddress: { trustProxy: 1 },
    });
    await ready;
    const from = (ip: string) => ({ "x-forwarded-for": ip });
    expect((await answer(undefined, from("1.1.1.1"))).status).toBe(201);
    expect((await answer(undefined, from("1.1.1.1"))).status).toBe(201);
    const limited = await answer(undefined, from("1.1.1.1"));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(Number(limited.headers.get("retry-after"))).toBeLessThanOrEqual(60);
    // Another address has its own budget, and reading the survey isn't limited.
    expect((await answer(undefined, from("2.2.2.2"))).status).toBe(201);
    expect((await send("GET", "/surveys/spam", undefined, from("1.1.1.1"))).status).toBe(200);
  });

  it("limits the admin routes separately", async () => {
    const { send, ready, answer } = setup({ rateLimit: { budgets: { admin: { limit: 2, windowSeconds: 60 } } } });
    expect((await ready).status).toBe(201); // creating the survey is the first admin request
    expect((await send("GET", "/surveys")).status).toBe(200);
    expect((await send("GET", "/surveys")).status).toBe(429);
    expect((await answer()).status).toBe(201);
  });

  it("limits the shared report, which reads every response on each call", async () => {
    const { send, ready } = setup({ rateLimit: { budgets: { admin: { limit: 3, windowSeconds: 60 } } } });
    await ready; // the first admin request
    expect((await send("GET", "/reports/shared")).status).not.toBe(429);
    expect((await send("GET", "/reports/shared")).status).not.toBe(429);
    expect((await send("GET", "/reports/shared")).status).toBe(429);
  });

  it("ignores X-Forwarded-For unless proxies are trusted, and takes the right hop", () => {
    const c = (xff: string) => ({ req: { header: (n: string) => (n === "x-forwarded-for" ? xff : undefined) }, env: { incoming: { socket: { remoteAddress: "10.0.0.1" } } } }) as never;
    expect(clientAddress(c("6.6.6.6"))).toBe("10.0.0.1");
    expect(clientAddress(c("6.6.6.6, 3.3.3.3"), { trustProxy: 1 })).toBe("3.3.3.3");
    expect(clientAddress(c("6.6.6.6, 3.3.3.3, 4.4.4.4"), { trustProxy: 2 })).toBe("3.3.3.3");
  });

  it("uses the socket address when there are fewer X-Forwarded-For entries than trusted proxies", () => {
    const c = (xff?: string) => ({ req: { header: (n: string) => (n === "x-forwarded-for" ? xff : undefined) }, env: { incoming: { socket: { remoteAddress: "10.0.0.1" } } } }) as never;
    // Too few entries: the first one was written by the client, so it is not trusted.
    expect(clientAddress(c("6.6.6.6"), { trustProxy: 2 })).toBe("10.0.0.1");
    expect(clientAddress(c("6.6.6.6, 3.3.3.3"), { trustProxy: 3 })).toBe("10.0.0.1");
    expect(clientAddress(c(), { trustProxy: 1 })).toBe("10.0.0.1");
    // Exactly as many entries as trusted proxies: the first one was added by the outermost trusted proxy.
    expect(clientAddress(c("6.6.6.6, 3.3.3.3"), { trustProxy: 2 })).toBe("6.6.6.6");
  });

  it("warns once when a request has X-Forwarded-For and no proxy is trusted", async () => {
    const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const { answer, ready } = setup({ rateLimit: true, logger });
    await ready;
    expect(logger.warn).not.toHaveBeenCalled();
    await answer(undefined, { "x-forwarded-for": "1.1.1.1" });
    await answer(undefined, { "x-forwarded-for": "2.2.2.2" });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0]![0]).toMatch(/X-Forwarded-For.*trustProxy.*KVESTO_TRUST_PROXY/);
    // With a trusted proxy there is nothing to say.
    const quiet = vi.fn();
    const trusted = setup({ rateLimit: true, logger: { ...logger, warn: quiet }, clientAddress: { trustProxy: 1 } });
    await trusted.ready;
    await trusted.answer(undefined, { "x-forwarded-for": "1.1.1.1" });
    expect(quiet).not.toHaveBeenCalled();
  });

  it("keys on a valid survey id only: any other text shares one bucket (audit S16)", async () => {
    const { answer, ready, send } = setup({ rateLimit: { budgets: { "response:create": { limit: 2, windowSeconds: 60 } } } });
    await ready;
    const post = (id: string) => send("POST", `/surveys/${id}/responses`, { answers: { name: "Ana" } });
    // A padded id (which MySQL would match with "spam"), and texts that can't be an id, count together.
    expect((await post("spam%20")).status).not.toBe(429);
    expect((await post("x.y")).status).not.toBe(429);
    expect((await post("a".repeat(200))).status).toBe(429);
    // A real survey keeps its own budget.
    expect((await answer()).status).toBe(201);
  });

  it("counts a draft read as an admin request (audit S16)", async () => {
    const { send, ready } = setup({ rateLimit: { budgets: { admin: { limit: 2, windowSeconds: 60 } } } });
    await ready; // the first admin request
    expect((await send("GET", "/surveys/spam?draft=true")).status).toBe(200);
    expect((await send("GET", "/surveys/spam?draft=true")).status).toBe(429);
    expect((await send("GET", "/surveys/spam")).status).toBe(200);
  });

  it("caps the memory store, dropping the oldest windows first (audit S16)", () => {
    const store = memoryRateLimitStore({ maxKeys: 3 });
    for (const key of ["a", "b", "c", "d", "e"]) store.hit(key, 60_000);
    expect(store.size()).toBe(3);
    expect(store.hit("e", 60_000).count).toBe(2);
    expect(store.hit("a", 60_000).count).toBe(1);
    expect(store.size()).toBe(3);
  });

  it("uses the store it is given", async () => {
    const store = memoryRateLimitStore();
    const hit = vi.spyOn(store, "hit");
    const { answer, ready } = setup({ rateLimit: { store } });
    await ready;
    await answer();
    expect(hit.mock.calls.some(([key]) => String(key).startsWith("response:create:"))).toBe(true);
  });
});

describe("bot friction", () => {
  it("refuses a filled-in honeypot, and doesn't store the field", async () => {
    const { answer, ready, send } = setup({}, { antiSpam: { honeypot: true } });
    await ready;
    const bot = await answer({ honeypot: "http://spam.test" });
    expect(bot.status).toBe(400);
    expect(await bot.json()).toMatchObject({ reason: "spam" });
    expect((await answer({ honeypot: "" })).status).toBe(201);
    const list = await (await send("GET", "/surveys/spam/responses")).json();
    expect(list.items[0].meta).toBeUndefined();
  });

  it("refuses a submission sooner than minSeconds after the survey was loaded", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { answer, ready, send } = setup({}, { antiSpam: { minSeconds: 5 } });
      await ready;
      expect((await answer()).status).toBe(400);
      const start = (await send("GET", "/surveys/spam")).headers.get("x-kvesto-start")!;
      expect(start).toMatch(/^\d+\./);
      const fast = await answer({ start });
      expect(fast.status).toBe(400);
      expect((await fast.json()).error).toBe("Submitted too fast");
      expect((await answer({ start: start.replace(/\d$/, "0") + "x" })).status).toBe(400);
      vi.setSystemTime(Date.now() + 6_000);
      expect((await answer({ start })).status).toBe(201);
    } finally {
      vi.useRealTimers();
    }
  });

  it("accepts a start token made before the upgrade (0.6) while legacyKeys is on, and stores the response (M93)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const secret = "a-long-signing-secret-for-the-tests";
      const old = oldStartToken(secret, "spam", Date.now() - 10_000);
      const other = oldStartToken(secret, "another-survey", Date.now() - 10_000);
      const on = setup({ signingSecret: secret }, { antiSpam: { minSeconds: 5 } });
      await on.ready;
      // Made by this version: a token for another survey is refused, and its signature isn't the old one.
      const fresh = (await on.send("GET", "/surveys/spam")).headers.get("x-kvesto-start")!;
      expect(fresh.split(".")[1]).not.toBe(oldStartToken(secret, "spam", Number(fresh.split(".")[0])).split(".")[1]);
      expect((await on.answer({ start: other })).status).toBe(400);
      const stored = await on.answer({ start: old });
      expect(stored.status).toBe(201);
      const list = await (await on.send("GET", "/surveys/spam/responses")).json();
      expect(list.items).toHaveLength(1);

      const off = setup({ signingSecret: secret, legacyKeys: false }, { antiSpam: { minSeconds: 5 } });
      await off.ready;
      const refused = await off.answer({ start: old });
      expect(refused.status).toBe(400);
      expect((await refused.json()).error).toBe("Submitted too fast");
      expect((await off.answer({ start: other })).status).toBe(400);
      // A token made now still works with it off.
      const now = (await off.send("GET", "/surveys/spam")).headers.get("x-kvesto-start")!;
      vi.setSystemTime(Date.now() + 6_000);
      expect((await off.answer({ start: now })).status).toBe(201);
    } finally {
      vi.useRealTimers();
    }
  });

  it("checks a start token with the start-token key, and the old key only when asked (M93)", () => {
    const secret = "a-long-signing-secret-for-the-tests";
    const at = Date.now() - 1000;
    expect(startTime(secret, "s", startToken(secret, "s", at))).toBe(at);
    expect(startTime(secret, "t", startToken(secret, "s", at))).toBeNull();
    expect(startTime(secret, "s", oldStartToken(secret, "s", at))).toBeNull();
    expect(startTime(secret, "s", oldStartToken(secret, "s", at), { legacy: true })).toBe(at);
    expect(startTime(secret, "t", oldStartToken(secret, "s", at), { legacy: true })).toBeNull();
    expect(startTime(`${secret}!`, "s", oldStartToken(secret, "s", at), { legacy: true })).toBeNull();
  });

  it("sends the start token from httpStorage, so the runner passes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { app, ready } = setup({}, { antiSpam: { minSeconds: 2 } });
      await ready;
      const storage = httpStorage({ baseUrl: "http://kvesto.test", fetch: ((url: string, init?: RequestInit) => app.request(url, init)) as typeof fetch });
      const loaded = await storage.loadSurvey("spam");
      const model = createSurvey({ survey: loaded!, storage });
      model.setValue("name", "Ana");
      vi.setSystemTime(Date.now() + 3_000);
      expect(await model.complete()).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("checks the challenge token with verifyChallenge (a mocked Turnstile)", async () => {
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      const token = new URLSearchParams(String(init?.body)).get("response");
      return new Response(JSON.stringify({ success: token === "good" }));
    });
    const { answer, ready } = setup({ verifyChallenge: turnstileChallenge("secret", fetch as unknown as typeof globalThis.fetch) }, { antiSpam: { challenge: true } });
    await ready;
    expect((await answer()).status).toBe(400);
    expect((await answer({ challenge: "bad" })).status).toBe(400);
    expect((await answer({ challenge: "good" })).status).toBe(201);
    expect(fetch.mock.calls[0]![0]).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    expect(new URLSearchParams(String(fetch.mock.calls[0]![1]!.body)).get("secret")).toBe("secret");
  });

  it("refuses to save a survey that needs a challenge when the server has no verifyChallenge", async () => {
    const { ready, send } = setup({}, { antiSpam: { challenge: true } });
    const created = await ready;
    expect(created.status).toBe(400);
    expect((await created.json()).issues).toEqual([
      { path: ["settings", "antiSpam", "challenge"], message: "This server can't check a challenge: pass verifyChallenge to createApp" },
    ]);
    // Turning it on in a survey that is already there is refused too, and the survey stays answerable.
    expect((await send("POST", "/surveys", survey())).status).toBe(201);
    expect((await send("PUT", "/surveys/spam", survey({ antiSpam: { challenge: true } }))).status).toBe(400);
    expect((await send("POST", "/surveys/spam/responses", { answers: { name: "Ana" } })).status).toBe(201);
  });

  it("refuses the same answers from the same browser within the duplicate window", async () => {
    const { answer, ready } = setup({}, { antiSpam: { duplicateWindow: 60 } });
    await ready;
    const ua = { "user-agent": "Bot/1.0" };
    expect((await answer(undefined, ua)).status).toBe(201);
    const again = await answer(undefined, ua);
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ reason: "duplicate" });
    expect((await answer(undefined, ua, "Bo")).status).toBe(201);
    expect((await answer(undefined, { "user-agent": "Other" })).status).toBe(201);
  });
});
