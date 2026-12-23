import { describe, expect, it, vi } from "vitest";
import { buildReport } from "@kvesto/core";
import { withoutHistoricPii } from "../src/routes/reports.js";
import { newReportToken } from "../src/reports.js";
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
  return { send, make, repository };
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

  it("returns nothing, not even the size of the group, when the report's filter leaves fewer than the minimum", async () => {
    const { send, make } = await setup();
    const report = await make({ config: { where: { question: "team", op: "eq", value: "b" } } });
    const body = await (await send("GET", "/reports/shared", undefined, report.token)).json();
    expect(body).toMatchObject({ suppressed: true, questions: [], crossTabs: [] });
    expect(body).not.toHaveProperty("base");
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

describe("a shared report counts the pages as they are read (step 4.6, M93)", () => {
  it("equals buildReport over the same responses, with counts near the minimum, a funnel and a cross-tab", async () => {
    const { send, make } = await setup();
    // 5 + 2 complete responses so far; add partial ones and a few more of other answers.
    for (let i = 0; i < 2; i++) await send("POST", "/surveys/poll/responses", { answers: { team: "a" }, status: "partial" }, "");
    for (let i = 0; i < 3; i++) await send("POST", "/surveys/poll/responses", { answers: { team: "b", mood: "up", why: "words" } }, "");
    const all = ((await (await send("GET", "/surveys/poll/responses?status=all&limit=100")).json()) as { items: never[] }).items;
    expect(all.length).toBeGreaterThanOrEqual(12);
    for (const config of [{ status: "all", funnel: true, crossTabs: [{ row: "team", column: "mood" }] }, { crossTabs: [{ row: "team", column: "mood" }] }, { timing: true }, {}] as never[]) {
      const report = await make({ config });
      const body = await (await send("GET", "/reports/shared", undefined, report.token)).json();
      // The API lists newest first, `buildReport` is given them oldest first.
      expect(body, JSON.stringify(config)).toEqual(JSON.parse(JSON.stringify(buildReport(survey as never, [...all].reverse() as never, config, 3))));
    }
  });

  it("reads the responses a page at a time and keeps none", async () => {
    const repository = drizzleRepository(createSqliteDb(":memory:"));
    const app = createApp({ repository, authorize: tokenAuth({ store: repository, adminKeys: [ADMIN] }) });
    const send = (method: string, path: string, body?: unknown, token = ADMIN) =>
      app.request(`http://x.test${path}`, { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) } });
    await send("POST", "/surveys", survey);
    for (let i = 0; i < 1201; i++) await repository.saveResponse("poll", { answers: { team: i % 2 ? "a" : "b", mood: "up" }, status: "complete" } as never, {});
    const report = await (await send("POST", "/surveys/poll/reports", { name: "Big", config: {} })).json();
    const read = vi.spyOn(repository, "listResponsesPage");
    const body = (await (await send("GET", "/reports/shared", undefined, report.token)).json()) as { base: number };
    expect(body.base).toBe(1201);
    expect(read.mock.calls.map(([, o]) => o.limit)).toEqual([500, 500, 500]);
  });
});

describe("a shared report leaves out answers that were personal when stored (S7d, M93)", () => {
  const stored = { id: "r0", surveyId: "poll", createdAt: "2026-01-01T00:00:00.000Z", status: "complete" as const, answers: { team: "a", mood: "up", email: "ann@example.com", kids: [{ kidName: "Mia", age: 7 }] } };
  const unmarked = { ...survey, settings: { reportMinimum: 1 }, pages: [{ id: "p", elements: survey.pages[0]!.elements.map(({ pii: _pii, ...rest }) => rest) }] };

  it("withoutHistoricPii drops the answers at paths the response recorded and the survey no longer marks", () => {
    const response = { ...stored, piiKeys: ["email", "kids/kidName"] } as never;
    const kept = withoutHistoricPii(unmarked as never)(response);
    expect(kept.answers.email).toBeUndefined();
    expect(JSON.stringify(kept)).not.toMatch(/ann@example.com|Mia/);
    expect(withoutHistoricPii(unmarked as never)(response).answers).toEqual({ team: "a", mood: "up", kids: [{ age: 7 }] });
    // Where the survey still marks the answer, it is left to the report as before.
    expect(withoutHistoricPii(survey as never)(response).answers.email).toBe("ann@example.com");
    // A response with no record is not touched.
    expect(withoutHistoricPii(unmarked as never)(stored as never).answers).toEqual(stored.answers);
  });

  it("refuses a filter on a question that stopped being personal, also for a report saved before", async () => {
    const { send, make, repository } = await setup();
    const where = { question: "email", op: "eq", value: "ann@example.com" };
    expect((await send("PUT", "/surveys/poll", unmarked)).status).toBe(200);
    for (let i = 0; i < 3; i++) await send("POST", "/surveys/poll/responses", { answers: { team: "a", mood: "up", email: "ann@example.com" } }, "");
    expect((await send("POST", "/surveys/poll/reports", { name: "R", config: { where } })).status).toBe(400);
    // A report that filters on something else still leaves the recorded answers out.
    const counted = await make({ config: {} });
    expect(await (await send("GET", "/reports/shared", undefined, counted.token)).json()).toMatchObject({ base: 10, suppressed: false });
    // Stored before filters were checked.
    const { id, token, hash } = newReportToken();
    await repository.createReport({ id, surveyId: "poll", name: "Old", config: { where }, minimum: null, expiresAt: null, createdBy: null, createdAt: new Date().toISOString(), revokedAt: null, hash });
    const served = await send("GET", "/reports/shared", undefined, token);
    expect(served.status).toBe(403);
    expect(await served.text()).not.toContain("ann@example.com");
  });
});

