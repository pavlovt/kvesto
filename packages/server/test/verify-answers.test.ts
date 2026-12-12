import { describe, expect, it, vi } from "vitest";
import { createApp, createSqliteDb, drizzleRepository, openAccess } from "../src/index.js";

const survey = {
  schemaVersion: 1,
  id: "v",
  title: "V",
  pages: [{ id: "p", elements: [{ id: "name", type: "text", title: "Name" }, { id: "code", type: "text", title: "Code" }] }],
};
const json = { "content-type": "application/json" };

describe("verifyAnswers", () => {
  const setup = async (verify: Parameters<typeof createApp>[0]["verifyAnswers"]) => {
    const app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess, verifyAnswers: verify });
    await app.request("/surveys", { method: "POST", body: JSON.stringify(survey), headers: json });
    return app;
  };
  const send = (app: Awaited<ReturnType<typeof setup>>, answers: unknown, status = "complete") =>
    app.request("/surveys/v/responses", { method: "POST", body: JSON.stringify({ answers, status }), headers: json });

  it("refuses a completed response the hook refuses, with the problem at its question", async () => {
    const verify = vi.fn(async (_s, answers: Record<string, unknown>) => (answers.code === "good" ? [] : [{ questionId: "code", message: "Not paid" }]));
    const app = await setup(verify);
    const bad = await send(app, { name: "A", code: "forged" });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ issues: [{ path: ["answers", "code"], message: "Not paid" }] });
    expect((await send(app, { name: "A", code: "good" })).status).toBe(201);
  });

  it("does not check partial responses", async () => {
    const verify = vi.fn(async () => [{ questionId: "code", message: "no" }]);
    const app = await setup(verify);
    expect((await send(app, { name: "A" }, "partial")).status).toBe(201);
    expect(verify).not.toHaveBeenCalled();
  });

  it("takes a list, and commits only when every verifier accepted", async () => {
    const commit = vi.fn(async () => []);
    const ok = { verify: async () => [], commit };
    const no = async () => [{ questionId: "name", message: "No" }];
    const refused = await setup([ok, no]);
    expect((await send(refused, { name: "A" })).status).toBe(400);
    expect(commit).not.toHaveBeenCalled();
    const accepted = await setup([ok, async () => []]);
    expect((await send(accepted, { name: "A" })).status).toBe(201);
    expect(commit).toHaveBeenCalledTimes(1);
    // A commit that loses a race refuses the response.
    const racing = await setup({ verify: async () => [], commit: async () => [{ questionId: "code", message: "Used" }] });
    expect((await send(racing, { name: "A" })).status).toBe(400);
  });
});
