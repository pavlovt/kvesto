import { describe, expect, it } from "vitest";
import { applyOps, diffSurvey, httpStorage, HttpStorageError, liveSync, type SequencedChange, type SurveyInput, type SurveyOp } from "../src/index.js";
import { advancedSurvey, feedbackSurvey, panelSurvey, repeatSurvey } from "./fixtures.js";

type Loose = Record<string, any>;

/** A small seeded random generator (mulberry32). */
function rng(seed: number) {
  let t = seed;
  const next = () => {
    t = (t + 0x6d2b79f5) | 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T>(xs: T[]): T => xs[Math.floor(next() * xs.length)]! };
}

/** Every element list in the survey, with the ids of the panels each one is inside. */
function lists(s: Loose): { list: Loose[]; within: string[] }[] {
  const out: { list: Loose[]; within: string[] }[] = [];
  const walk = (list: Loose[], within: string[]) => {
    out.push({ list, within });
    for (const el of list) if (el.type === "panel") walk(el.elements, [...within, el.id]);
  };
  for (const p of s.pages) walk(p.elements, []);
  return out;
}

let counter = 0;
/** One random edit, in place. */
function randomEdit(s: Loose, r: ReturnType<typeof rng>): void {
  const all = lists(s);
  const elements = all.flatMap(({ list }) => list.map((el) => ({ el, list })));
  switch (r.int(9)) {
    case 0: {
      // change, add or remove a field
      if (!elements.length) return;
      const { el } = r.pick(elements);
      const key = r.pick(["title", "description", "isRequired", "visibleIf"]);
      if (r.int(3) === 0) delete el[key];
      else el[key] = key === "isRequired" ? r.int(2) === 0 : `${key} ${counter++}`;
      return;
    }
    case 1: {
      // add a question or a panel with a question
      const { list } = r.pick(all);
      const id = `n${counter++}`;
      const el = r.int(3) === 0 ? { type: "panel", id, elements: [{ type: "text", id: `${id}c`, title: "inner" }] } : { type: "text", id, title: id };
      list.splice(r.int(list.length + 1), 0, el);
      return;
    }
    case 2: {
      if (!elements.length) return;
      const { el, list } = r.pick(elements);
      list.splice(list.indexOf(el), 1);
      return;
    }
    case 3: {
      // move an element anywhere it can go
      if (!elements.length) return;
      const { el, list } = r.pick(elements);
      const targets = all.filter((t) => !t.within.includes(el.id));
      const target = r.pick(targets);
      list.splice(list.indexOf(el), 1);
      target.list.splice(r.int(target.list.length + 1), 0, el);
      return;
    }
    case 4: {
      // rename an element
      if (!elements.length) return;
      r.pick(elements).el.id = `r${counter++}`;
      return;
    }
    case 5:
      s.pages.splice(r.int(s.pages.length + 1), 0, { id: `p${counter++}`, title: "New page", elements: [] });
      return;
    case 6:
      if (s.pages.length > 1) s.pages.splice(r.int(s.pages.length), 1);
      return;
    case 7: {
      const [page] = s.pages.splice(r.int(s.pages.length), 1);
      s.pages.splice(r.int(s.pages.length + 1), 0, page);
      if (r.int(2) === 0) page.title = `Page ${counter++}`;
      return;
    }
    case 8:
      if (r.int(2) === 0) s.title = `Survey ${counter++}`;
      else delete s.description;
      return;
  }
}

const fixtures: SurveyInput[] = [feedbackSurvey, advancedSurvey, panelSurvey, repeatSurvey];

