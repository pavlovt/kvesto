import { describe, expect, it } from "vitest";
import { createApp, createSqliteDb, drizzleRepository, tokenAuth } from "../src/index.js";

const ADMIN = "admin-key-for-quota-tests";
const survey = {
  schemaVersion: 1,
  id: "panel",
  title: "Panel",
  pages: [
    { id: "p1", elements: [{ id: "age", type: "single-choice", title: "Age", choices: [{ value: "young", label: "Young" }, { value: "old", label: "Old" }] }] },
    { id: "p2", elements: [{ id: "why", type: "text", title: "Why" }] },
    { id: "p3", elements: [{ id: "bye", type: "text", title: "Bye" }] },
  ],
  quotas: [
    { id: "young", name: "Young", when: { question: "age", op: "eq", value: "young" }, limit: 2, action: "end", message: "We have enough young people." },
    { id: "old", name: "Old", when: { question: "age", op: "eq", value: "old" }, limit: 1, action: "skipToPage", page: "p3" },
  ],
};

async function setup() {
  const repository = drizzleRepository(createSqliteDb(":memory:"));
  const app = createApp({ repository, authorize: tokenAuth({ store: repository, adminKeys: [ADMIN] }) });
  const send = (method: string, path: string, body?: unknown, token = "") =>
    app.request(`http://x.test${path}`, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    });
  expect((await send("POST", "/surveys", survey, ADMIN)).status).toBe(201);
  const submit = (age: string, extra: Record<string, unknown> = {}) => send("POST", "/surveys/panel/responses", { answers: { age }, ...extra });
  const progress = async () => ((await (await send("GET", "/surveys/panel/quotas", undefined, ADMIN)).json()) as { items: { id: string; count: number; full: boolean }[] }).items;
  return { send, submit, progress };
}

describe("quotas (M46)", () => {
  it("count completed responses and refuse the one over the limit", async () => {
    const { submit, progress } = await setup();
    expect((await submit("young")).status).toBe(201);
    expect((await submit("young")).status).toBe(201);
    const refused = await submit("young");
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ reason: "full", quota: { id: "young", name: "Young", action: "end" } });
    expect((await progress()).find((q) => q.id === "young")).toMatchObject({ count: 2, full: true });
    expect((await progress()).find((q) => q.id === "old")).toMatchObject({ count: 0, full: false });
  });

  it("cannot be overfilled by responses sent at the same moment", async () => {
    const { submit, progress } = await setup();
    const results = await Promise.all(Array.from({ length: 12 }, () => submit("young")));
    expect(results.filter((r) => r.status === 201)).toHaveLength(2);
    expect(results.filter((r) => r.status === 409)).toHaveLength(10);
    expect((await progress()).find((q) => q.id === "young")!.count).toBe(2);
  });

  it("leave out partial and test responses, and free the place when a response is deleted", async () => {
    const { send, submit, progress } = await setup();
    await send("POST", "/surveys/panel/responses", { answers: { age: "old" }, status: "partial" });
    expect((await send("POST", "/surveys/panel/test-responses", { count: 5 }, ADMIN)).status).toBe(201);
    // A respondent can't claim to be a test to get past a quota: that part of the meta is dropped.
    expect((await submit("old", { meta: { test: true } })).status).toBe(201);
    expect((await submit("old", { meta: { test: true } })).status).toBe(409);
    const kept = (await progress()).find((q) => q.id === "old")!.count;
    expect(kept).toBe(1);
    await send("DELETE", "/surveys/panel/responses/nothing", undefined, ADMIN);
    // (Deleting the response made above, then trying the real flow.)
    const mine = (await (await send("GET", "/surveys/panel/responses?limit=100", undefined, ADMIN)).json()) as { items: { id: string; answers: { age?: string } }[] };
    for (const r of mine.items.filter((r) => r.answers.age === "old")) await send("DELETE", `/surveys/panel/responses/${r.id}`, undefined, ADMIN);
    expect((await progress()).find((q) => q.id === "old")!.count).toBe(0);
    const first = (await (await submit("old")).json()) as { id: string };
    expect((await submit("old")).status).toBe(409);
    expect((await send("DELETE", `/surveys/panel/responses/${first.id}`, undefined, ADMIN)).status).toBe(204);
    expect((await progress()).find((q) => q.id === "old")!.count).toBe(0);
    expect((await submit("old")).status).toBe(201);
  });

  it("count a partial response when it is completed, and refuse it if the quota filled meanwhile", async () => {
    const { send, submit } = await setup();
    const partial = (await (await send("POST", "/surveys/panel/responses", { answers: { age: "old" }, status: "partial" })).json()) as { id: string; resumeToken: string };
    expect((await submit("old")).status).toBe(201);
    const done = await send("PATCH", `/surveys/panel/responses/${partial.id}`, { answers: { age: "old", why: "x" }, status: "complete", token: partial.resumeToken });
    expect(done.status).toBe(409);
    expect(await done.json()).toMatchObject({ quota: { id: "old", action: "skipToPage", page: "p3" } });
  });

  it("tell a respondent which quotas are full, without counts", async () => {
    const { send, submit } = await setup();
    await submit("old");
    const check = async (answers: unknown) => (await (await send("POST", "/surveys/panel/quota-check", { answers })).json()) as { full: unknown[] };
    expect(await check({ age: "old" })).toEqual({ full: [{ id: "old", name: "Old", action: "skipToPage", page: "p3" }] });
    expect(await check({ age: "young" })).toEqual({ full: [] });
    expect(await check({})).toEqual({ full: [] });
    expect((await send("POST", "/surveys/nope/quota-check", { answers: {} })).status).toBe(404);
  });

  it("show progress only to those who may read responses", async () => {
    const { send } = await setup();
    expect([401, 403]).toContain((await send("GET", "/surveys/panel/quotas")).status);
  });
});

