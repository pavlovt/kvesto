import { httpStorage, liveSync, localStorageStorage, type SyncAdapter } from "@kvesto/core";

/**
 * Storage is configuration. Set VITE_KVESTO_API (e.g. http://localhost:3000)
 * to use the Kvesto server; leave it unset to keep everything in this browser.
 */
const api = import.meta.env.VITE_KVESTO_API as string | undefined;
/**
 * Admin key for a server started with KVESTO_API_KEYS, for `vite dev` only: a build would put the key in the
 * JavaScript that every visitor downloads.
 */
const apiKey = import.meta.env.DEV ? (import.meta.env.VITE_KVESTO_API_KEY as string | undefined) : undefined;

const http = api ? httpStorage({ baseUrl: api, ...(apiKey ? { headers: { authorization: `Bearer ${apiKey}` } } : {}) }) : undefined;
export const storage = http ?? localStorageStorage();
/**
 * The server, only with an API: survey drafts, versions (the editor's Versions tab) and comments (the Comments tab)
 * live there.
 */
export const server = http;
export const storageLabel = api ? `API at ${api}` : "this browser (localStorage)";

/**
 * Live co-editing of one survey through the server (M67), only with an API and without an API key: the event stream
 * is an `EventSource`, which can't send the key.
 */
export const liveFor =
  api && !apiKey
    ? (surveyId: string): SyncAdapter =>
        liveSync({
          baseUrl: api,
          surveyId,
          // A server on another origin allows this one by CORS but not with credentials (no cookie to send here anyway).
          EventSource: new URL(api, location.href).origin === location.origin ? undefined : AnonymousEventSource,
        })
    : undefined;

/** An `EventSource` opened without credentials, whatever it is asked. */
class AnonymousEventSource extends EventSource {
  constructor(url: string | URL) {
    super(url);
  }
}