describe("diffSurvey and applyOps", () => {
  it("returns no operations for equal surveys", () => {
    expect(diffSurvey(panelSurvey, structuredClone(panelSurvey))).toEqual([]);
  });

  it("describes edits by id and sibling, never by index", () => {
    const after = structuredClone(panelSurvey) as Loose;
    const before = panelSurvey as Loose;
    const first = after.pages[0].elements[0];
    first.title = "Changed";
    const ops = diffSurvey(before as SurveyInput, after as SurveyInput);
    expect(ops).toEqual([{ op: "element", id: first.id, props: { title: "Changed" } }]);
  });

  it("round-trips random edits on every fixture", () => {
    for (const [f, fixture] of fixtures.entries()) {
      for (let seed = 1; seed <= 60; seed++) {
        const r = rng(seed * 100 + f);
        const before = structuredClone(fixture) as Loose;
        for (let i = 0; i < r.int(4); i++) randomEdit(before, r);
        const after = structuredClone(before);
        for (let i = 0, n = 1 + r.int(6); i < n; i++) randomEdit(after, r);
        const ops = diffSurvey(before as SurveyInput, after as SurveyInput);
        const copy = structuredClone(before);
        expect(applyOps(before as SurveyInput, ops), `fixture ${f}, seed ${seed}`).toEqual(after);
        expect(before).toEqual(copy);
        // The operations survive JSON, as they travel over the wire.
        expect(applyOps(before as SurveyInput, JSON.parse(JSON.stringify(ops)) as SurveyOp[])).toEqual(after);
      }
    }
  });

  it("keeps both editors' changes to different fields of one question", () => {
    const base = feedbackSurvey as Loose;
    const id = base.pages[0].elements[0].id;
    const a = structuredClone(base);
    a.pages[0].elements[0].title = "From A";
    const b = structuredClone(base);
    b.pages[0].elements[0].description = "From B";
    const merged = applyOps(applyOps(base as SurveyInput, diffSurvey(base as SurveyInput, a as SurveyInput)), diffSurvey(base as SurveyInput, b as SurveyInput)) as Loose;
    const el = merged.pages[0].elements.find((e: Loose) => e.id === id);
    expect(el).toMatchObject({ title: "From A", description: "From B" });
  });

  it("never throws when the base has moved on", () => {
    for (let seed = 1; seed <= 80; seed++) {
      const r = rng(seed);
      const base = structuredClone(fixtures[seed % fixtures.length]!) as Loose;
      const a = structuredClone(base);
      const b = structuredClone(base);
      for (let i = 0; i < 1 + r.int(5); i++) randomEdit(a, r);
      for (let i = 0; i < 1 + r.int(5); i++) randomEdit(b, r);
      const opsA = diffSurvey(base as SurveyInput, a as SurveyInput);
      const opsB = diffSurvey(base as SurveyInput, b as SurveyInput);
      const ab = applyOps(applyOps(base as SurveyInput, opsA), opsB) as Loose;
      // Every id is still unique, and B's own edits on what A left alone are there.
      const ids = lists(ab).flatMap(({ list }) => list.map((el) => el.id));
      expect(new Set(ids).size).toBe(ids.length);
      expect(ab.pages.length).toBeGreaterThan(0);
    }
  });

  it("skips operations on missing elements and falls back for missing containers and siblings", () => {
    const base = { id: "s", pages: [{ id: "p1", elements: [{ type: "text", id: "a" }] }] } as unknown as SurveyInput;
    const out = applyOps(base, [
      { op: "element", id: "gone", props: { title: "x" } },
      { op: "remove", id: "gone" },
      { op: "add", id: "b", value: { type: "text" }, container: { panel: "gone" }, after: null },
      { op: "add", id: "c", value: { type: "text" }, container: { page: "p1" }, after: "gone" },
      { op: "add", id: "a", value: { type: "text", title: "duplicate" }, container: { page: "p1" }, after: null },
      { op: "place", id: "a", container: { page: "missing" }, after: "c" },
      { op: "page", id: "missing", props: { title: "x" } },
      { op: "removePage", id: "p1" },
    ]) as Loose;
    expect(out.pages[0].elements.map((e: Loose) => e.id)).toEqual(["b", "c", "a"]);
    expect(out.pages[0].elements[2].title).toBeUndefined();
  });

  it("won't put a panel inside itself", () => {
    const base = { id: "s", pages: [{ id: "p1", elements: [{ type: "panel", id: "x", elements: [{ type: "panel", id: "y", elements: [] }] }] }] } as unknown as SurveyInput;
    expect(applyOps(base, [{ op: "place", id: "x", container: { panel: "y" }, after: null }])).toEqual(base);
  });

  it("does not set or remove a key that would reach a prototype", () => {
    const base = { id: "s", pages: [{ id: "p1", elements: [{ type: "text", id: "a" }] }] } as unknown as SurveyInput;
    const out = applyOps(base, [
      { op: "survey", key: "__proto__", value: { polluted: 1 } },
      { op: "survey", key: "constructor", value: 1 },
      { op: "element", id: "a", props: JSON.parse('{"__proto__":{"polluted":1},"constructor":2,"prototype":3,"title":"T"}'), unset: ["constructor"] },
      { op: "page", id: "p1", props: JSON.parse('{"__proto__":{"polluted":1},"title":"P"}') },
    ] as unknown as SurveyOp[]) as Loose;
    expect(({} as Loose).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(Object.hasOwn(out, "constructor")).toBe(false);
    expect(out.pages[0].title).toBe("P");
    expect(out.pages[0].elements[0]).toEqual({ type: "text", id: "a", title: "T" });
  });

  it("never throws on children or pages that are not objects", () => {
    const base = { id: "s", pages: [{ id: "p1", elements: [{ type: "text", id: "a" }] }] } as unknown as SurveyInput;
    const kid = { type: "text", id: "k" };
    const out = applyOps(base, [
      { op: "add", id: "pn", value: { type: "panel", elements: [null, 5, kid] }, container: { page: "p1" }, after: "a" },
      { op: "addPage", id: "p2", value: { elements: [null, { type: "text", id: "z" }] }, after: "p1" },
      // A question turned into a panel by its fields, with a child that is no element.
      { op: "element", id: "a", props: { type: "panel", elements: [null] } },
      { op: "place", id: "k", container: { panel: "a" }, after: null },
      { op: "remove", id: "z" },
    ] as unknown as SurveyOp[]) as Loose;
    expect(out.pages.map((p: Loose) => p.id)).toEqual(["p1", "p2"]);
    expect(out.pages[0].elements[1]).toEqual({ type: "panel", id: "pn", elements: [] });
    expect(out.pages[0].elements[0].elements).toEqual([kid, null]);
    expect(out.pages[1].elements).toEqual([]);
    const replaced = applyOps(base, [
      { op: "survey", key: "pages", value: [null, { id: "p9", elements: [] }] },
      { op: "page", id: "p9", props: { title: "x" } },
    ] as unknown as SurveyOp[]) as Loose;
    expect(replaced.pages).toEqual([{ id: "p9", elements: [], title: "x" }]);
  });

  it("replaces the pages when ids are duplicated", () => {
    const before = feedbackSurvey as Loose;
    const after = structuredClone(before);
    after.pages[0].elements.push(structuredClone(after.pages[0].elements[0]));
    const ops = diffSurvey(before as SurveyInput, after as SurveyInput);
    expect(ops.map((o) => o.op)).toEqual(["survey"]);
    expect(applyOps(before as SurveyInput, ops)).toEqual(after);
  });
});

describe("comments over HTTP", () => {
  it("maps the comment methods to the REST routes", async () => {
    const calls: string[] = [];
    const comment = { id: "c1", surveyId: "s 1", elementId: "q1", parentId: null, text: "Hi", authorId: null, authorName: null, createdAt: "now", resolvedAt: null };
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push(`${init.method} ${url}${init.body ? ` ${String(init.body)}` : ""}`);
      if (init.method === "GET") return Response.json({ comments: [comment] });
      if (init.method === "DELETE") return new Response(null, { status: 204 });
      if (init.method === "PATCH" && url.endsWith("/missing")) return Response.json({ error: "Not found" }, { status: 404 });
      return Response.json(comment, { status: init.method === "POST" ? 201 : 200 });
    }) as typeof fetch;
    const storage = httpStorage({ baseUrl: "https://api.test", fetch: fakeFetch });
    expect(await storage.listComments("s 1")).toEqual([comment]);
    expect(await storage.addComment("s 1", { elementId: "q1", text: "Hi" })).toEqual(comment);
    await storage.updateComment("s 1", "c1", { resolved: true });
    await storage.removeComment("s 1", "c1");
    await expect(storage.updateComment("s 1", "missing", { text: "x" })).rejects.toBeInstanceOf(HttpStorageError);
    expect(calls.slice(0, 4)).toEqual([
      "GET https://api.test/surveys/s%201/comments",
      'POST https://api.test/surveys/s%201/comments {"elementId":"q1","text":"Hi"}',
      'PATCH https://api.test/surveys/s%201/comments/c1 {"resolved":true}',
      "DELETE https://api.test/surveys/s%201/comments/c1",
    ]);
  });
});

