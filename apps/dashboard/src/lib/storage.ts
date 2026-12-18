import { httpStorage, localStorageStorage } from "@kvesto/core";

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

/** The options of the Kvesto server, when there is one: `SurveyResults` needs them for test responses. */
export const apiOptions = api
  ? { baseUrl: api, ...(apiKey ? { headers: { authorization: `Bearer ${apiKey}` } } : {}) }
  : undefined;
export const storage = apiOptions ? httpStorage(apiOptions) : localStorageStorage();
export const storageLabel = api ? `API at ${api}` : "this browser (localStorage)";
