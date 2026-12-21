import { describe, expect, it, vi } from "vitest";
import { HttpStorageError, offlineQueue, memoryStorage, type SurveyStorage } from "../src/index.js";
import type { ResponseInput } from "@kvesto/schema";
import { fakeIndexedDB } from "./fake-indexeddb.js";

const survey = { schemaVersion: 1, id: "s", title: "S", pages: [{ id: "p", elements: [{ id: "q", type: "text", title: "Q" }] }] } as never;
const response: ResponseInput = { answers: { q: "hello" } };

/** A storage whose network can be switched off; it records what reached the "server" and the keys it saw. */
function flaky() {
  const state = { online: false, failWith: null as unknown, stored: new Map<string, ResponseInput>(), calls: 0 };
  const inner: SurveyStorage = {
    ...memoryStorage(),
    async loadSurvey(id) {
      if (!state.online) throw new TypeError("Failed to fetch");
      return id === "s" ? survey : null;
    },
    async saveResponse(surveyId, input) {
      state.calls++;
      if (state.failWith) throw state.failWith;
      if (!state.online) throw new TypeError("Failed to fetch");
      const key = input.meta!.idempotencyKey as string;
      state.stored.set(key, input);
      return { id: key, surveyId, ...input, createdAt: "now" } as never;
    },
  };
  return { state, inner };
}

