import { describe, expect, it, vi } from "vitest";
import { buildReport } from "@kvesto/core";
import { reportReader } from "../src/routes/reports.js";
import { createApp, createSqliteDb, drizzleRepository, tokenAuth } from "../src/index.js";

const ADMIN = "admin-key-for-report-tests";
const survey = {
  schemaVersion: 1,
  id: "poll",
  title: "Poll",
  settings: { reportMinimum: 3 },
  pages: [
    {
      id: "p",
      elements: [
        { id: "team", type: "single-choice", title: "Team", choices: [{ value: "a", label: "A" }, { value: "b", label: "B" }] },
        { id: "mood", type: "single-choice", title: "Mood", choices: [{ value: "up", label: "Up" }, { value: "down", label: "Down" }] },
        { id: "email", type: "text", inputType: "email", title: "Email", pii: true },
        { id: "why", type: "comment", title: "Why" },
      ],
    },
  ],
};

async function setup() {
  const repository = drizzleRepository(createSqliteDb(":memory:"));
  const app = createApp({ repository, authorize: tokenAuth({ store: repository, adminKeys: [ADMIN] }) });
  const send = (method: string, path: string, body?: unknown, token = ADMIN) =>
    app.request(`http://x.test${path}`, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    });
  expect((await send("POST", "/surveys", survey)).status).toBe(201);
  const answer = (team: string, mood: string, n: number) =>
    Promise.all(Array.from({ length: n }, () => send("POST", "/surveys/poll/responses", { answers: { team, mood, email: "ann@example.com", why: "private words" } }, "")));
  await answer("a", "up", 5);
  await answer("b", "down", 2);
  const make = async (body: Record<string, unknown> = {}) => (await (await send("POST", "/surveys/poll/reports", { name: "Weekly", config: { crossTabs: [{ row: "team", column: "mood" }] }, ...body })).json()) as { id: string; token: string };
  return { send, make };
}

describe("shared reports (M61)", () => {
  it("computes a report once for people who open it together, and for a few seconds after (audit T4)", async () => {
    const repository = drizzleRepository(createSqliteDb(":memory:"));
    const read = vi.spyOn(repository, "listResponsesPage");
    const app = createApp({ repository, authorize: tokenAuth({ store: repository, adminKeys: [ADMIN] }) });
    const send = (method: string, path: string, body?: unknown, token = ADMIN) =>
      app.request(`http://x.test${path}`, { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) } });
    await send("POST", "/surveys", survey);
    for (let i = 0; i < 4; i++) await send("POST", "/surveys/poll/responses", { answers: { team: "a", mood: "up" } }, "");
    const report = await (await send("POST", "/surveys/poll/reports", { name: "Weekly", config: {} })).json();
    read.mockClear();
    const bodies = await Promise.all(Array.from({ length: 5 }, async () => (await send("GET", "/reports/shared", undefined, report.token)).json()));
    expect(bodies.every((b) => JSON.stringify(b) === JSON.stringify(bodies[0]))).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);
    await send("GET", "/reports/shared", undefined, report.token);
    expect(read).toHaveBeenCalledTimes(1);
    // A revoked report is refused at once, whatever was kept.
    await send("DELETE", `/surveys/poll/reports/${report.id}`);
    expect((await send("GET", "/reports/shared", undefined, report.token)).status).toBe(401);
  });

  it("shows numbers behind a token, never answers or personal data, and hides small groups", async () => {
    const { send, make } = await setup();
    const report = await make();
    expect(report.token).toMatch(/^kvr_/);
    const res = await send("GET", "/reports/shared", undefined, report.token);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const text = await res.text();
    expect(text).not.toContain("ann@example.com");
    expect(text).not.toContain("private words");
    const body = JSON.parse(text) as { base: number; minimum: number; questions: { id: string; counts?: { value: string; count: number | null }[] }[]; hiddenQuestions: number };
    expect(body).toMatchObject({ base: 7, minimum: 3, hiddenQuestions: 2 });
    expect(body.questions.map((q) => q.id)).toEqual(["team", "mood"]);
    // 2 people are in team B: under the minimum, so the count is hidden; the 5 is hidden too, since 7 answered minus
    // 5 would give the 2 back (audit S25).
    expect(body.questions[0]!.counts!.map((c) => c.count)).toEqual([null, null]);
  });

  it("returns nothing but the base when the report's filter leaves fewer than the minimum", async () => {
    const { send, make } = await setup();
    const report = await make({ config: { where: { question: "team", op: "eq", value: "b" } } });
    const body = await (await send("GET", "/reports/shared", undefined, report.token)).json();
    expect(body).toMatchObject({ suppressed: true, base: 2, questions: [], crossTabs: [] });
  });

  it("a report can raise the minimum above the survey's", async () => {
    const { send, make } = await setup();
    const report = await make({ minimum: 8 });
    const body = await (await send("GET", "/reports/shared", undefined, report.token)).json();
    expect(body).toMatchObject({ minimum: 8, suppressed: true });
  });

  it("a report token opens only its report", async () => {
    const { send, make } = await setup();
    const { token } = await make();
    for (const [method, path] of [["GET", "/surveys"], ["GET", "/surveys/poll/responses"], ["GET", "/surveys/poll/responses.csv"], ["GET", "/surveys/poll/reports"], ["POST", "/tokens"], ["GET", "/audit"]] as const) {
      expect((await send(method, path, method === "POST" ? {} : undefined, token)).status, `${method} ${path}`).toBe(401);
    }
    // And a normal API token or nothing at all does not open a report either.
    expect((await send("GET", "/reports/shared", undefined, "")).status).toBe(401);
    expect((await send("GET", "/reports/shared", undefined, ADMIN)).status).toBe(401);
    expect((await send("GET", "/reports/shared", undefined, "kvr_aaaaaaaaaaaaaaaa_" + "x".repeat(43))).status).toBe(401);
    expect((await send("GET", "/reports/shared", undefined, token.slice(0, -1) + (token.endsWith("a") ? "b" : "a"))).status).toBe(401);
  });

  it("stops working when revoked or expired, and is listed without its token", async () => {
    const { send, make } = await setup();
    const report = await make();
    const expired = await make({ expiresAt: new Date(Date.now() - 1000).toISOString() });
    expect((await send("GET", "/reports/shared", undefined, expired.token)).status).toBe(401);
    const list = (await (await send("GET", "/surveys/poll/reports")).json()) as { items: Record<string, unknown>[] };
    expect(list.items).toHaveLength(2);
    expect(JSON.stringify(list)).not.toContain(report.token);
    expect(list.items[0]).not.toHaveProperty("hash");
    expect((await send("DELETE", `/surveys/poll/reports/${report.id}`)).status).toBe(204);
    expect((await send("GET", "/reports/shared", undefined, report.token)).status).toBe(401);
    expect((await send("DELETE", `/surveys/poll/reports/${report.id}`)).status).toBe(404);
  });

  it("needs the report action to make one, and checks the questions", async () => {
    const { send } = await setup();
    expect((await send("POST", "/surveys/poll/reports", { name: "x" }, "")).status).toBe(401);
    expect((await send("POST", "/surveys/poll/reports", { name: "x", config: { crossTabs: [{ row: "nope", column: "mood" }] } })).status).toBe(400);
    expect((await send("POST", "/surveys/none/reports", { name: "x" })).status).toBe(404);
  });
});

