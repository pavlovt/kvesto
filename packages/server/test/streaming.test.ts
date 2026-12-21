/**
 * Counting as the pages are read (step 4.6e, M93): the summary, the shared report and the quality recount read the
 * responses a page at a time, newest first, and keep none.
 */
import { describe, expect, it, vi } from "vitest";
import { completionStats, qualityReport, summarizeResponses, type SurveyResponse } from "@kvesto/core";
import { responsePages } from "../src/app-helpers.js";
import { createApp, createSqliteDb, drizzleRepository, openAccess } from "../src/index.js";
import { backends, rawOf } from "./backends.js";

const textSurvey = (id: string) => ({ schemaVersion: 1, id, title: "S", pages: [{ id: "p", elements: [{ id: "q", type: "text", title: "Q" }] }] });

describe.each(backends)("responsePages on $name", ({ make }) => {
  const read = async (repo: Awaited<ReturnType<typeof make>>, size?: number) => {
    const pages: SurveyResponse[][] = [];
    for await (const page of responsePages(repo, "s", { status: "all" }, size)) pages.push(page);
    return pages;
  };
  const fill = async (repo: Awaited<ReturnType<typeof make>>, n: number) => {
    await repo.createSurvey(textSurvey("s") as never);
    for (let i = 0; i < n; i++) await repo.saveResponse("s", { answers: { q: `a${i}` } });
  };

  it.each([0, 1, 500, 501, 1000])("gives %i responses in pages of at most 500, each once, newest first", async (n) => {
    const repo = await make();
    await fill(repo, n);
    const pages = await read(repo);
    expect(pages.map((p) => p.length)).toEqual(n === 0 ? [] : [...Array(Math.floor(n / 500)).fill(500), ...(n % 500 ? [n % 500] : [])]);
    const ids = pages.flat().map((r) => r.id);
    expect(new Set(ids).size).toBe(n);
    // Newest first: the same order a single read gives.
    expect(ids).toEqual((await repo.listResponsesPage("s", { limit: 2000, offset: 0, status: "all" })).map((r) => r.id));
  }, 60_000);

  it("loses and repeats nothing when many responses share one creation time", async () => {
    const repo = await make();
    await fill(repo, 30);
    await rawOf(repo).exec("update responses set created_at = '2026-01-01T00:00:00.000Z' where survey_id = 's'");
    const ids = (await read(repo, 7)).flat().map((r) => r.id);
    expect(ids).toHaveLength(30);
    expect(new Set(ids).size).toBe(30);
    expect(ids).toEqual([...ids].sort().reverse());
  });
});

describe("responsePages", () => {
  it("lets other requests run between pages, and takes the status from the filter", async () => {
    const calls: unknown[] = [];
    const rows = Array.from({ length: 5 }, (_, i) => ({ id: `r${5 - i}`, createdAt: "2026-01-01T00:00:00.000Z" }));
    const repo = {
      listResponsesPage: async (_id: string, o: { limit: number; after?: { id: string }; status?: string }) => {
        calls.push(o);
        const from = o.after ? rows.findIndex((r) => r.id === o.after!.id) + 1 : 0;
        return rows.slice(from, from + o.limit) as never;
      },
    };
    let ticks = 0;
    const timer = setInterval(() => ticks++, 0);
    const seen: string[] = [];
    for await (const page of responsePages(repo, "s", { status: "partial" }, 2)) seen.push(...page.map((r) => r.id));
    clearInterval(timer);
    expect(seen).toEqual(["r5", "r4", "r3", "r2", "r1"]);
    expect(calls).toHaveLength(3);
    expect(calls.every((o) => (o as { status: string }).status === "partial")).toBe(true);
    // No filter: every status.
    calls.length = 0;
    for await (const _ of responsePages(repo, "s")) void _;
    expect((calls[0] as { status: string }).status).toBe("all");
  });
});

const survey = {
  schemaVersion: 1,
  id: "big",
  title: "Big",
  hiddenFields: ["src"],
  pages: [
    {
      id: "p1",
      elements: [
        { id: "team", type: "single-choice", title: "Team", choices: [{ value: "a", label: "A" }, { value: "b", label: "B" }, { value: "c", label: "C" }] },
        { id: "mood", type: "rating", title: "Mood", max: 5 },
        { id: "name", type: "text", title: "Name" },
      ],
    },
    { id: "p2", elements: [{ id: "tags", type: "multiple-choice", title: "Tags", choices: [{ value: "x", label: "X" }, { value: "y", label: "Y" }] }] },
  ],
};

function setup(survey: unknown, options: Record<string, unknown> = {}) {
  const db = createSqliteDb(":memory:");
  const repository = drizzleRepository(db);
  const app = createApp({ repository, authorize: openAccess, ...options } as never);
  const send = (method: string, path: string, body?: unknown) =>
    app.request(`http://k.test${path}`, { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), headers: { "content-type": "application/json" } });
  return { db, repository, send, ready: send("POST", "/surveys", survey) };
}

