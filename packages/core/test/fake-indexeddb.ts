/**
 * The few parts of IndexedDB that `offlineQueue` uses (open, object stores with a key path, get, getAll, put, clear,
 * delete, close), kept in memory. Requests complete in a microtask, like the real thing completes after the call returns.
 * Passing the same factory to two queues makes them share data, as two page loads do.
 */
export function fakeIndexedDB(): IDBFactory {
  const databases = new Map<string, Map<string, { keyPath: string; rows: Map<unknown, unknown> }>>();
  const request = <T>(run: () => T) => {
    const req = {} as IDBRequest<T>;
    queueMicrotask(() => {
      try {
        (req as { result: T }).result = run();
        req.onsuccess?.({} as Event);
      } catch (e) {
        (req as { error: unknown }).error = e;
        req.onerror?.({} as Event);
      }
    });
    return req;
  };
  const objectStore = (stores: Map<string, { keyPath: string; rows: Map<unknown, unknown> }>, name: string) => {
    const s = stores.get(name)!;
    return {
      put: (value: Record<string, unknown>) => request(() => (s.rows.set(value[s.keyPath], structuredClone(value)), value[s.keyPath])),
      get: (key: unknown) => request(() => structuredClone(s.rows.get(key))),
      getAll: () => request(() => [...s.rows.values()].map((v) => structuredClone(v))),
      delete: (key: unknown) => request(() => void s.rows.delete(key)),
      clear: () => request(() => void s.rows.clear()),
    };
  };
  return {
    open(name: string) {
      const req = {} as IDBOpenDBRequest;
      queueMicrotask(() => {
        const fresh = !databases.has(name);
        const stores = databases.get(name) ?? new Map();
        databases.set(name, stores);
        const db = {
          createObjectStore: (n: string, o: { keyPath: string }) => void stores.set(n, { keyPath: o.keyPath, rows: new Map() }),
          transaction: (n: string) => {
            if (closed) throw new DOMException("The database connection is closing.", "InvalidStateError");
            return { objectStore: () => objectStore(stores, n) };
          },
          close: () => void (closed = true),
        };
        let closed = false;
        (req as { result: unknown }).result = db;
        if (fresh) req.onupgradeneeded?.({} as IDBVersionChangeEvent);
        req.onsuccess?.({} as Event);
      });
      return req;
    },
  } as unknown as IDBFactory;
}
