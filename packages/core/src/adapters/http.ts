import type { Choice, FileAnswer, Survey, SurveyResponse } from "@kvesto/schema";
import type { ChoiceSource } from "../model.js";
import type { LibraryItem } from "../library.js";
import type { QuotaRefusal } from "../quotas.js";
import type { SurveyStorage, SurveySummary } from "../storage.js";
import type { ResultsSummary } from "../summary.js";
import type { SurveyVersionInfo } from "../versions.js";
import type { LiveChange, SequencedChange, SurveyComment, SyncAdapter } from "../collab.js";

export interface HttpStorageOptions {
  /** Base URL of a Kvesto-compatible REST API, e.g. "https://example.com/api". */
  baseUrl: string;
  /** Custom fetch (for SSR, auth wrappers or tests). Default `globalThis.fetch`. */
  fetch?: typeof fetch;
  /** Extra headers on every request, e.g. an Authorization header. */
  headers?: Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>);
}

export class HttpStorageError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    super(`Kvesto API request failed with status ${status}`);
    this.name = "HttpStorageError";
  }
}

/**
 * The live change each draft loaded with `loadDraft` holds (its `X-Kvesto-Live-Seq`, `<epoch>:<seq>`), by API and
 * survey: `liveSync` starts after it when it is given no `since`.
 */
const draftSeqs = new Map<string, string>();
/** A live channel position: `<epoch>:<seq>` (as the server names them) or a bare seq. */
const LIVE_POSITION = /^(?:[A-Za-z0-9_-]{1,64}:)?\d{1,15}$/;
const seqKey = (baseUrl: string, surveyId: string) => `${baseUrl.replace(/\/+$/, "")}\n${surveyId}`;

/** The filters of the list, summary and export routes (`GET /surveys/{id}/responses`, `/summary`). */
export interface ResponseQuery {
  /** Default `complete`. */
  status?: "complete" | "partial" | "all";
  /** An ISO date or date-time: created on or after it. */
  from?: string;
  /** Created on or before it (a bare date means the whole day). */
  to?: string;
  /** Hidden field values (`name: value`); empty values are left out. */
  hidden?: Record<string, string>;
  /** Answers (`questionId: value`): equal to the value, or a list answer containing it. */
  answer?: Record<string, string>;
  test?: "exclude" | "include" | "only";
  review?: string;
  assignee?: string;
  tag?: string;
  flag?: string;
  /** Leave out every response with a quality flag. */
  unflagged?: boolean;
  version?: number;
}

/** What the dashboard asks the server for when it can: the summary worked out there, and the table a page at a time (M90). */
export interface ResultsStorage {
  loadSummary(surveyId: string, query?: ResponseQuery & { locale?: string }): Promise<ResultsSummary>;
  listResponsesPage(
    surveyId: string,
    query?: ResponseQuery & { limit?: number; offset?: number; cursor?: string },
  ): Promise<{ items: SurveyResponse[]; total: number; nextCursor?: string }>;
}

/** The query string of the filters: unset, empty and false values are left out; `hidden` and `answer` repeat as `name:value`. */
function queryOf(query: object): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === "" || value === false) continue;
    if (key === "hidden" || key === "answer") {
      for (const [name, v] of Object.entries(value as Record<string, string>)) if (v) params.append(key, `${name}:${v}`);
    } else {
      params.set(key, String(value));
    }
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