describe("offlineQueue", () => {
  it("queues a response that can't be sent and sends it once when the connection returns", async () => {
    const { state, inner } = flaky();
    const q = offlineQueue(inner, { indexedDB: fakeIndexedDB() });
    const saved = await q.saveResponse("s", response);
    expect(saved.meta?.queued).toBe(true);
    expect(await q.pending()).toBe(1);
    expect(state.stored.size).toBe(0);

    state.online = true;
    expect(await q.flush()).toBe(1);
    expect(await q.pending()).toBe(0);
    expect([...state.stored.keys()]).toEqual([saved.id]);
    expect(await q.flush()).toBe(0);
    expect(state.stored.size).toBe(1);
    q.dispose();
  });

  it("keeps the queue across page loads", async () => {
    const { state, inner } = flaky();
    const idb = fakeIndexedDB();
    await offlineQueue(inner, { indexedDB: idb }).saveResponse("s", response);
    state.online = true;
    const after = offlineQueue(inner, { indexedDB: idb });
    expect(await after.flush()).toBe(1);
    expect(state.stored.size).toBe(1);
    after.dispose();
  });

  it("does not queue a response the server refuses, and drops one it refuses later", async () => {
    const { state, inner } = flaky();
    const failed = vi.fn();
    const q = offlineQueue(inner, { indexedDB: fakeIndexedDB(), onFailed: failed });
    state.online = true;
    state.failWith = new HttpStorageError(400, { error: "bad" });
    await expect(q.saveResponse("s", response)).rejects.toBeInstanceOf(HttpStorageError);
    expect(await q.pending()).toBe(0);

    state.failWith = new HttpStorageError(503, undefined);
    await q.saveResponse("s", response);
    expect(await q.pending()).toBe(1);
    state.failWith = new HttpStorageError(400, { error: "bad" });
    await q.flush();
    expect(failed).toHaveBeenCalledOnce();
    expect(await q.pending()).toBe(0);
    q.dispose();
  });

  it("sends a response once when two flushes run at the same time", async () => {
    const { state, inner } = flaky();
    const q = offlineQueue(inner, { indexedDB: fakeIndexedDB() });
    await q.saveResponse("s", response);
    const calls = state.calls;
    state.online = true;
    await Promise.all([q.flush(), q.flush()]);
    expect(state.calls - calls).toBe(1);
    q.dispose();
  });

  it.each([408, 425, 429])("stops the flush and keeps every response on a %i", async (status) => {
    const { state, inner } = flaky();
    const failed = vi.fn();
    const q = offlineQueue(inner, { indexedDB: fakeIndexedDB(), onFailed: failed });
    await q.saveResponse("s", response);
    await q.saveResponse("s", response);
    state.online = true;
    state.failWith = new HttpStorageError(status, undefined);
    const calls = state.calls;
    expect(await q.flush()).toBe(0);
    expect(state.calls - calls).toBe(1);
    expect(await q.pending()).toBe(2);
    expect(failed).not.toHaveBeenCalled();
    // A first send that gets the same answer is queued too, not refused.
    expect((await q.saveResponse("s", response)).meta?.queued).toBe(true);
    expect(await q.pending()).toBe(3);
    state.failWith = null;
    expect(await q.flush()).toBe(3);
    q.dispose();
  });

  it.each([401, 403])("keeps a response the server refuses with a %i and reports it", async (status) => {
    const { state, inner } = flaky();
    const failed = vi.fn();
    const q = offlineQueue(inner, { indexedDB: fakeIndexedDB(), onFailed: failed });
    await q.saveResponse("s", response);
    await q.saveResponse("s", response);
    state.online = true;
    state.failWith = new HttpStorageError(status, { error: "no" });
    expect(await q.flush()).toBe(0);
    expect(await q.pending()).toBe(2);
    expect(failed).toHaveBeenCalledTimes(2);
    expect(failed.mock.calls[0]![1]).toBeInstanceOf(HttpStorageError);
    state.failWith = null;
    expect(await q.flush()).toBe(2);
    q.dispose();
  });

  it("drops a response on a 409 and reports it only when the survey is closed to it", async () => {
    const { state, inner } = flaky();
    const failed = vi.fn();
    const q = offlineQueue(inner, { indexedDB: fakeIndexedDB(), onFailed: failed });
    await q.saveResponse("s", response);
    state.online = true;
    state.failWith = new HttpStorageError(409, { error: "This survey has all the responses it takes", reason: "full" });
    await q.flush();
    expect(await q.pending()).toBe(0);
    expect(failed).toHaveBeenCalledOnce();

    state.online = false;
    state.failWith = null;
    await q.saveResponse("s", response);
    state.online = true;
    // Sent before, by a resume: the server has it, so nothing is lost.
    state.failWith = new HttpStorageError(409, { error: "The response is already complete" });
    await q.flush();
    expect(await q.pending()).toBe(0);
    expect(failed).toHaveBeenCalledOnce();
    q.dispose();
  });

  it("opens the database again after a failed open, a bounded number of times", async () => {
    const { inner } = flaky();
    const idb = fakeIndexedDB();
    let failures = 1;
    let opens = 0;
    const flakyOpen = {
      open(name: string, version?: number) {
        opens++;
        if (failures-- > 0) {
          const req = {} as IDBOpenDBRequest;
          queueMicrotask(() => {
            (req as { error: unknown }).error = new DOMException("no", "UnknownError");
            req.onerror?.({} as Event);
          });
          return req;
        }
        return idb.open(name, version);
      },
    } as IDBFactory;
    const q = offlineQueue(inner, { indexedDB: flakyOpen });
    // The first open (the flush on start) fails; the response is still kept.
    await expect(q.flush()).rejects.toThrow("no");
    expect((await q.saveResponse("s", response)).meta?.queued).toBe(true);
    expect(await q.pending()).toBe(1);
    q.dispose();

    failures = Infinity;
    opens = 0;
    const failed = vi.fn();
    const broken = offlineQueue(inner, { indexedDB: flakyOpen, onFailed: failed });
    for (let i = 0; i < 5; i++) await expect(broken.saveResponse("s", response)).rejects.toThrow("Failed to fetch");
    expect(opens).toBeLessThanOrEqual(3);
    expect(failed).toHaveBeenCalledTimes(5);
    broken.dispose();
  });

  it("closes the database and stops listening on dispose", async () => {
    const target = new EventTarget();
    vi.stubGlobal("window", target);
    try {
      const { state, inner } = flaky();
      const idb = fakeIndexedDB();
      const close = vi.fn();
      const watched = {
        open(name: string, version?: number) {
          const req = idb.open(name, version);
          const done = () => {
            const db = req.result as IDBDatabase & { close(): void };
            const real = db.close.bind(db);
            db.close = () => (close(), real());
          };
          let success: IDBOpenDBRequest["onsuccess"] = null;
          Object.defineProperty(req, "onsuccess", { get: () => success, set: (f) => {
              success = (e: Event) => (done(), f?.call(req, e));
            },
          });
          return req;
        },
      } as IDBFactory;
      const q = offlineQueue(inner, { indexedDB: watched });
      await q.saveResponse("s", response);
      q.dispose();
      state.online = true;
      const calls = state.calls;
      target.dispatchEvent(new Event("online"));
      await new Promise((r) => setTimeout(r, 10));
      expect(close).toHaveBeenCalledOnce();
      expect(state.calls).toBe(calls);
      expect(await q.flush()).toBe(0);
      expect(state.calls).toBe(calls);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("opens a survey that was loaded before from its copy on the device", async () => {
    const { state, inner } = flaky();
    const idb = fakeIndexedDB();
    const q = offlineQueue(inner, { indexedDB: idb });
    state.online = true;
    expect(await q.loadSurvey("s")).toEqual(survey);
    await new Promise((r) => setTimeout(r, 10));
    state.online = false;
    expect(await offlineQueue(inner, { indexedDB: idb }).loadSurvey("s")).toEqual(survey);
    await expect(offlineQueue(inner, { indexedDB: fakeIndexedDB() }).loadSurvey("s")).rejects.toThrow("Failed to fetch");
    q.dispose();
  });
});

describe("offlineQueue clear and maxAgeMs (M93)", () => {
  it("clear() removes every queued response", async () => {
    const { state, inner } = flaky();
    const q = offlineQueue(inner, { indexedDB: fakeIndexedDB() });
    await q.saveResponse("s", response);
    await q.saveResponse("s", response);
    expect(await q.pending()).toBe(2);
    await q.clear();
    expect(await q.pending()).toBe(0);
    state.online = true;
    expect(await q.flush()).toBe(0);
    expect(state.stored.size).toBe(0);
    q.dispose();
  });

  it("drops queued responses older than maxAgeMs, and reports them", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000_000);
    const { state, inner } = flaky();
    const failed = vi.fn();
    const q = offlineQueue(inner, { indexedDB: fakeIndexedDB(), maxAgeMs: 1000, onFailed: failed });
    await q.saveResponse("s", response);
    vi.setSystemTime(1_000_500);
    await q.saveResponse("s", response);
    vi.setSystemTime(1_001_200);
    state.online = true;
    expect(await q.pending()).toBe(1);
    expect(await q.flush()).toBe(1);
    expect(failed).toHaveBeenCalledTimes(1);
    q.dispose();
  });

  it("keeps everything without maxAgeMs", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000_000);
    const { state, inner } = flaky();
    const q = offlineQueue(inner, { indexedDB: fakeIndexedDB() });
    await q.saveResponse("s", response);
    vi.setSystemTime(1_000_000 + 365 * 86_400_000);
    state.online = true;
    expect(await q.flush()).toBe(1);
    q.dispose();
  });

  it("does not serve a cached survey older than maxAgeMs", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000_000);
    const { state, inner } = flaky();
    const idb = fakeIndexedDB();
    state.online = true;
    const q = offlineQueue(inner, { indexedDB: idb, maxAgeMs: 1000 });
    await q.loadSurvey("s");
    await new Promise((r) => setTimeout(r, 20));
    state.online = false;
    expect((await q.loadSurvey("s"))?.id).toBe("s");
    expect((await q.loadSurvey("s")) as unknown as Record<string, unknown>).not.toHaveProperty("cachedAt");
    vi.setSystemTime(1_005_000);
    await expect(q.loadSurvey("s")).rejects.toBeInstanceOf(TypeError);
    q.dispose();
  });
});
