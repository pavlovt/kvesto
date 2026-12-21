// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createIntercept, type InterceptOptions } from "../src/index.js";

const DAY = 86_400_000;
const survey = (id: string, targeting: Record<string, unknown>) =>
  ({
    schemaVersion: 1,
    id,
    title: id,
    pages: [{ id: "p", elements: [{ id: "q", type: "text", title: "Q" }] }],
    settings: { targeting },
  }) as never;
const memory = () => {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
};

let clock = 1_000_000;
const dialogs = () => document.querySelectorAll("dialog.kv-intercept");
const setup = (o: Partial<InterceptOptions> & Pick<InterceptOptions, "surveys">) =>
  createIntercept({ user: "u1", storage: memory(), now: () => clock, ...o });

beforeEach(() => {
  clock = 1_000_000;
  document.body.innerHTML = "";
});
afterEach(() => vi.useRealTimers());

describe("@kvesto/intercept", () => {
  it("shows a survey for an event, a url and a segment, and only for those", async () => {
    const byEvent = setup({ surveys: [survey("a", { triggers: [{ type: "event", name: "checkout" }] })] });
    await byEvent.track("cart");
    expect(dialogs()).toHaveLength(0);
    await byEvent.track("checkout");
    expect(dialogs()).toHaveLength(1);
    expect(dialogs()[0]!.querySelector(".kv-title")!.textContent).toBe("a");
    byEvent.destroy();
    expect(dialogs()).toHaveLength(0);

    const byUrl = setup({ surveys: [survey("b", { triggers: [{ type: "url", match: "/pricing*" }] })] });
    await byUrl.page("https://example.com/home");
    expect(dialogs()).toHaveLength(0);
    await byUrl.page("https://example.com/pricing/team");
    expect(dialogs()).toHaveLength(1);
    byUrl.destroy();

    const bySegment = setup({ surveys: [survey("c", { triggers: [{ type: "segment", name: "pro" }] })] });
    await bySegment.identify("u1", ["free"]);
    expect(dialogs()).toHaveLength(0);
    await bySegment.identify("u1", ["pro"]);
    expect(dialogs()).toHaveLength(1);
    bySegment.destroy();
  });

  it("keeps the caps across page loads (a new intercept on the same storage)", async () => {
    const storage = memory();
    const rules = { triggers: [{ type: "event", name: "e" }], maxShows: 2, everyDays: 7 };
    const load = () => setup({ surveys: [survey("a", rules)], storage });
    let page = load();
    await page.track("e");
    expect(dialogs()).toHaveLength(1);
    page.destroy();

    clock += 2 * DAY; // too soon
    page = load();
    await page.track("e");
    expect(dialogs()).toHaveLength(0);

    clock += 6 * DAY; // a week since the first show
    page = load();
    await page.track("e");
    expect(dialogs()).toHaveLength(1);
    page.destroy();

    clock += 30 * DAY; // two shows is the limit
    page = load();
    await page.track("e");
    expect(dialogs()).toHaveLength(0);
  });

  it("waits after the user was first seen", async () => {
    const storage = memory();
    const rules = { triggers: [{ type: "event", name: "e" }], waitDays: 3 };
    let page = setup({ surveys: [survey("a", rules)], storage });
    await page.track("e");
    expect(dialogs()).toHaveLength(0);
    clock += 3 * DAY;
    page = setup({ surveys: [survey("a", rules)], storage });
    await page.track("e");
    expect(dialogs()).toHaveLength(1);
  });

  it("samples users the same way on every page load", async () => {
    const rules = { triggers: [{ type: "event", name: "e" }], sample: 0.5 };
    const shownTo = async (user: string) => {
      document.body.innerHTML = "";
      const page = setup({ surveys: [survey("a", rules)], user });
      await page.track("e");
      const shown = dialogs().length === 1;
      page.destroy();
      return shown;
    };
    const users = Array.from({ length: 60 }, (_, i) => `user-${i}`);
    const first = [] as boolean[];
    for (const u of users) first.push(await shownTo(u));
    const second = [] as boolean[];
    for (const u of users) second.push(await shownTo(u));
    expect(second).toEqual(first);
    expect(first.filter(Boolean).length).toBeGreaterThan(15);
    expect(first.filter(Boolean).length).toBeLessThan(45);
  });

  it("takes the dialog's own texts from dialogLabels", async () => {
    const page = setup({ surveys: [survey("a", { triggers: [{ type: "event", name: "e" }], allowNeverAgain: true })], dialogLabels: { close: "Schließen", neverAgain: "Nicht mehr zeigen" } });
    await page.track("e");
    expect(dialogs()[0]!.querySelector(".kv-intercept-close")!.getAttribute("aria-label")).toBe("Schließen");
    expect(dialogs()[0]!.querySelector(".kv-intercept-never")!.textContent).toBe("Nicht mehr zeigen");
    page.destroy();
  });

  it("never shows again after 'Don't show again', and after a completed response", async () => {
    const storage = memory();
    const rules = { triggers: [{ type: "event", name: "e" }], allowNeverAgain: true };
    let page = setup({ surveys: [survey("a", rules)], storage });
    await page.track("e");
    dialogs()[0]!.querySelector<HTMLButtonElement>(".kv-intercept-never")!.click();
    expect(dialogs()).toHaveLength(0);
    page = setup({ surveys: [survey("a", rules)], storage });
    await page.track("e");
    expect(dialogs()).toHaveLength(0);

    const done = memory();
    page = setup({ surveys: [survey("b", { triggers: [{ type: "event", name: "e" }] })], storage: done });
    await page.track("e");
    expect(dialogs()[0]!.querySelector(".kv-intercept-never")).toBeNull(); // not offered unless allowed
    dialogs()[0]!.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(JSON.parse(done.getItem("kvesto-intercept:u1")!).surveys.b.neverAgain).toBe(true));
    page.destroy();
    page = setup({ surveys: [survey("b", { triggers: [{ type: "event", name: "e" }] })], storage: done });
    await page.track("e");
    expect(dialogs()).toHaveLength(0);
  });

  it("holds back every survey for the global waiting period unless one overrides it", async () => {
    const storage = memory();
    const e = { type: "event", name: "e" };
    const surveys = [survey("a", { triggers: [e] }), survey("b", { triggers: [e], overrideGlobalWait: true })];
    let page = setup({ surveys: [surveys[0]!], storage, globalWaitDays: 14 });
    await page.track("e");
    expect(dialogs()).toHaveLength(1);
    page.destroy();
    clock += 3 * DAY;
    page = setup({ surveys: [survey("c", { triggers: [e] })], storage, globalWaitDays: 14 });
    await page.track("e");
    expect(dialogs()).toHaveLength(0); // a different survey, but another was shown 3 days ago
    page = setup({ surveys: [surveys[1]!], storage, globalWaitDays: 14 });
    await page.track("e");
    expect(dialogs()).toHaveLength(1);
  });

  it("waits for delaySeconds, shows one survey at a time, and a custom show replaces the dialog", async () => {
    vi.useFakeTimers();
    const e = { type: "event", name: "e" };
    const page = setup({ surveys: [survey("a", { triggers: [e], delaySeconds: 5 }), survey("b", { triggers: [e] })] });
    await page.track("e");
    expect(dialogs()).toHaveLength(0);
    vi.advanceTimersByTime(5000);
    expect(dialogs()).toHaveLength(1);
    await page.track("e"); // already showing
    expect(dialogs()).toHaveLength(1);
    page.destroy();

    const seen: string[] = [];
    const custom = setup({ surveys: [survey("z", { triggers: [e] })], show: ({ survey: s, dismiss }) => void seen.push(s.id, String(typeof dismiss)) });
    await custom.track("e");
    expect(seen).toEqual(["z", "function"]);
    expect(dialogs()).toHaveLength(0);
  });

  it("a new page cancels a survey that was waiting for its delay", async () => {
    vi.useFakeTimers();
    const page = setup({ surveys: [survey("a", { triggers: [{ type: "url", match: "/pricing*" }], delaySeconds: 5 })] });
    await page.page("https://example.com/pricing");
    await page.page("https://example.com/home");
    vi.advanceTimersByTime(6000);
    expect(dialogs()).toHaveLength(0);
    page.destroy();
  });

  it("works when localStorage throws (a sandboxed frame) and when storage is blocked", async () => {
    const e = { type: "event", name: "e" };
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    const anonymous = createIntercept({ surveys: [survey("a", { triggers: [e] })], storage: blocked, now: () => clock });
    await anonymous.track("e");
    expect(dialogs()).toHaveLength(1);
    anonymous.destroy();

    const saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("SecurityError");
      },
    });
    try {
      const sandboxed = createIntercept({ surveys: [survey("b", { triggers: [e] })], now: () => clock });
      await sandboxed.track("e");
      expect(dialogs()).toHaveLength(1);
      sandboxed.destroy();
    } finally {
      if (saved) Object.defineProperty(globalThis, "localStorage", saved);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });

  it("asks the server which surveys match and loads them, and shows nothing when the server is down", async () => {
    const calls: { url: string; body?: unknown }[] = [];
    const remoteSurvey = survey("remote", { triggers: [{ type: "event", name: "e" }] });
    const fetchOk = (async (url: string, init?: RequestInit) => {
      calls.push({ url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      return new Response(JSON.stringify(url.endsWith("/targeting") ? { show: ["remote"] } : remoteSurvey), { status: 200 });
    }) as typeof fetch;
    const page = createIntercept({ user: "u1", storage: memory(), remote: { baseUrl: "https://api.test/", surveyIds: ["remote", "other"], fetch: fetchOk } });
    await page.track("e");
    expect(calls[0]).toEqual({ url: "https://api.test/targeting", body: { surveyIds: ["remote", "other"], event: "e", segments: [], user: "u1" } });
    expect(calls[1]!.url).toBe("https://api.test/surveys/remote");
    expect(dialogs()).toHaveLength(1);
    page.destroy();

    const down = createIntercept({ user: "u1", storage: memory(), remote: { baseUrl: "https://api.test", surveyIds: ["x"], fetch: (async () => Promise.reject(new Error("offline"))) as typeof fetch } });
    await expect(down.track("e")).resolves.toBeUndefined();
    expect(dialogs()).toHaveLength(0);
  });

  it("does not show a survey after destroy() while the server was answering", async () => {
    const remoteSurvey = survey("remote", { triggers: [{ type: "event", name: "e" }] });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = (async (url: string) => {
      await gate;
      return new Response(JSON.stringify(url.endsWith("/targeting") ? { show: ["remote"] } : remoteSurvey), { status: 200 });
    }) as unknown as typeof fetch;
    const page = createIntercept({ user: "u1", storage: memory(), remote: { baseUrl: "https://api.test", surveyIds: ["remote"], fetch: slow } });
    const pending = page.track("e");
    page.destroy();
    release();
    await pending;
    expect(dialogs()).toHaveLength(0);
  });

  it("shows one survey when two evaluations overlap", async () => {
    const remoteSurvey = survey("remote", { triggers: [{ type: "event", name: "e" }] });
    const fetchOk = (async (url: string) =>
      new Response(JSON.stringify(url.endsWith("/targeting") ? { show: ["remote"] } : remoteSurvey), { status: 200 })) as unknown as typeof fetch;
    const page = createIntercept({ user: "u1", storage: memory(), remote: { baseUrl: "https://api.test", surveyIds: ["remote"], fetch: fetchOk } });
    await Promise.all([page.track("e"), page.track("e")]);
    expect(dialogs()).toHaveLength(1);
    page.destroy();
    expect(dialogs()).toHaveLength(0);
  });
});

describe("forget (M93)", () => {
  it("removes the stored history and the browser's own id", async () => {
    const data = new Map<string, string>();
    const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) };
    const t = { triggers: [{ type: "event", name: "go" }] };
    const a = createIntercept({ storage, now: () => clock, surveys: [survey("a", t)] });
    await a.track("go");
    expect([...data.keys()].some((k) => k.startsWith("kvesto-intercept:"))).toBe(true);
    a.dismiss();
    a.forget();
    expect(data.size).toBe(0);
    a.destroy();
  });

  it("works with a storage that has no removeItem, and lets the survey show again", async () => {
    const storage = memory();
    const t = { triggers: [{ type: "event", name: "go" }], maxShows: 1 };
    const a = setup({ storage, surveys: [survey("a", t)] });
    await a.track("go");
    a.dismiss();
    await a.track("go");
    expect(dialogs()).toHaveLength(0);
    a.forget();
    expect(JSON.parse(storage.getItem("kvesto-intercept:u1") ?? "{}")).toEqual({});
    await a.track("go");
    expect(dialogs()).toHaveLength(1);
    a.destroy();
  });
});
