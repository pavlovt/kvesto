import { describe, expect, it, vi } from "vitest";
import { unregisterQuestionType } from "@kvesto/core";
import { createApp, createSqliteDb, drizzleRepository, openAccess, SurveyFullError } from "../src/index.js";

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

  /** A verifier whose commit uses up the code, as a payment is: the codes in use are in `used`. */
  const oneUse = () => {
    const used = new Set<string>();
    const code = (answers: Record<string, unknown>) => String(answers.code);
    return {
      used,
      verifier: {
        verify: async (_s: unknown, a: Record<string, unknown>) => (used.has(code(a)) ? [{ questionId: "code", message: "Used" }] : []),
        commit: async (_s: unknown, a: Record<string, unknown>) => (used.has(code(a)) ? [{ questionId: "code", message: "Used" }] : (used.add(code(a)), [])),
        release: vi.fn(async (_s: unknown, a: Record<string, unknown>) => void used.delete(code(a))),
      },
    };
  };

  it("gives back what was committed when the response can't be stored", async () => {
    const { used, verifier } = oneUse();
    const repository = drizzleRepository(createSqliteDb(":memory:"));
    const app = createApp({ repository, authorize: openAccess, verifyAnswers: verifier });
    await app.request("/surveys", { method: "POST", body: JSON.stringify(survey), headers: json });
    const save = repository.saveResponse;
    repository.saveResponse = async () => {
      throw new SurveyFullError();
    };
    expect((await send(app, { name: "A", code: "c1" })).status).toBe(409);
    expect(verifier.release).toHaveBeenCalledTimes(1);
    expect(used.size).toBe(0); // the code can still be used
    repository.saveResponse = save;
    expect((await send(app, { name: "A", code: "c1" })).status).toBe(201);
    expect([...used]).toEqual(["c1"]);
    expect(verifier.release).toHaveBeenCalledTimes(1);

    // Completing a draft that can't be stored gives the code back too.
    const draft = (await (await send(app, { name: "B" }, "partial")).json()) as { id: string; resumeToken: string };
    const update = repository.updateResponse;
    repository.updateResponse = async () => {
      throw new Error("database down");
    };
    const complete = () =>
      app.request(`/surveys/v/responses/${draft.id}`, { method: "PATCH", body: JSON.stringify({ token: draft.resumeToken, answers: { name: "B", code: "c2" }, status: "complete" }), headers: json });
    expect((await complete()).status).toBe(500);
    expect([...used]).toEqual(["c1"]);
    repository.updateResponse = update;
    expect((await complete()).status).toBe(200);
    expect([...used]).toEqual(["c1", "c2"]);
  });

  it("passes the stored answers when a completed response is edited (allowEdit), and none for a new one or a draft", async () => {
    const verifier = { verify: vi.fn(async () => []), commit: vi.fn(async () => []), release: vi.fn(async () => {}) };
    const repository = drizzleRepository(createSqliteDb(":memory:"));
    const app = createApp({ repository, authorize: openAccess, verifyAnswers: verifier });
    await app.request("/surveys", { method: "POST", body: JSON.stringify({ ...survey, settings: { allowEdit: true } }), headers: json });
    const first = (await (await send(app, { name: "A", code: "c1" })).json()) as { id: string; resumeToken: string };
    expect(verifier.verify.mock.calls[0]![2]).toBeUndefined();
    expect(verifier.commit.mock.calls[0]![2]).toBeUndefined();
    const edit = () =>
      app.request(`/surveys/v/responses/${first.id}`, { method: "PATCH", body: JSON.stringify({ token: first.resumeToken, answers: { name: "B", code: "c1" }, status: "complete" }), headers: json });
    expect((await edit()).status).toBe(200);
    expect(verifier.verify.mock.calls[1]![2]).toEqual({ name: "A", code: "c1" });
    expect(verifier.commit.mock.calls[1]![2]).toEqual({ name: "A", code: "c1" });
    // An edit that can't be stored gives back with the stored answers too, so the verifier keeps what they hold.
    const update = repository.updateResponse;
    repository.updateResponse = async () => {
      throw new Error("database down");
    };
    expect((await edit()).status).toBe(500);
    expect(verifier.release.mock.calls[0]![2]).toEqual({ name: "B", code: "c1" });
    repository.updateResponse = update;
    // A draft was never committed, so completing it passes nothing.
    const draft = (await (await send(app, { name: "C" }, "partial")).json()) as { id: string; resumeToken: string };
    await app.request(`/surveys/v/responses/${draft.id}`, { method: "PATCH", body: JSON.stringify({ token: draft.resumeToken, answers: { name: "C", code: "c3" }, status: "complete" }), headers: json });
    expect(verifier.commit.mock.calls.at(-1)![2]).toBeUndefined();
  });

  it("gives back what earlier verifiers committed when a later commit refuses", async () => {
    const first = oneUse();
    const app = await setup([first.verifier, { verify: async () => [], commit: async () => [{ questionId: "name", message: "Taken" }] }]);
    expect((await send(app, { name: "A", code: "c1" })).status).toBe(400);
    expect(first.verifier.release).toHaveBeenCalledTimes(1);
    expect(first.used.size).toBe(0);
  });

  it("keeps a required payment or booking required when the time limit ran out, and waives the other required answers", async () => {
    const timed = {
      ...survey,
      id: "t",
      pages: [{
        id: "p",
        timeLimit: 60,
        elements: [
          { id: "name", type: "text", title: "Name", required: true },
          { id: "pay", type: "x-test-pay", title: "Pay", required: true },
          { id: "tip", type: "x-test-pay", title: "Tip" },
        ],
      }],
    };
    const verifier = { verify: vi.fn(async (_s: unknown, answers: Record<string, unknown>) => (["pay", "tip"].filter((k) => k in answers && answers[k] !== "paid").map((questionId) => ({ questionId, message: "Not paid" })))) };
    const app = createApp({
      repository: drizzleRepository(createSqliteDb(":memory:")),
      authorize: openAccess,
      verifyAnswers: verifier,
      questionTypes: [{ type: "x-test-pay", requiredOnTimeout: true }],
    });
    try {
      await app.request("/surveys", { method: "POST", body: JSON.stringify(timed), headers: json });
      const start = (await app.request("/surveys/t")).headers.get("x-kvesto-start");
      const late = (answers: Record<string, unknown>) =>
        app.request("/surveys/t/responses", { method: "POST", body: JSON.stringify({ answers, status: "complete", meta: { timedOut: true, start } }), headers: json });
      vi.useFakeTimers({ now: Date.now() + 61_000, toFake: ["Date"] });
      try {
        const unpaid = await late({ name: "A" });
        expect(unpaid.status).toBe(400);
        expect((await unpaid.json()).issues).toEqual([expect.objectContaining({ path: ["answers", "pay"] })]);
        expect((await late({ name: "A", pay: "forged" })).status).toBe(400);
        // The paid answer is enough: the required name, and the optional tip, may be missing.
        expect((await late({ pay: "paid" })).status).toBe(201);
      } finally {
        vi.useRealTimers();
      }
      // A draft finished after the time-out is held to the same rule.
      const draft = (await (await app.request("/surveys/t/responses", { method: "POST", body: JSON.stringify({ answers: { name: "B" }, status: "partial", meta: { start } }), headers: json })).json()) as { id: string; resumeToken: string };
      const finish = (answers: Record<string, unknown>) =>
        app.request(`/surveys/t/responses/${draft.id}`, { method: "PATCH", body: JSON.stringify({ token: draft.resumeToken, answers, status: "complete", meta: { timedOut: true } }), headers: json });
      vi.useFakeTimers({ now: Date.now() + 61_000, toFake: ["Date"] });
      try {
        expect((await finish({ name: "B" })).status).toBe(400);
        expect((await finish({ pay: "paid" })).status).toBe(200);
      } finally {
        vi.useRealTimers();
      }
    } finally {
      unregisterQuestionType("x-test-pay");
    }
  });
});