/** Talks to the Kvesto REST API (see packages/server and its OpenAPI spec). */
export function httpStorage(options: HttpStorageOptions): Required<SurveyStorage> & ResultsStorage & {
  /**
   * The survey as it is being edited (`GET /surveys/{id}?draft=true`, for editors), where `loadSurvey` gives what
   * respondents see. A `liveSync` for the same API and survey then starts right after the changes it holds.
   */
  loadDraft(id: string): Promise<Survey | null>;
} {
  const base = options.baseUrl.replace(/\/+$/, "");
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);

  async function request<T>(method: string, path: string, body?: unknown, allow404 = false): Promise<T | null> {
    const extra = typeof options.headers === "function" ? await options.headers() : (options.headers ?? {});
    // FormData sets its own multipart content type (with the boundary).
    const isForm = typeof FormData !== "undefined" && body instanceof FormData;
    const res = await doFetch(`${base}${path}`, {
      method,
      headers: {
        accept: "application/json",
        ...(body !== undefined && !isForm ? { "content-type": "application/json" } : {}),
        ...extra,
      },
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
    });
    if (allow404 && res.status === 404) return null;
    if (!res.ok) {
      let detail: unknown;
      try {
        detail = await res.json();
      } catch {
        detail = undefined;
      }
      throw new HttpStorageError(res.status, detail);
    }
    if (res.status === 204) return null;
    return (await res.json()) as T;
  }

  const enc = encodeURIComponent;
  // The server's signed "loaded at" token for each survey (for `antiSpam.minSeconds`), sent back with the response.
  const started = new Map<string, string>();
  const withStart = <T extends { meta?: Record<string, unknown> }>(surveyId: string, body: T): T => {
    const start = started.get(surveyId);
    return start ? { ...body, meta: { ...body.meta, start } } : body;
  };
  /** The response a resume token belongs to: the token is `responseId.secret`. */
  const progressPath = (surveyId: string, token: string) => `/surveys/${enc(surveyId)}/responses/${enc(token.split(".")[0]!)}`;

  return {
    loadSurvey: async (id) => {
      const extra = typeof options.headers === "function" ? await options.headers() : (options.headers ?? {});
      const res = await doFetch(`${base}/surveys/${enc(id)}`, { method: "GET", headers: { accept: "application/json", ...extra } });
      if (res.status === 404) return null;
      if (!res.ok) throw new HttpStorageError(res.status, await res.json().catch(() => undefined));
      const start = res.headers.get("x-kvesto-start");
      if (start) started.set(id, start);
      return (await res.json()) as Survey;
    },
    loadDraft: async (id) => {
      const extra = typeof options.headers === "function" ? await options.headers() : (options.headers ?? {});
      const res = await doFetch(`${base}/surveys/${enc(id)}?draft=true`, { method: "GET", headers: { accept: "application/json", ...extra } });
      if (res.status === 404) return null;
      if (!res.ok) throw new HttpStorageError(res.status, await res.json().catch(() => undefined));
      const at = res.headers.get("x-kvesto-live-seq");
      if (at && LIVE_POSITION.test(at)) draftSeqs.set(seqKey(base, id), at);
      return (await res.json()) as Survey;
    },
    saveSurvey: async (survey) => (await request<Survey>("PUT", `/surveys/${enc(survey.id)}`, survey))!,
    deleteSurvey: async (id) => {
      await request("DELETE", `/surveys/${enc(id)}`);
    },
    listSurveys: async () => (await request<{ items: SurveySummary[] }>("GET", "/surveys"))!.items,
    saveResponse: async (surveyId, response, opts) =>
      opts?.resumeToken
        ? (await request<SurveyResponse>("PATCH", progressPath(surveyId, opts.resumeToken), {
            ...response,
            status: "complete",
            token: opts.resumeToken,
          }))!
        : (await request<SurveyResponse>("POST", `/surveys/${enc(surveyId)}/responses`, withStart(surveyId, response)))!,
    checkQuotas: async (surveyId, answers, hidden) =>
      (await request<{ full: QuotaRefusal[] }>("POST", `/surveys/${enc(surveyId)}/quota-check`, { answers, ...(hidden && Object.keys(hidden).length ? { hidden } : {}) }))!.full,
    // A partial response on the server; the token is `responseId.secret`, and the secret never goes in a URL.
    saveProgress: async (surveyId, draft) => {
      const body = { answers: draft.answers, status: "partial", meta: { ...draft.meta, progress: { pageIndex: draft.pageIndex, stepId: draft.stepId ?? null } } };
      if (draft.token) {
        await request<SurveyResponse>("PATCH", progressPath(surveyId, draft.token), { ...body, token: draft.token });
        return { token: draft.token };
      }
      const created = (await request<SurveyResponse>("POST", `/surveys/${enc(surveyId)}/responses`, withStart(surveyId, body)))!;
      return { token: created.resumeToken! };
    },
    loadProgress: async (surveyId, token) => {
      try {
        const r = (await request<SurveyResponse>("POST", `${progressPath(surveyId, token)}/resume`, { token }))!;
        const p = (r.meta?.progress ?? {}) as { pageIndex?: number; stepId?: string | null };
        // The meta comes back too (without `progress`, which saveProgress rebuilds): it holds the seed of the random orders.
        const { progress: _progress, ...meta } = (r.meta ?? {}) as Record<string, unknown>;
        return { answers: r.answers, pageIndex: p.pageIndex ?? 0, stepId: p.stepId ?? null, token, meta };
      } catch (e) {
        if (e instanceof HttpStorageError && (e.status === 403 || e.status === 404 || e.status === 409)) return null;
        throw e;
      }
    },
    // Every response, partial ones included, a page at a time. Each page continues after the server's cursor, so a
    // response that arrives meanwhile moves nothing; a server that sends no cursor is paged by offset.
    listResponses: async (surveyId) => {
      const all: SurveyResponse[] = [];
      let cursor: string | undefined;
      for (;;) {
        const page = (await request<{ items: SurveyResponse[]; total: number; nextCursor?: string }>(
          "GET",
          `/surveys/${enc(surveyId)}/responses?status=all&limit=500&${cursor ? `cursor=${enc(cursor)}` : `offset=${all.length}`}`,
        ))!;
        all.push(...page.items);
        if (page.items.length < 500 || all.length >= page.total) return all;
        cursor = page.nextCursor;
      }
    },
    loadSummary: async (surveyId, query = {}) => (await request<ResultsSummary>("GET", `/surveys/${enc(surveyId)}/summary${queryOf(query)}`))!,
    listResponsesPage: async (surveyId, query = {}) =>
      (await request<{ items: SurveyResponse[]; total: number; nextCursor?: string }>("GET", `/surveys/${enc(surveyId)}/responses${queryOf(query)}`))!,
    listLibrary: async () => (await request<{ items: LibraryItem[] }>("GET", "/library"))!.items,
    saveLibraryItem: async (input) => (await request<LibraryItem>("POST", "/library", input))!,
    deleteLibraryItem: async (id) => {
      await request<void>("DELETE", `/library/${enc(id)}`);
    },
    publishSurvey: async (surveyId, note) => (await request<SurveyVersionInfo>("POST", `/surveys/${enc(surveyId)}/publish`, note ? { note } : {}))!,
    listVersions: async (surveyId) => (await request<SurveyVersionInfo[]>("GET", `/surveys/${enc(surveyId)}/versions`))!,
    loadVersion: async (surveyId, version) => (await request<Survey>("GET", `/surveys/${enc(surveyId)}/versions/${version}`))!,
    rollbackVersion: async (surveyId, version) => (await request<SurveyVersionInfo>("POST", `/surveys/${enc(surveyId)}/versions/${version}/rollback`))!,
    listComments: async (surveyId) => (await request<{ comments: SurveyComment[] }>("GET", `/surveys/${enc(surveyId)}/comments`))!.comments,
    addComment: async (surveyId, input) => (await request<SurveyComment>("POST", `/surveys/${enc(surveyId)}/comments`, input))!,
    updateComment: async (surveyId, commentId, patch) =>
      (await request<SurveyComment>("PATCH", `/surveys/${enc(surveyId)}/comments/${enc(commentId)}`, patch))!,
    removeComment: async (surveyId, commentId) => {
      await request<void>("DELETE", `/surveys/${enc(surveyId)}/comments/${enc(commentId)}`);
    },
    uploadFile: async (surveyId, questionId, file) => {
      const form = new FormData();
      form.set("questionId", questionId);
      form.set("file", file, file.name);
      return (await request<FileAnswer>("POST", `/surveys/${enc(surveyId)}/files`, form))!;
    },
  };
}

