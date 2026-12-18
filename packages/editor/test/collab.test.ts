import { describe, expect, it, vi } from "vitest";
import { applyOps, type LiveChange, type SequencedChange, type SurveyInput, type SyncAdapter } from "@kvesto/core";
import { collaborate } from "../src/lib/doc/collab.js";
import { SurveyDocument, type Container } from "../src/lib/doc/document.js";

const base = (): SurveyInput => ({
  schemaVersion: 1,
  id: "s",
  title: "S",
  pages: [
    {
      id: "p1",
      elements: [
        { id: "a", type: "text", title: "A" },
        { id: "g", type: "panel", title: "G", elements: [{ id: "b", type: "text", title: "B" }] },
      ],
    },
    { id: "p2", elements: [{ id: "c", type: "boolean", title: "C" }] },
  ],
});

/** An in-memory server: it puts the changes it gets in order, and delivers them to each client when told to. */
class Hub {
  state: SurveyInput;
  log: SequencedChange[] = [];
  clients: { outbox: LiveChange[]; delivered: number; listener?: (c: SequencedChange) => void }[] = [];
  constructor(initial: SurveyInput) {
    this.state = initial;
  }
  adapter(): SyncAdapter {
    const client: Hub["clients"][number] = { outbox: [], delivered: 0 };
    this.clients.push(client);
    return {
      send: (change) => void client.outbox.push(structuredClone(change)),
      subscribe: (listener) => {
        client.listener = listener;
        return () => (client.listener = undefined);
      },
    };
  }
  /** The server receives the oldest change client `i` sent. */
  sequence(i: number): boolean {
    const change = this.clients[i]!.outbox.shift();
    if (!change) return false;
    const sequenced = { ...change, seq: this.log.length + 1 };
    this.log.push(sequenced);
    this.state = applyOps(this.state, change.ops);
    return true;
  }
  /** Client `i` receives the next change in order (over JSON, as on the wire). */
  deliver(i: number): boolean {
    const client = this.clients[i]!;
    const change = this.log[client.delivered];
    if (!change) return false;
    client.delivered++;
    client.listener?.(JSON.parse(JSON.stringify(change)));
    return true;
  }
  flush() {
    while (this.clients.some((_, i) => this.sequence(i)));
    while (this.clients.some((_, i) => this.deliver(i)));
  }
}

function setup(n = 2, survey = base()) {
  const hub = new Hub(structuredClone(survey));
  const docs = Array.from({ length: n }, (_, i) => {
    const doc = new SurveyDocument(survey);
    collaborate(doc, hub.adapter(), { clientId: `c${i}` });
    return doc;
  });
  return { hub, docs };
}

function expectConverged(hub: Hub, docs: SurveyDocument[]) {
  for (const doc of docs) expect(doc.survey).toEqual(hub.state);
}

const element = (doc: SurveyDocument, id: string) => doc.find(id)?.element as Record<string, unknown> | undefined;

