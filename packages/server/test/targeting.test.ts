import { describe, expect, it } from "vitest";
import { createApp, createSqliteDb, drizzleRepository, tokenAuth } from "../src/index.js";

const ADMIN = "admin-key-for-targeting-tests";
const survey = (id: string, settings: Record<string, unknown>) => ({
  schemaVersion: 1,
  id,
  title: id,
  pages: [{ id: "p", elements: [{ id: "q", type: "text", title: "Q" }] }],
  settings,
});

async function setup() {
  const repository = drizzleRepository(createSqliteDb(":memory:"));
  const app = createApp({ repository, authorize: tokenAuth({ store: repository, adminKeys: [ADMIN] }) });
  const send = (method: string, path: string, body?: unknown, token = "") =>
    app.request(`http://x.test${path}`, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    });
  const create = async (id: string, settings: Record<string, unknown>) => expect((await send("POST", "/surveys", survey(id, settings), ADMIN)).status).toBe(201);
  const ask = async (body: Record<string, unknown>) => {
    const res = await send("POST", "/targeting", body);
    expect(res.status).toBe(200);
    return ((await res.json()) as { show: string[] }).show;
  };
  return { send, create, ask };
}

describe("in-app targeting (M57)", () => {
  it("names the open surveys whose triggers match, without a token", async () => {
    const { create, ask } = await setup();
    await create("on-event", { targeting: { triggers: [{ type: "event", name: "checkout" }] } });
    await create("on-url", { targeting: { triggers: [{ type: "url", match: "/pricing*" }] } });
    await create("on-segment", { targeting: { triggers: [{ type: "segment", name: "pro" }] } });
    await create("plain", {});
    await create("closed", { closesAt: "2020-01-01T00:00:00Z", targeting: { triggers: [{ type: "event", name: "checkout" }] } });
    const ids = ["on-event", "on-url", "on-segment", "plain", "closed", "missing"];
    expect(await ask({ surveyIds: ids, event: "checkout" })).toEqual(["on-event"]);
    expect(await ask({ surveyIds: ids, url: "https://example.com/pricing" })).toEqual(["on-url"]);
    expect(await ask({ surveyIds: ids, segments: ["pro"] })).toEqual(["on-segment"]);
    expect(await ask({ surveyIds: ids, event: "other" })).toEqual([]);
  });

  it("samples by user, the same way every time, and leaves a sampled survey out without a user", async () => {
    const { create, ask } = await setup();
    await create("some", { targeting: { triggers: [{ type: "event", name: "e" }], sample: 0.3 } });
    const users = Array.from({ length: 200 }, (_, i) => `user-${i}`);
    const picked = [] as string[];
    for (const user of users) if ((await ask({ surveyIds: ["some"], event: "e", user })).length) picked.push(user);
    expect(picked.length).toBeGreaterThan(30);
    expect(picked.length).toBeLessThan(90);
    expect(await ask({ surveyIds: ["some"], event: "e", user: picked[0] })).toEqual(["some"]);
    expect(await ask({ surveyIds: ["some"], event: "e" })).toEqual([]);
  });

  it("refuses a survey with targeting that can never match, and a request that asks for too many", async () => {
    const { send } = await setup();
    const bad = await send("POST", "/surveys", survey("bad", { targeting: { triggers: [] } }), ADMIN);
    expect(bad.status).toBe(400);
    expect((await send("POST", "/targeting", { surveyIds: [] })).status).toBe(400);
    expect((await send("POST", "/targeting", { surveyIds: Array.from({ length: 51 }, (_, i) => `s${i}`) })).status).toBe(400);
  });
});
