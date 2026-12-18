import { describe, expect, it } from "vitest";
import { httpStorage, type SurveyResponse } from "../src/index.js";

const response = (n: number) => ({ id: `r${n}`, surveyId: "s", answers: {}, status: "complete", createdAt: "2026-01-01T00:00:00.000Z" }) as unknown as SurveyResponse;

/**
 * A server that lists responses newest first. With `cursors`, it answers like the real one: a cursor in the reply
 * when a page is full, and `?cursor=` continues after that response. `onPage` runs after each page is served.
 */
function server(initial: number, { cursors, onPage }: { cursors: boolean; onPage?: (list: SurveyResponse[], page: number) => void }) {
  const list = Array.from({ length: initial }, (_, i) => response(initial - i));
  let pages = 0;
  const urls: string[] = [];
  const fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    urls.push(url.search);
    const limit = Number(url.searchParams.get("limit"));
    const cursor = url.searchParams.get("cursor");
    const start = cursor ? list.findIndex((r) => r.id === cursor) + 1 : Number(url.searchParams.get("offset") ?? 0);
    const items = list.slice(start, start + limit);
    const body = { items, total: list.length, limit, offset: start, ...(cursors && items.length === limit ? { nextCursor: items.at(-1)!.id } : {}) };
    onPage?.(list, ++pages);
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  }) as typeof globalThis.fetch;
  return { fetch, list, urls };
}

describe("httpStorage.listResponses", () => {
  it("pages by the server's cursor, so a response that arrives meanwhile is neither read twice nor skipped", async () => {
    const s = server(1200, { cursors: true, onPage: (list, page) => page === 1 && list.unshift(response(1201)) });
    const all = await httpStorage({ baseUrl: "https://api.test", fetch: s.fetch }).listResponses!("s");
    const ids = all.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    // The one that arrived after the first page is newer than everything read: it is left for the next read.
    expect(ids).toEqual(s.list.slice(1).map((r) => r.id));
    expect(s.urls[1]).toContain("cursor=");
    expect(s.urls[1]).not.toContain("offset");
  });

  it("falls back to offsets with a server that sends no cursor", async () => {
    const s = server(1200, { cursors: false });
    const all = await httpStorage({ baseUrl: "https://api.test", fetch: s.fetch }).listResponses!("s");
    expect(all.map((r) => r.id)).toEqual(s.list.map((r) => r.id));
    expect(s.urls.map((u) => new URLSearchParams(u).get("offset"))).toEqual(["0", "500", "1000"]);
    expect(s.urls.some((u) => u.includes("cursor"))).toBe(false);
  });
});