/** Numbers equal within a relative 1e-9 (the server adds newest first, the oracle oldest first), everything else exactly. */
function close(actual: unknown, expected: unknown, path = "$"): void {
  if (typeof expected === "number" && typeof actual === "number") {
    expect(Math.abs(actual - expected) <= 1e-9 * Math.max(1, Math.abs(expected)), `${path}: ${actual} vs ${expected}`).toBe(true);
  } else if (Array.isArray(expected)) {
    expect(Array.isArray(actual), path).toBe(true);
    expect((actual as unknown[]).length, path).toBe(expected.length);
    expected.forEach((e, i) => close((actual as unknown[])[i], e, `${path}[${i}]`));
  } else if (expected && typeof expected === "object") {
    expect(Object.keys(actual as object).sort(), path).toEqual(Object.keys(expected).sort());
    for (const [k, v] of Object.entries(expected)) close((actual as Record<string, unknown>)[k], v, `${path}.${k}`);
  } else expect(actual, path).toEqual(expected);
}

const srcOf = (r: SurveyResponse) => (r.meta?.hidden as { src?: string } | undefined)?.src;

describe("GET /summary on many responses (step 4.6e)", () => {
  it("equals the array functions over 1,201 responses, read in three pages", async () => {
    const { repository, send, ready } = setup(survey);
    expect((await ready).status).toBe(201);
    for (let i = 0; i < 1201; i++) {
      const partial = i % 7 === 0;
      await repository.saveResponse(
        "big",
        { answers: { team: "abc"[i % 3], mood: (i % 5) + 1, ...(partial ? {} : { name: `Person ${i}`, tags: i % 2 ? ["x"] : ["x", "y"] }) }, status: partial ? "partial" : "complete", meta: { hidden: { src: i % 4 ? "mail" : "ad" } } } as never,
        {},
      );
    }
    const stored = (await repository.loadSurvey("big"))!;
    const oldestFirst = [...(await repository.listResponsesPage("big", { limit: 5000, offset: 0, status: "all" }))].reverse();
    const read = vi.spyOn(repository, "listResponsesPage");
    for (const [query, wanted] of [
      ["", oldestFirst.filter((r) => r.status !== "partial")],
      ["?status=all", oldestFirst],
      ["?status=partial", oldestFirst.filter((r) => r.status === "partial")],
      ["?hidden=src:ad", oldestFirst.filter((r) => srcOf(r) === "ad" && r.status !== "partial")],
    ] as const) {
      read.mockClear();
      const body = await (await send("GET", `/surveys/big/summary${query}`)).json();
      // The completion figures count every status (of the filter's hidden values), the questions only the wanted ones.
      const everyone = query.startsWith("?hidden") ? oldestFirst.filter((r) => srcOf(r) === "ad") : oldestFirst;
      close(
        body,
        JSON.parse(
          JSON.stringify({
            total: wanted.length,
            questions: summarizeResponses(stored, wanted as never, 5),
            completion: completionStats(stored, everyone as never),
            scores: null,
            flagged: 0,
            hidden: { src: query === "?status=partial" ? ["ad", "mail"] : ["ad", "mail"].filter((v) => query !== "?hidden=src:ad" || v === "ad") },
          }),
        ),
        query || "(default)",
      );
      // Never more than a page at a time: every read asks for at most 500 and none is a whole-table read.
      const limits = read.mock.calls.map(([, o]) => o.limit);
      expect(Math.max(...limits), query).toBeLessThanOrEqual(500);
      expect(limits.filter((l) => l === 500).length, query).toBeGreaterThanOrEqual(1);
    }
  }, 120_000);
});

