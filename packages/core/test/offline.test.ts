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