/**
 * A choice source (see `createSurvey({ choiceSources })`) that asks the server's `/choice-sources` route, which
 * fetches the host's configured URL for it: `choiceSources: { cities: httpChoiceSource({ baseUrl, surveyId, name: "cities" }) }`.
 */
export function httpChoiceSource(options: HttpStorageOptions & { surveyId: string; name: string }): ChoiceSource {
  const base = options.baseUrl.replace(/\/+$/, "");
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  return async (params) => {
    const extra = typeof options.headers === "function" ? await options.headers() : (options.headers ?? {});
    const res = await doFetch(`${base}/surveys/${encodeURIComponent(options.surveyId)}/choice-sources/${encodeURIComponent(options.name)}`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json", ...extra },
      body: JSON.stringify({ params }),
    });
    if (!res.ok) throw new HttpStorageError(res.status, await res.json().catch(() => undefined));
    return (await res.json()) as Choice[];
  };
}

export interface LiveSyncOptions extends HttpStorageOptions {
  surveyId: string;
  /**
   * Where the loaded survey is in the live channel, `<epoch>:<seq>` as the server's `X-Kvesto-Live-Seq` gives it: the
   * stream starts after it. Default: the one of the draft last loaded with `httpStorage({ baseUrl }).loadDraft(surveyId)`,
   * or from now on when none was. A bare number has no epoch: the server only accepts 0 that way (anything else gets a
   * reset).
   */
  since?: string | number;
  /** `EventSource` to listen with (for tests or a polyfill that sends headers). Default `globalThis.EventSource`. */
  EventSource?: typeof EventSource;
}