describe("POST /quality/recompute on many responses (step 4.6e)", () => {
  const quality = {
    schemaVersion: 1,
    id: "qa",
    title: "QA",
    settings: { quality: {} },
    pages: [{ id: "p", elements: [{ id: "name", type: "text", title: "Name" }, { id: "n", type: "text", title: "N" }] }],
  };
  /** 1,201 completed responses an hour apart (so none is a duplicate), then the pairs the test plants. */
  async function seed(n: number) {
    const { db, repository, send, ready, ...rest } = setup(quality, {});
    expect((await ready).status).toBe(201);
    const ids: string[] = [];
    for (let i = 0; i < n; i++) ids.push((await repository.saveResponse("qa", { answers: { name: `Person ${i}`, n: String(i) }, status: "complete", meta: { timings: { p: 30 + (i % 40) } } } as never, {})).id);
    const at = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * 3_600_000).toISOString();
    const set = db.$client.prepare("update responses set created_at = ? where id = ?");
    ids.forEach((id, i) => set.run(at(i), id));
    return { db, repository, send, ids, at, set, ...rest };
  }
  const expectedFlags = async (repository: Awaited<ReturnType<typeof seed>>["repository"]) => {
    const all = await repository.listResponsesPage("qa", { limit: 5000, offset: 0, status: "complete" });
    return qualityReport(quality as never, all);
  };

  it("gives the flags qualityReport gives: duplicates across a page boundary and at the same time", async () => {
    const { db, repository, send, ids, at, set } = await seed(1201);
    // Newest first, the 500th and 501st responses are indexes 701 and 700: the same answers two minutes apart.
    const copy = db.$client.prepare("update responses set answers = ? where id = ?");
    const answers = JSON.stringify({ name: "Twin", n: "twin" });
    copy.run(answers, ids[700]!);
    copy.run(answers, ids[701]!);
    set.run(new Date(Date.parse(at(700)) + 120_000).toISOString(), ids[701]!);
    // Two with the same answers and exactly the same time, far from the others.
    copy.run(JSON.stringify({ name: "Same", n: "same" }), ids[100]!);
    copy.run(JSON.stringify({ name: "Same", n: "same" }), ids[900]!);
    set.run(at(100), ids[900]!);
    const expected = await expectedFlags(repository);
    expect([...expected.values()].filter((r) => r.flags.includes("duplicate")).length).toBeGreaterThanOrEqual(3);
    const read = vi.spyOn(repository, "listResponsesPage");
    const result = await (await send("POST", "/surveys/qa/quality/recompute")).json();
    expect(result).toEqual({ checked: 1201, flagged: [...expected.values()].filter((r) => r.flags.length).length });
    for (const [id, want] of expected) expect((await repository.loadResponse("qa", id))!.response.meta, id).toMatchObject({ quality: want });
    // Two passes of three pages each, no page above 500.
    const limits = read.mock.calls.map(([, o]) => o.limit);
    expect(limits).toEqual([500, 500, 500, 500, 500, 500]);
  }, 120_000);

  it("does not check a response that came in between the two passes", async () => {
    const { repository, send } = await seed(1001);
    const real = repository.listResponsesPage.bind(repository);
    let starts = 0;
    let added = "";
    repository.listResponsesPage = (async (...args: Parameters<typeof real>) => {
      // The second read from the top is pass 2: a response arrives just before it.
      if (!args[1].after && args[1].limit === 500 && ++starts === 2) added = (await repository.saveResponse("qa", { answers: { name: "Late", n: "late" }, status: "complete" } as never, {})).id;
      return real(...args);
    }) as never;
    const result = await (await send("POST", "/surveys/qa/quality/recompute")).json();
    expect(result).toEqual({ checked: 1001, flagged: 0 });
    expect(added).not.toBe("");
    expect((await repository.loadResponse("qa", added))!.response.meta?.quality).toBeUndefined();
  }, 120_000);

  it("falls back to checking in memory, with a warning, when the stored times come out of order", async () => {
    const logged = vi.fn();
    const { repository, ids, db } = await seed(30);
    // A second app on the same repository, with a logger of its own.
    const app = createApp({ repository, authorize: openAccess, logger: { warn: logged, error: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() } as never });
    const twin = JSON.stringify({ name: "Twin", n: "twin" });
    const copy = db.$client.prepare("update responses set answers = ? where id = ?");
    copy.run(twin, ids[3]!);
    copy.run(twin, ids[4]!);
    const real = repository.listResponsesPage.bind(repository);
    // The rows come out as stored, but one is shown with a time later than the one before it.
    repository.listResponsesPage = (async (...args: Parameters<typeof real>) => {
      const page = await real(...args);
      return page.map((r, i) => (i === 1 && !args[1].after ? { ...r, createdAt: new Date(Date.parse(r.createdAt) + 30 * 86_400_000).toISOString() } : r));
    }) as never;
    const result = await (await app.request("http://k.test/surveys/qa/quality/recompute", { method: "POST" })).json();
    // What the in-memory check gives for the rows as they were shown.
    const shown = await repository.listResponsesPage("qa", { limit: 5000, offset: 0, status: "complete" });
    const expected = [...qualityReport(quality as never, shown).values()].filter((r) => r.flags.length).length;
    expect(expected).toBeGreaterThanOrEqual(1);
    expect(result).toEqual({ checked: 30, flagged: expected });
    expect(logged).toHaveBeenCalledTimes(1);
    expect(String(logged.mock.calls[0]![0])).toContain("out of order");
  }, 60_000);

  it("is still answered for a survey with no completed responses", async () => {
    const { send, ready } = setup(quality);
    await ready;
    expect(await (await send("POST", "/surveys/qa/quality/recompute")).json()).toEqual({ checked: 0, flagged: 0 });
  });
});