describe("quotas on hidden fields and custom functions (B12, M93)", () => {
  const hiddenSurvey = {
    schemaVersion: 1,
    id: "hid",
    title: "Hid",
    hiddenFields: ["source"],
    pages: [{ id: "p1", elements: [{ id: "name", type: "text", title: "Name" }] }],
    quotas: [
      { id: "news", name: "Newsletter", when: { question: "source", op: "eq", value: "newsletter" }, limit: 1, action: "end" },
      { id: "vip", name: "Vip", when: { expr: "isVip({source})" }, limit: 1, action: "end" },
    ],
  };
  async function setupHidden() {
    const repository = drizzleRepository(createSqliteDb(":memory:"));
    const app = createApp({ repository, authorize: tokenAuth({ store: repository, adminKeys: [ADMIN] }), functions: { isVip: (v: unknown) => v === "vip" } });
    const send = (method: string, path: string, body?: unknown, token = "") =>
      app.request(`http://x.test${path}`, {
        method,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      });
    expect((await send("POST", "/surveys", hiddenSurvey, ADMIN)).status).toBe(201);
    return send;
  }

  it("count responses by their hidden values and refuse the one over the limit", async () => {
    const send = await setupHidden();
    const submit = (source: string) => send("POST", "/surveys/hid/responses", { answers: { name: "x" }, meta: { hidden: { source } } });
    expect((await submit("newsletter")).status).toBe(201);
    const refused = await submit("newsletter");
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ quota: { id: "news" } });
    expect((await submit("ads")).status).toBe(201);
  });

  it("check quotas against the hidden values the runner sends", async () => {
    const send = await setupHidden();
    await send("POST", "/surveys/hid/responses", { answers: { name: "x" }, meta: { hidden: { source: "newsletter" } } });
    const check = async (body: unknown) => ((await (await send("POST", "/surveys/hid/quota-check", body)).json()) as { full: { id: string }[] }).full.map((q) => q.id);
    expect(await check({ answers: {}, hidden: { source: "newsletter" } })).toEqual(["news"]);
    expect(await check({ answers: {}, hidden: { source: "ads" } })).toEqual([]);
    expect(await check({ answers: {} })).toEqual([]);
  });
});