/**
 * The live sync channel of one survey (M67), for `collaborate` in `@kvesto/editor`: changes are POSTed to
 * `/surveys/{id}/live` and every editor's changes, in order, arrive from the event stream at the same URL
 * (`event: change` with a `SequencedChange`; `event: reset` when this editor fell too far behind, or the server
 * restarted, and has to reload). Positions are `<epoch>:<seq>`, so a seq from before a restart is never mistaken for
 * one of the new process: a reconnecting `EventSource` sends the last event id, and the server answers with a reset.
 *
 * A browser's `EventSource` can't send headers, so `headers` only go with the POSTs: the stream relies on the
 * session cookie (it is opened with credentials), or pass an `EventSource` polyfill that sends them.
 */
export function liveSync(options: LiveSyncOptions): SyncAdapter {
  const base = options.baseUrl.replace(/\/+$/, "");
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const url = `${base}/surveys/${encodeURIComponent(options.surveyId)}/live`;
  let since = options.since === undefined ? undefined : String(options.since);
  /** The seq part of a position. */
  const seqOf = (at: string) => Number(at.slice(at.lastIndexOf(":") + 1));
  return {
    async send(change: LiveChange) {
      const extra = typeof options.headers === "function" ? await options.headers() : (options.headers ?? {});
      const res = await doFetch(url, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json", ...extra },
        body: JSON.stringify(change),
      });
      if (!res.ok) throw new HttpStorageError(res.status, await res.json().catch(() => undefined));
      return (await res.json()) as { seq: number };
    },
    subscribe(listener, onReset, onConnection) {
      since ??= draftSeqs.get(seqKey(base, options.surveyId));
      const Source = options.EventSource ?? globalThis.EventSource;
      const source = new Source(since === undefined ? url : `${url}?since=${encodeURIComponent(since)}`, { withCredentials: true });
      source.addEventListener("change", (e) => {
        const event = e as MessageEvent<string>;
        const change = JSON.parse(event.data) as SequencedChange;
        // A reconnecting EventSource can repeat what it already delivered.
        if (since !== undefined && change.seq <= seqOf(since)) return;
        // The event id names the epoch too.
        since = event.lastEventId && LIVE_POSITION.test(event.lastEventId) ? event.lastEventId : String(change.seq);
        listener(change);
      });
      source.addEventListener("reset", (e) => {
        const at = JSON.parse((e as MessageEvent<string>).data) as { seq: number; epoch?: string };
        since = at.epoch ? `${at.epoch}:${at.seq}` : String(at.seq);
        onReset?.();
      });
      // The stream reconnects by itself: say when it is down and when it is back.
      source.addEventListener("error", () => onConnection?.(false));
      source.addEventListener("open", () => onConnection?.(true));
      return () => source.close();
    },
  };
}