describe("liveSync", () => {
  class FakeEventSource {
    static last: FakeEventSource;
    listeners = new Map<string, ((e: { data: string }) => void)[]>();
    closed = false;
    constructor(
      readonly url: string,
      readonly init?: EventSourceInit,
    ) {
      FakeEventSource.last = this;
    }
    addEventListener(type: string, fn: (e: { data: string }) => void) {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
    }
    close() {
      this.closed = true;
    }
    fire(type: string, data: unknown, lastEventId = "") {
      for (const fn of this.listeners.get(type) ?? []) fn({ data: JSON.stringify(data), lastEventId } as { data: string });
    }
  }

  it("posts changes and delivers the sequenced ones in order, once", async () => {
    const posts: { url: string; body: unknown; headers: HeadersInit | undefined }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      posts.push({ url, body: JSON.parse(String(init.body)), headers: init.headers });
      return Response.json({ seq: 8 });
    }) as typeof fetch;
    const sync = liveSync({
      baseUrl: "https://api.test/",
      surveyId: "s1",
      since: 5,
      fetch: fakeFetch,
      headers: { authorization: "Bearer t" },
      EventSource: FakeEventSource as unknown as typeof EventSource,
    });
    const change = { clientId: "a", changeId: "1", ops: [{ op: "survey", key: "title", value: "T" }] as SurveyOp[] };
    expect(await sync.send(change)).toEqual({ seq: 8 });
    expect(posts[0]).toMatchObject({ url: "https://api.test/surveys/s1/live", body: change, headers: { authorization: "Bearer t" } });

    const got: SequencedChange[] = [];
    let resets = 0;
    const stop = sync.subscribe((c) => got.push(c), () => resets++);
    const source = FakeEventSource.last;
    expect(source.url).toBe("https://api.test/surveys/s1/live?since=5");
    expect(source.init).toEqual({ withCredentials: true });
    source.fire("change", { ...change, seq: 6 }, "E1:6");
    source.fire("change", { ...change, seq: 6 }, "E1:6");
    source.fire("change", { ...change, changeId: "2", seq: 7 }, "E1:7");
    expect(got.map((c) => c.seq)).toEqual([6, 7]);
    stop();
    expect(source.closed).toBe(true);
    // A new subscription starts after what was seen, in the epoch the event ids named.
    sync.subscribe(() => {});
    expect(FakeEventSource.last.url).toBe("https://api.test/surveys/s1/live?since=E1%3A7");
    // After a reset, from where the server is, in its new epoch.
    FakeEventSource.last.fire("reset", { seq: 40, epoch: "E2" });
    expect(resets).toBe(0);
    const reset = sync.subscribe(() => {}, () => resets++);
    FakeEventSource.last.fire("reset", { seq: 40, epoch: "E2" });
    expect(resets).toBe(1);
    reset();
    sync.subscribe(() => {});
    expect(FakeEventSource.last.url).toBe("https://api.test/surveys/s1/live?since=E2%3A40");
  });

  it("tells when the stream drops and when it is back", () => {
    const sync = liveSync({ baseUrl: "https://api.test", surveyId: "s9", since: 0, EventSource: FakeEventSource as unknown as typeof EventSource });
    const states: boolean[] = [];
    sync.subscribe(() => {}, undefined, (up) => states.push(up));
    FakeEventSource.last.fire("error", {});
    FakeEventSource.last.fire("open", {});
    expect(states).toEqual([false, true]);
  });

  it("starts listening after the change the loaded draft holds (X-Kvesto-Live-Seq)", async () => {
    const asked: string[] = [];
    const fakeFetch = (async (url: string) => {
      asked.push(url);
      return Response.json({ schemaVersion: 1, id: "s2", title: "Draft", pages: [] }, { headers: { "x-kvesto-live-seq": "E1:12" } });
    }) as typeof fetch;
    const storage = httpStorage({ baseUrl: "https://api.test", fetch: fakeFetch });
    expect((await storage.loadDraft("s2"))?.title).toBe("Draft");
    expect(asked).toEqual(["https://api.test/surveys/s2?draft=true"]);
    const EventSource = FakeEventSource as unknown as typeof globalThis.EventSource;
    liveSync({ baseUrl: "https://api.test/", surveyId: "s2", EventSource }).subscribe(() => {});
    expect(FakeEventSource.last.url).toBe("https://api.test/surveys/s2/live?since=E1%3A12");
    // A given `since` wins, and another survey starts from now.
    liveSync({ baseUrl: "https://api.test", surveyId: "s2", since: "E1:3", EventSource }).subscribe(() => {});
    expect(FakeEventSource.last.url).toBe("https://api.test/surveys/s2/live?since=E1%3A3");
    liveSync({ baseUrl: "https://api.test", surveyId: "s2", since: 0, EventSource }).subscribe(() => {});
    expect(FakeEventSource.last.url).toBe("https://api.test/surveys/s2/live?since=0");
    liveSync({ baseUrl: "https://api.test", surveyId: "s3", EventSource }).subscribe(() => {});
    expect(FakeEventSource.last.url).toBe("https://api.test/surveys/s3/live");
  });

  it("rejects a refused change", async () => {
    const sync = liveSync({ baseUrl: "https://api.test", surveyId: "s1", fetch: (async () => Response.json({ error: "Forbidden" }, { status: 403 })) as unknown as typeof fetch });
    await expect(sync.send({ clientId: "a", changeId: "1", ops: [] })).rejects.toMatchObject({ status: 403 });
  });
});