describe("a shared report can't filter on personal data", () => {
  const rich = {
    schemaVersion: 1,
    id: "rich",
    title: "Rich",
    settings: { reportMinimum: 1, quality: {} },
    variables: [{ name: "domain", expr: "{email}" }],
    pages: [
      {
        id: "p",
        elements: [
          { id: "team", type: "single-choice", title: "Team", choices: [{ value: "a", label: "A" }] },
          { id: "email", type: "text", inputType: "email", title: "Email", pii: true },
          { id: "source", type: "single-choice", title: "Source", pii: true, choices: [{ value: "x", label: "X" }], other: {} },
          { id: "leak", type: "computed", title: "Leak", expr: "{email}" },
          { id: "kids", type: "panel", repeat: {}, elements: [{ id: "name", type: "text", title: "Name", pii: true }] },
        ],
      },
    ],
  };
  const eq = (question: string) => ({ question, op: "eq", value: "x" });
  const filters = [
    eq("email"),
    { all: [eq("team"), { any: [{ not: eq("email") }] }] },
    { question: "kids", op: "contains", value: "Mia" },
    { expr: "{email} = 'x'" },
    { expr: "{source.other} = 'x'" },
    { expr: "{domain} = 'x'" },
    eq("leak"),
    eq("name"),
  ];

  it("refuses every way of naming it, and a removed question", async () => {
    const { send } = await setup();
    expect((await send("POST", "/surveys", rich)).status).toBe(201);
    const create = async (config: Record<string, unknown>) => (await send("POST", "/surveys/rich/reports", { name: "R", config })).status;
    for (const where of filters) expect(await create({ where }), JSON.stringify(where)).toBe(400);
    expect(await create({ hidden: { email: "x" } })).toBe(400);
    expect(await create({ where: eq("removed") })).toBe(400);
    expect(await create({ where: eq("team") })).toBe(201);
    expect(await create({ excludeFlagged: true })).toBe(201);
  });

  it("refuses leaving out flagged responses when an attention check is on a personal answer", async () => {
    const { send } = await setup();
    const checked = structuredClone(rich);
    Object.assign(checked.pages[0]!.elements[1]!, { attentionCheck: { expected: "x@x.test" } });
    expect((await send("POST", "/surveys", checked)).status).toBe(201);
    expect((await send("POST", "/surveys/rich/reports", { name: "R", config: { excludeFlagged: true } })).status).toBe(400);
  });

  it("shows nothing about a question worked out from a personal one", async () => {
    const { send } = await setup();
    await send("POST", "/surveys", rich);
    await send("POST", "/surveys/rich/responses", { answers: { team: "a", email: "ann@example.com" } }, "");
    const report = await (await send("POST", "/surveys/rich/reports", { name: "R", config: { crossTabs: [{ row: "leak", column: "team" }] } })).json();
    const body = await (await send("GET", "/reports/shared", undefined, report.token)).text();
    expect(body).not.toContain("ann@example.com");
    expect(JSON.parse(body)).toMatchObject({ questions: [{ id: "team" }], crossTabs: [{ row: "leak", column: "team", hidden: true }] });
  });

  it("remembers a mark an earlier published version had", async () => {
    const { send } = await setup();
    await send("POST", "/surveys", rich);
    expect((await send("POST", "/surveys/rich/publish", {})).status).toBeLessThan(300);
    const unmarked = structuredClone(rich);
    delete (unmarked.pages[0]!.elements[1] as { pii?: boolean }).pii;
    await send("PUT", "/surveys/rich", unmarked);
    expect((await send("POST", "/surveys/rich/publish", {})).status).toBeLessThan(300);
    expect((await send("POST", "/surveys/rich/reports", { name: "R", config: { where: eq("email") } })).status).toBe(400);
  });
});

describe("a condition on a personal answer added after the responses", () => {
  it("changes nothing in a shared report", async () => {
    const { send, make } = await setup();
    const report = async () => (await send("GET", "/reports/shared", undefined, (await make({ config: { funnel: true, crossTabs: [{ row: "team", column: "mood" }] } })).token)).text();
    const before = await report();
    const elements = survey.pages[0]!.elements.map((el) => (el.id === "mood" ? { ...el, visibleIf: { question: "email", op: "contains", value: "ann" } } : el));
    // `email` has to come first for `mood` to read it.
    const email = elements.find((el) => el.id === "email")!;
    expect((await send("PUT", "/surveys/poll", { ...survey, pages: [{ id: "p", elements: [email, ...elements.filter((el) => el !== email)] }] })).status).toBe(200);
    const after = JSON.parse(await report()) as { base: number; questions: { id: string }[] };
    const first = JSON.parse(before) as typeof after;
    expect(after.base).toBe(first.base);
    expect(after.questions.map((q) => q.id).sort()).toEqual(first.questions.map((q) => q.id).sort());
  });
});