describe("collaborate", () => {
  it("keeps concurrent edits to different fields of one question", () => {
    const { hub, docs } = setup();
    const [a, b] = docs as [SurveyDocument, SurveyDocument];
    a.updateElement("a", { title: "From A" });
    b.updateElement("a", { description: "From B" });
    hub.sequence(1);
    hub.sequence(0);
    hub.deliver(0);
    // A sees B's change at once, its own still pending on top.
    expect(element(a, "a")).toMatchObject({ title: "From A", description: "From B" });
    hub.flush();
    expectConverged(hub, docs);
    expect(element(b, "a")).toMatchObject({ title: "From A", description: "From B" });
  });

  it("converges after concurrent moves, adds and removes", () => {
    const { hub, docs } = setup();
    const [a, b] = docs as [SurveyDocument, SurveyDocument];
    a.moveElement("a", { panel: "g" }, 1);
    a.addElement({ id: "n1", type: "text", title: "New in g" }, { container: { panel: "g" }, index: 0 });
    a.addElement({ id: "n2", type: "text", title: "After c" }, { container: { page: "p2" }, index: 1 });
    b.moveElement("c", { page: "p1" }, 0);
    b.removeElement("g");
    hub.sequence(0);
    hub.deliver(1);
    hub.sequence(1);
    hub.deliver(0);
    hub.flush();
    expectConverged(hub, docs);
    // A's question went with the panel B removed, the one placed after the moved question went to the end of p2.
    expect(a.find("n1")).toBeUndefined();
    expect(a.find("c")?.position.container).toEqual({ page: "p1" });
    expect(a.find("n2")?.position.container).toEqual({ page: "p2" });
  });

  it("converges after page edits", () => {
    const { hub, docs } = setup(3);
    const [a, b, c] = docs as [SurveyDocument, SurveyDocument, SurveyDocument];
    a.updatePage("p1", { title: "First" });
    const added = a.addPage({ title: "Third" });
    b.movePage("p2", 0);
    b.updatePage("p1", { description: "Intro" });
    c.removePage("p2");
    c.updateSurvey({ title: "Renamed" });
    hub.sequence(2);
    hub.deliver(0);
    hub.sequence(0);
    hub.sequence(1);
    hub.flush();
    expectConverged(hub, docs);
    expect(a.survey.pages.map((p) => p.id)).toEqual(["p1", added]);
    expect(a.survey.pages[0]).toMatchObject({ title: "First", description: "Intro" });
    expect(b.survey.title).toBe("Renamed");
  });

  it("undoes only its own edits, also after other editors' changes arrived", () => {
    const { hub, docs } = setup();
    const [a, b] = docs as [SurveyDocument, SurveyDocument];
    a.updateElement("a", { title: "From A" });
    hub.flush();
    b.updateElement("a", { description: "From B" });
    b.addElement({ id: "x", type: "text" }, { container: { page: "p2" }, index: 0 });
    hub.flush();
    expect(a.undo()).toBe(true);
    expect(element(a, "a")).toMatchObject({ title: "A", description: "From B" });
    expect(a.find("x")).toBeDefined();
    // Undo with changes still in flight on both sides.
    b.removeElement("x");
    expect(a.redo()).toBe(true);
    expect(b.undo()).toBe(true);
    hub.sequence(1);
    hub.deliver(0);
    hub.flush();
    expectConverged(hub, docs);
    expect(element(a, "a")).toMatchObject({ title: "From A", description: "From B" });
    expect(a.find("x")).toBeDefined();
  });

  it("keeps the selection while the selected element exists, and adds no undo step", () => {
    const { hub, docs } = setup();
    const [a, b] = docs as [SurveyDocument, SurveyDocument];
    a.select("b");
    b.updateElement("b", { title: "Bee" });
    hub.flush();
    expect(a.selected).toBe("b");
    expect(a.state.canUndo).toBe(false);
    b.removeElement("b");
    hub.flush();
    expect(a.selected).toBeNull();
  });

  it("stops sending and receiving", () => {
    const hub = new Hub(base());
    const doc = new SurveyDocument(base());
    const other = new SurveyDocument(base());
    const stop = collaborate(doc, hub.adapter(), { clientId: "a" });
    collaborate(other, hub.adapter(), { clientId: "b" });
    stop();
    doc.updateSurvey({ title: "Alone" });
    other.updateSurvey({ description: "D" });
    hub.flush();
    expect(hub.log).toHaveLength(1);
    expect(doc.survey.description).toBeUndefined();
  });

  /**
   * A server over a network that may deliver a client's POSTs in any order: `send` resolves once the server stored the
   * change (as a POST's response does), and `take` picks which waiting POST arrives next.
   */
  function racingServer(initial: SurveyInput) {
    let state = structuredClone(initial);
    const log: SequencedChange[] = [];
    const posts: { change: LiveChange; done: (r: { seq: number }) => void; fail: (e: unknown) => void }[] = [];
    const listeners: ((c: SequencedChange) => void)[] = [];
    const adapter = (): SyncAdapter => ({
      send: (change) => new Promise((done, fail) => posts.push({ change: structuredClone(change), done, fail })),
      subscribe: (listener) => {
        listeners.push(listener);
        return () => listeners.splice(listeners.indexOf(listener), 1);
      },
    });
    const store = (change: LiveChange) => {
      const sequenced = { ...change, seq: log.length + 1 };
      log.push(sequenced);
      state = applyOps(state, change.ops);
      for (const l of [...listeners]) l(JSON.parse(JSON.stringify(sequenced)));
      return sequenced.seq;
    };
    /** Let the clients react (a resolved send starts the next one). */
    const settle = () => new Promise((r) => setTimeout(r, 0));
    return {
      adapter,
      posts,
      state: () => state,
      log,
      async take(pick: (n: number) => number) {
        await settle();
        const [post] = posts.splice(pick(posts.length), 1);
        if (!post) return false;
        post.done({ seq: store(post.change) });
        await settle();
        return true;
      },
      store,
    };
  }

  it("sends one change at a time, so the server stores them in the order they were made", async () => {
    const server = racingServer(base());
    const doc = new SurveyDocument(base());
    collaborate(doc, server.adapter(), { clientId: "a" });
    // Typing into a title: a change per keystroke, faster than the POSTs come back.
    for (const title of ["Aa", "Aab", "Aabc"]) doc.updateElement("a", { title });
    // The network delivers the newest waiting POST first.
    while (await server.take((n) => n - 1));
    expect((server.state().pages[0]!.elements[0] as { title: string }).title).toBe("Aabc");
    expect(doc.survey).toEqual(server.state());
    // The edits made while one was on its way went as one change.
    expect(server.log.length).toBeLessThan(3);
  });

  it("sends what was typed into one field meanwhile as one operation", async () => {
    const server = racingServer(base());
    const doc = new SurveyDocument(base());
    collaborate(doc, server.adapter(), { clientId: "a" });
    let title = "A";
    for (let i = 0; i < 200; i++) doc.updateElement("a", { title: (title += "x") });
    doc.updateElement("a", { description: "D" });
    doc.updateSurvey({ title: "S1" });
    doc.updateSurvey({ title: "S2" });
    while (await server.take(() => 0));
    expect(doc.survey).toEqual(server.state());
    expect((server.state().pages[0]!.elements[0] as { title: string }).title).toBe(title);
    expect(server.log.length).toBe(2);
    expect(server.log[1]!.ops).toEqual([
      { op: "element", id: "a", props: { title, description: "D" } },
      { op: "survey", key: "title", value: "S2" },
    ]);
  });

  it("never puts more operations in one change than the server takes", async () => {
    const server = racingServer(base());
    const doc = new SurveyDocument(base());
    collaborate(doc, server.adapter(), { clientId: "a" });
    // A long stretch with no answer from the server: edits that can't be merged, to two questions in turn.
    for (let i = 0; i < 2500; i++) doc.updateElement(i % 2 ? "a" : "b", { title: `T${i}` });
    while (await server.take(() => 0));
    expect(Math.max(...server.log.map((c) => c.ops.length))).toBeLessThanOrEqual(1000);
    expect(server.log.reduce((n, c) => n + c.ops.length, 0)).toBe(2500);
    expect(doc.survey).toEqual(server.state());
  });

  it("splits a single edit of more operations than the server takes into several changes, in order, losing none", async () => {
    const server = racingServer(base());
    const doc = new SurveyDocument(base());
    collaborate(doc, server.adapter(), { clientId: "a" });
    const added = Array.from({ length: 2500 }, (_, i) => ({ id: `n${i}`, type: "text", title: `N${i}` }));
    expect(doc.addElements(added)).not.toBeNull();
    while (await server.take(() => 0));
    expect(server.log.length).toBeGreaterThan(1);
    expect(Math.max(...server.log.map((c) => c.ops.length))).toBeLessThanOrEqual(1000);
    expect(server.log.reduce((n, c) => n + c.ops.length, 0)).toBeGreaterThanOrEqual(2500);
    const ids = server.state().pages.flatMap((p) => p.elements.map((e) => e.id));
    expect(ids.filter((id) => id.startsWith("n"))).toEqual(added.map((e) => e.id));
    expect(doc.survey).toEqual(server.state());
  });

  it("shows \"reconnecting\" while the stream is down, with nothing to send, and \"live\" when it is back", () => {
    let connection: ((up: boolean) => void) | undefined;
    const adapter: SyncAdapter = {
      send: () => {},
      subscribe: (_listener, _onReset, onConnection) => {
        connection = onConnection;
        return () => {};
      },
    };
    const statuses: string[] = [];
    const stop = collaborate(new SurveyDocument(base()), adapter, { clientId: "a", onStatus: (s) => statuses.push(s) });
    connection!(true);
    expect(statuses).toEqual([]);
    connection!(false);
    connection!(false);
    connection!(true);
    expect(statuses).toEqual(["reconnecting", "live"]);
    stop();
    connection!(false);
    expect(statuses).toEqual(["reconnecting", "live"]);
  });

  it("retries a change that can't reach the server, and drops one the server refuses", async () => {
    const server = racingServer(base());
    const doc = new SurveyDocument(base());
    const statuses: string[] = [];
    const refused: unknown[] = [];
    collaborate(doc, server.adapter(), { clientId: "a", onStatus: (s) => statuses.push(s), onRefused: (e) => refused.push(e) });
    vi.useFakeTimers();
    try {
      doc.updateElement("a", { title: "Offline" });
      // The network fails twice; the change stays on screen and is sent again.
      server.posts.shift()!.fail(new TypeError("Failed to fetch"));
      await vi.advanceTimersByTimeAsync(0);
      expect(statuses).toEqual(["reconnecting"]);
      expect(element(doc, "a")?.title).toBe("Offline");
      doc.updateElement("a", { description: "Typed while offline" });
      await vi.advanceTimersByTimeAsync(60_000);
      server.posts.shift()!.fail(Object.assign(new Error("Bad gateway"), { status: 502 }));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(server.posts).toHaveLength(1);
      const retried = server.posts.shift()!;
      retried.done({ seq: server.store(retried.change) });
      await vi.advanceTimersByTimeAsync(0);
      expect(statuses).toEqual(["reconnecting", "live"]);
      // Then what was typed meanwhile.
      const next = server.posts.shift()!;
      next.done({ seq: server.store(next.change) });
      await vi.advanceTimersByTimeAsync(0);
      expect(element(doc, "a")).toMatchObject({ title: "Offline", description: "Typed while offline" });
      expect(doc.survey).toEqual(server.state());

      // A 422 is final: the change is dropped and reported.
      doc.updateSurvey({ title: "Refused" });
      const error = Object.assign(new Error("Unprocessable"), { status: 422 });
      server.posts.shift()!.fail(error);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(refused).toEqual([error]);
      expect(server.posts).toHaveLength(0);
      expect(doc.survey).toEqual(server.state());
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops sending after a reset and keeps later edits local", () => {
    const hub = new Hub(base());
    const doc = new SurveyDocument(base());
    let resetWith: (() => void) | undefined;
    const adapter = hub.adapter();
    const statuses: string[] = [];
    let resets = 0;
    collaborate(
      doc,
      {
        send: adapter.send,
        subscribe: (listener, onReset) => {
          resetWith = onReset;
          return adapter.subscribe(listener, onReset);
        },
      },
      { clientId: "a", onReset: () => resets++, onStatus: (s) => statuses.push(s) },
    );
    doc.updateSurvey({ title: "Before" });
    hub.flush();
    resetWith!();
    expect([resets, statuses]).toEqual([1, ["out-of-sync"]]);
    doc.updateSurvey({ title: "After" });
    hub.flush();
    expect(hub.log).toHaveLength(1);
    expect(doc.survey.title).toBe("After");
  });

  it("converges on random concurrent edits in random delivery orders", () => {
    for (let seed = 1; seed <= 150; seed++) {
      let t = seed;
      const random = () => {
        t = (t * 1103515245 + 12345) % 2147483648;
        return t / 2147483648;
      };
      const int = (n: number) => Math.floor(random() * n);
      const pick = <T>(xs: T[]): T => xs[int(xs.length)]!;
      const { hub, docs } = setup(2 + int(2));
      let counter = 0;
      for (let step = 0; step < 40; step++) {
        const i = int(docs.length);
        const doc = docs[i]!;
        const ids: string[] = [];
        const containers: Container[] = doc.survey.pages.map((p) => ({ page: p.id }));
        const walk = (list: { id: string; type: string; elements?: unknown }[]) => {
          for (const el of list) {
            ids.push(el.id);
            if (el.type === "panel") {
              containers.push({ panel: el.id });
              walk(el.elements as typeof list);
            }
          }
        };
        for (const p of doc.survey.pages) walk(p.elements as never);
        const pages = doc.survey.pages.map((p) => p.id);
        switch (int(14)) {
          case 0:
            if (ids.length) doc.updateElement(pick(ids), { [pick(["title", "description", "isRequired"])]: `v${counter++}` });
            break;
          case 1:
            doc.addElement(
              int(3) ? { id: `q${seed}_${counter++}`, type: "text" } : { id: `g${seed}_${counter++}`, type: "panel", elements: [{ id: `i${seed}_${counter++}`, type: "text" }] },
              { container: pick(containers), index: int(4) },
            );
            break;
          case 2:
            if (ids.length) doc.removeElement(pick(ids));
            break;
          case 3:
          case 4:
            if (ids.length) doc.moveElement(pick(ids), pick(containers), int(4));
            break;
          case 5:
            doc.addPage({ title: `Page ${counter++}` }, int(pages.length + 1));
            break;
          case 6:
            doc.removePage(pick(pages));
            break;
          case 7:
            doc.movePage(pick(pages), int(pages.length + 1));
            break;
          case 8:
            doc.updatePage(pick(pages), { title: `T${counter++}` });
            break;
          case 9:
            doc.updateSurvey({ [pick(["title", "description"])]: `S${counter++}` });
            break;
          case 10:
            doc.undo();
            break;
          case 11:
            doc.redo();
            break;
          case 12:
            if (ids.length) doc.updateElement(pick(ids), { id: `r${seed}_${counter++}` });
            break;
          case 13:
            if (ids.length) doc.duplicateElement(pick(ids));
            break;
        }
        // Let the network do a few things in between.
        for (let k = int(4); k > 0; k--) {
          const j = int(docs.length);
          if (int(2)) hub.sequence(j);
          else hub.deliver(j);
        }
      }
      hub.flush();
      for (const doc of docs) expect(doc.survey, `seed ${seed}`).toEqual(hub.state);
    }
  });
});
