import type { ResponseInput, Survey, SurveyResponse } from "@kvesto/schema";
import { newId, type SurveyStorage } from "../storage.js";
import { HttpStorageError } from "./http.js";

export interface OfflineQueueOptions {
  /** The IndexedDB to keep the queue in. Default `globalThis.indexedDB`. */
  indexedDB?: IDBFactory;
  /** Database name. Default "kvesto-offline". */
  name?: string;
  /** Called with a queued response the server refused for good (a 4xx), which is dropped from the queue. */
  onFailed?(entry: QueuedResponse, error: unknown): void;
}

export interface QueuedResponse {
  key: string;
  surveyId: string;
  response: ResponseInput;
  options?: { resumeToken?: string };
  queuedAt: number;
}

export interface OfflineQueue extends SurveyStorage {
  /** Send the queued responses, oldest first. Stops at the first one that still can't be sent. Returns how many were sent. */
  flush(): Promise<number>;
  /** How many responses are waiting. */
  pending(): Promise<number>;
  /** Stop listening for the browser coming back online. */
  dispose(): void;
}

const done = <T>(req: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

/** A failed request that is worth retrying later: no connection, or a server error. A 4xx is the server's answer. */
const retryable = (e: unknown) => !(e instanceof HttpStorageError) || e.status >= 500;

/**
 * Wraps a storage so responses that can't be sent (no connection, a server error) wait in IndexedDB and are sent
 * when the browser is back online, or on the next `flush()`. Each response carries an idempotency key
 * (`meta.idempotencyKey`), so the server stores a response once even when a send is repeated. Loaded surveys are
 * copied to IndexedDB too, so a survey that was opened once can be answered with no connection.
 */
export function offlineQueue(inner: SurveyStorage, options: OfflineQueueOptions = {}): OfflineQueue {
  const factory = options.indexedDB ?? globalThis.indexedDB;
  let dbPromise: Promise<IDBDatabase> | null = null;
  const db = () =>
    (dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = factory.open(options.name ?? "kvesto-offline", 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore("outbox", { keyPath: "key" });
        req.result.createObjectStore("surveys", { keyPath: "id" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }));
  const store = async (name: "outbox" | "surveys", mode: IDBTransactionMode = "readonly") => (await db()).transaction(name, mode).objectStore(name);

  const queue = async (entry: QueuedResponse) => void (await done((await store("outbox", "readwrite")).put(entry)));
  const all = async () => ((await done((await store("outbox")).getAll())) as QueuedResponse[]).sort((a, b) => a.queuedAt - b.queuedAt);

  let flushing: Promise<number> | null = null;
  const run = async () => {
    let sent = 0;
    for (const entry of await all()) {
      try {
        await inner.saveResponse(entry.surveyId, entry.response, entry.options);
        sent++;
      } catch (e) {
        if (retryable(e)) break;
        // A completed response that was already stored (409 after a resume) counts as sent; anything else is refused.
        if (!(e instanceof HttpStorageError && e.status === 409)) options.onFailed?.(entry, e);
      }
      await done((await store("outbox", "readwrite")).delete(entry.key));
    }
    return sent;
  };
  // One flush at a time, so two triggers (online event, a manual call) never send an entry twice.
  const flush = () => (flushing ??= run().finally(() => (flushing = null)));

  const onOnline = () => void flush().catch(() => undefined);
  const target = typeof window !== "undefined" ? window : undefined;
  target?.addEventListener("online", onOnline);
  void flush().catch(() => undefined);

  return {
    ...inner,
    async loadSurvey(id) {
      try {
        const survey = await inner.loadSurvey(id);
        if (survey) void store("surveys", "readwrite").then((s) => done(s.put(survey))).catch(() => undefined);
        return survey;
      } catch (e) {
        if (!retryable(e)) throw e;
        const cached = (await done((await store("surveys")).get(id)).catch(() => undefined)) as Survey | undefined;
        if (cached) return cached;
        throw e;
      }
    },
    async saveResponse(surveyId, response, opts) {
      const key = typeof response.meta?.idempotencyKey === "string" ? response.meta.idempotencyKey : newId();
      const keyed: ResponseInput = { ...response, meta: { ...response.meta, idempotencyKey: key } };
      try {
        return await inner.saveResponse(surveyId, keyed, opts);
      } catch (e) {
        if (!retryable(e)) throw e;
        await queue({ key, surveyId, response: keyed, ...(opts ? { options: opts } : {}), queuedAt: Date.now() });
        // The respondent is done; the answers are on this device until they are sent.
        return { id: key, surveyId, answers: response.answers, meta: { ...keyed.meta, queued: true }, createdAt: new Date().toISOString() } as SurveyResponse;
      }
    },
    flush,
    pending: async () => (await all()).length,
    dispose: () => target?.removeEventListener("online", onOnline),
  };
}