describe("a shared report keeps only the answers it shows (audit G3, M93)", () => {
  const responses = Array.from({ length: 6 }, (_, i) => ({
    id: `r${i}`,
    surveyId: "poll",
    createdAt: `2026-01-0${i + 1}T00:00:00.000Z`,
    status: i === 5 ? ("partial" as const) : ("complete" as const),
    answers: i === 5 ? { team: "a", why: "only text" } : { team: i % 2 ? "a" : "b", mood: "up", email: "ann@example.com", why: "private words" },
  }));
  const config = { status: "all" as const, funnel: true, crossTabs: [{ row: "team", column: "mood" }] };

  it("drops the answers nobody sees from each response, and builds the same report from what is left", () => {
    const read = reportReader(survey as never, config);
    const kept = responses.map(read);
    expect(Object.keys(kept[0]!.answers).sort()).toEqual(["email", "mood", "team", "why"]);
    expect(kept[0]!.answers.why).toBe(true); // the funnel only needs to know it was answered
    expect(kept.some((r) => JSON.stringify(r).includes("ann@example.com") || JSON.stringify(r).includes("private words"))).toBe(false);
    expect(buildReport(survey as never, kept as never, config, 3)).toEqual(buildReport(survey as never, responses as never, config, 3));
  });

  it("keeps no marker without a funnel, and everything when a filter may read any answer", () => {
    expect(Object.keys(reportReader(survey as never, {})(responses[0]! as never).answers).sort()).toEqual(["mood", "team"]);
    const where = { question: "email", operator: "equals", value: "ann@example.com" };
    expect(reportReader(survey as never, { where } as never)(responses[0]! as never).answers).toEqual(responses[0]!.answers);
  });
});

describe("a shared report leaves out answers that were personal when stored (S7d, M93)", () => {
  const stored = { id: "r0", surveyId: "poll", createdAt: "2026-01-01T00:00:00.000Z", status: "complete" as const, answers: { team: "a", mood: "up", email: "ann@example.com", kids: [{ kidName: "Mia", age: 7 }] } };
  const unmarked = { ...survey, settings: { reportMinimum: 1 }, pages: [{ id: "p", elements: survey.pages[0]!.elements.map(({ pii: _pii, ...rest }) => rest) }] };

  it("reportReader drops the answers at paths the response recorded and the survey no longer marks, also with a filter", () => {
    const response = { ...stored, piiKeys: ["email", "kids/kidName"] } as never;
    for (const config of [{}, { funnel: true }, { where: { question: "email", operator: "equals", value: "ann@example.com" } }] as never[]) {
      const kept = reportReader(unmarked as never, config)(response);
      expect(kept.answers.email, JSON.stringify(config)).toBeUndefined();
      expect(kept.answers.team === undefined || kept.answers.team === "a" || kept.answers.team === true).toBe(true);
      expect(JSON.stringify(kept)).not.toMatch(/ann@example.com|Mia/);
    }
    const where = { where: { question: "team", operator: "equals", value: "a" } } as never;
    expect(reportReader(unmarked as never, where)(response).answers).toEqual({ team: "a", mood: "up", kids: [{ age: 7 }] });
    // Where the survey still marks the answer, it is left to the report as before.
    expect(reportReader(survey as never, where)(response).answers.email).toBe("ann@example.com");
    // A response with no record is not touched.
    expect(reportReader(unmarked as never, where)(stored as never).answers).toEqual(stored.answers);
  });

  it("counts and filters only the responses stored since, for a question that stopped being personal", async () => {
    const { send, make } = await setup();
    expect((await send("PUT", "/surveys/poll", unmarked)).status).toBe(200);
    for (let i = 0; i < 3; i++) await send("POST", "/surveys/poll/responses", { answers: { team: "a", mood: "up", email: "ann@example.com" } }, "");
    const report = await make({ config: { where: { question: "email", op: "eq", value: "ann@example.com" } } });
    const body = await (await send("GET", "/reports/shared", undefined, report.token)).json();
    expect(body).toMatchObject({ base: 3, suppressed: false });
  });
});
