import type { ResponseInput, Survey, SurveyResponse } from "@kvesto/schema";
import { newId, type SurveyStorage } from "../storage.js";
import { HttpStorageError } from "./http.js";

export interface OfflineQueueOptions {
  /** The IndexedDB to keep the queue in. Default `globalThis.indexedDB`. */
  indexedDB?: IDBFactory;
  /** Database name. Default "kvesto-offline". */
  name?: string;
  /**
   * Called with a response that could not be sent and is not simply waiting for a connection: one the server refused
   * for good (a 4xx, or a 409 because the survey is full or already answered), which is dropped from the queue; one
   * refused with a 401 or 403 (a sign-in, an invitation, a survey not open yet), which stays in the queue and is
   * reported on every flush that tries it; and one that could not be kept because the device's database could not
   * be opened.
   */
  onFailed?(entry: QueuedResponse, error: unknown): void;
  /**
   * The longest a queued response, or a cached survey, is kept, in milliseconds. Older ones are dropped (a dropped
   * response is reported to `onFailed`). Default: no maximum.
   */
  maxAgeMs?: number;
}

export interface QueuedResponse {
  key: string;
  surveyId: string;
  response: ResponseInput;
  options?: { resumeToken?: string };
  queuedAt: number;
}

export interface OfflineQueue extends SurveyStorage {
  /**
   * Send the queued responses, oldest first. Stops at the first one that still can't be sent (no connection, a server
   * error, a 408, 425 or 429), and keeps it and the rest for later. Returns how many were sent.
   */
  flush(): Promise<number>;
  /** How many responses are waiting. */
  pending(): Promise<number>;
  /** Remove every queued response without sending it. */
  clear(): Promise<void>;
  /** Stop listening for the browser coming back online, stop flushing and close the database. */
  dispose(): void;
}

/** Statuses that mean "not now": the queue stops and tries again later. */
const LATER = [408, 425, 429];
/** Statuses that may change once the respondent signs in or the survey opens: the response is kept and reported. */
const KEPT = [401, 403];
/** How many times a failed `indexedDB.open()` is tried again before the queue gives up on the database. */
const OPEN_ATTEMPTS = 3;

const done = <T>(req: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

/**
 * A failed request that is worth retrying later: no connection, a server error, a timeout or too many requests.
 * Any other 4xx is the server's answer.
 */
const retryable = (e: unknown) => !(e instanceof HttpStorageError) || e.status >= 500 || LATER.includes(e.status);

/**
 * A 409 that means the response is stored already (a resume sent twice, the same answers just submitted), so
 * nothing is lost. A 409 with another reason (the survey is full, or takes one response per person) is a refusal.
 */
const alreadyStored = (e: HttpStorageError) => {
  if (e.status !== 409) return false;
  const reason = e.body && typeof e.body === "object" ? (e.body as { reason?: unknown }).reason : undefined;
  return reason === undefined || reason === "duplicate";
};

/**
 * Wraps a storage so responses that can't be sent (no connection, a server error) wait in IndexedDB and are sent
 * when the browser is back online, or on the next `flush()`. Each response carries an idempotency key
 * (`meta.idempotencyKey`), so the server stores a response once even when a send is repeated. Loaded surveys are
 * copied to IndexedDB too, so a survey that was opened once can be answered with no connection.
 */
export function offlineQueue(inner: SurveyStorage, options: OfflineQueueOptions = {}): OfflineQueue {
  const factory = options.indexedDB ?? globalThis.indexedDB;
  let dbPromise: Promise<IDBDatabase> | null = null;
  let failedOpens = 0;
  let disposed = false;
  const db = () => {
    if (disposed) return Promise.reject(new Error("The offline queue is disposed"));
    return (dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = factory.open(options.name ?? "kvesto-offline", 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore("outbox", { keyPath: "key" });
        req.result.createObjectStore("surveys", { keyPath: "id" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }).catch((e: unknown) => {
      // A failed open is tried again on the next use, a few times, then the failure is kept.
      if (++failedOpens < OPEN_ATTEMPTS) dbPromise = null;
      throw e;
    }));
  };
  const store = async (name: "outbox" | "surveys", mode: IDBTransactionMode = "readonly") => (await db()).transaction(name, mode).objectStore(name);

  const queue = async (entry: QueuedResponse) => void (await done((await store("outbox", "readwrite")).put(entry)));
  const maxAge = options.maxAgeMs;
  const expired = (at: number | undefined) => maxAge !== undefined && (at === undefined || Date.now() - at > maxAge);
  /** The queued responses, oldest first; those past `maxAgeMs` are removed and reported. */
  const all = async () => {
    const entries = ((await done((await store("outbox")).getAll())) as QueuedResponse[]).sort((a, b) => a.queuedAt - b.queuedAt);
    if (maxAge === undefined) return entries;
    const kept: QueuedResponse[] = [];
    for (const entry of entries) {
      if (!expired(entry.queuedAt)) {
        kept.push(entry);
        continue;
      }
      await done((await store("outbox", "readwrite")).delete(entry.key));
      options.onFailed?.(entry, new Error("The queued response is older than maxAgeMs and was dropped"));
    }
    return kept;
  };

  let flushing: Promise<number> | null = null;
  const run = async () => {
    let sent = 0;
    if (disposed) return sent;
    for (const entry of await all()) {
      if (disposed) break;
      try {
        await inner.saveResponse(entry.surveyId, entry.response, entry.options);
        sent++;
      } catch (e) {
        // No connection, a server error, a timeout or too many requests: keep this one and the rest for later.
        if (retryable(e)) break;
        if (e instanceof HttpStorageError && KEPT.includes(e.status)) {
          options.onFailed?.(entry, e);
          continue;
        }
        // A response the server has already is dropped quietly; anything else is refused for good.
        if (!(e instanceof HttpStorageError && alreadyStored(e))) options.onFailed?.(entry, e);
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
        if (survey) void store("surveys", "readwrite").then((s) => done(s.put({ ...survey, cachedAt: Date.now() }))).catch(() => undefined);
        return survey;
      } catch (e) {
        if (!retryable(e)) throw e;
        const { cachedAt, ...cached } = ((await done((await store("surveys")).get(id)).catch(() => undefined)) ?? {}) as Survey & { cachedAt?: number };
        if (cached.id && !expired(cachedAt)) return cached as Survey;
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
        const entry: QueuedResponse = { key, surveyId, response: keyed, ...(opts ? { options: opts } : {}), queuedAt: Date.now() };
        try {
          await queue(entry);
        } catch (stored) {
          // The device can't keep it either: report it, and fail with the send's own error.
          options.onFailed?.(entry, stored);
          throw e;
        }
        // The respondent is done; the answers are on this device until they are sent.
        return { id: key, surveyId, answers: response.answers, meta: { ...keyed.meta, queued: true }, createdAt: new Date().toISOString() } as SurveyResponse;
      }
    },
    flush,
    async clear() {
      await done((await store("outbox", "readwrite")).clear());
    },
    pending: async () => (await all()).length,
    dispose() {
      if (disposed) return;
      disposed = true;
      target?.removeEventListener("online", onOnline);
      // IndexedDB closes the connection once the transactions under way are done.
      void dbPromise?.then((opened) => opened.close()).catch(() => undefined);
      dbPromise = null;
    },
  };
}
