import { describe, expect, it, vi } from "vitest";
import { createApp, createSqliteDb, drizzleRepository, isRespondentRoute, openAccess, tokenAuth, verifyAuditChain } from "../src/index.js";

const survey = { schemaVersion: 1, id: "aud", title: "Audit", pages: [{ id: "p", elements: [{ id: "q", type: "text", title: "Q" }] }] };

function setup(extra: Partial<Parameters<typeof createApp>[0]> = {}) {
  const db = createSqliteDb(":memory:");
  const repository = drizzleRepository(db);
  const app = createApp({ repository, authorize: openAccess, ...extra });
  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(`http://kvesto.test${path}`, { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), headers: { "content-type": "application/json", ...headers } });
  return { app, db, repository, send };
}

describe("audit log", () => {
  it("writes exactly one entry for every admin route, and none for respondent routes", async () => {
    const { app, send, repository } = setup();
    await send("POST", "/surveys", survey);
    const doc = await (await app.request("/openapi.json")).json();
    const fill = (path: string) =>
      path.replace("{id}", "aud").replace("{responseId}", "r1").replace("{fileId}", "f1").replace("{webhookId}", "w1").replace("{tokenId}", "t1").replace("{listId}", "l1").replace("{file}", "page.css");
    const admin: [string, string][] = [];
    for (const [path, ops] of Object.entries(doc.paths as Record<string, Record<string, unknown>>)) {
      for (const method of Object.keys(ops)) {
        const real = fill(path);
        if (!isRespondentRoute(method.toUpperCase(), real)) admin.push([method.toUpperCase(), real]);
      }
    }
    // Every admin route in the OpenAPI document, including the audit routes themselves.
    expect(admin.length).toBeGreaterThan(15);
    const before = (await repository.listAudit({ limit: 1000 })).length;
    for (const [method, path] of admin) {
      await send(method, path, method === "GET" || method === "DELETE" ? undefined : {});
      await app.audit.flush();
      const entries = await repository.listAudit({ after: 0, limit: 1000 });
      const mine = entries.slice(before).filter((e) => e.method === method && e.path === path);
      // A scrape of /metrics that works is not written (a monitor asks every few seconds); a refused one is.
      expect([method, path, mine.length]).toEqual([method, path, path === "/metrics" ? 0 : 1]);
    }
    const total = (await repository.listAudit({ limit: 1000 })).length;
    expect(total - before).toBe(admin.length - 1);
    // Respondent routes write nothing.
    await send("GET", "/surveys/aud");
    await send("POST", "/surveys/aud/responses", { answers: { q: "x" } });
    await app.audit.flush();
    expect((await repository.listAudit({ limit: 1000 })).length).toBe(total);
    expect(await app.audit.verify()).toEqual({ ok: true });
  });

  it("records the actor, survey, status, address and request id, and calls onAudit", async () => {
    const onAudit = vi.fn();
    const repository = drizzleRepository(createSqliteDb(":memory:"));
    const app = createApp({ repository, authorize: tokenAuth({ store: repository, adminKeys: ["root"] }), audit: { onAudit } });
    await app.request("http://kvesto.test/surveys", { method: "POST", body: JSON.stringify(survey), headers: { "content-type": "application/json", authorization: "Bearer root" } });
    await app.request("http://kvesto.test/surveys/aud/responses", { headers: { authorization: "Bearer nope", "x-request-id": "req-42" } });
    await app.audit.flush();
    const [created, refused] = await repository.listAudit({ limit: 10 });
    expect(created).toMatchObject({ seq: 1, actor: "admin-key", action: "survey:write", surveyId: null, status: 201 });
    expect(refused).toMatchObject({ seq: 2, actor: "unknown", action: "response:read", surveyId: "aud", status: 401, requestId: "req-42" });
    expect(onAudit).toHaveBeenCalledTimes(2);
    expect(onAudit.mock.calls[1]![0]).toMatchObject({ action: "response:read", hash: refused!.hash });
  });

  it("writes the survey id only when it is a valid one (audit S16)", async () => {
    const { app, send, repository } = setup();
    await send("GET", `/surveys/${"a".repeat(300)}/responses`);
    await send("GET", "/surveys/aud%20/responses");
    await send("GET", "/surveys/aud/responses");
    await app.audit.flush();
    const entries = await repository.listAudit({ limit: 10 });
    expect(entries.map((e) => e.surveyId)).toEqual([null, null, "aud"]);
  });

  it("writes a row for a draft read, which is for editors (audit S16)", async () => {
    const { app, send, repository } = setup();
    await send("POST", "/surveys", survey);
    await app.audit.flush();
    const before = (await repository.listAudit({ limit: 100 })).length;
    expect((await send("GET", "/surveys/aud?draft=true")).status).toBe(200);
    await send("GET", "/surveys/aud");
    await app.audit.flush();
    const after = (await repository.listAudit({ limit: 100 })).slice(before);
    expect(after).toEqual([expect.objectContaining({ action: "survey:write", method: "GET", path: "/surveys/aud", surveyId: "aud", status: 200 })]);
  });

  it("filters, pages and exports", async () => {
    const { app, send } = setup();
    await send("POST", "/surveys", survey);
    await send("GET", "/surveys");
    await send("GET", "/surveys/aud/responses");
    await app.audit.flush();
    const byAction = await (await send("GET", "/audit?action=survey:list")).json();
    expect(byAction.items.map((e: { action: string }) => e.action)).toEqual(["survey:list"]);
    const page = await (await send("GET", "/audit?limit=1")).json();
    expect(page.nextAfter).toBe(1);
    const next = await (await send("GET", `/audit?limit=1&after=${page.nextAfter}`)).json();
    expect(next.items[0].seq).toBe(2);
    const csv = await (await send("GET", "/audit.csv?surveyId=aud")).text();
    expect(csv.split("\r\n")[0]).toBe("seq,at,actor,action,method,path,surveyId,status,ip,requestId,hash");
    expect(csv).toContain("response:read");
    expect(csv).not.toContain("survey:list");
  });

  it("sends the audit CSV as a stream, a page at a time (audit G3)", async () => {
    const { app, send } = setup();
    for (let i = 0; i < 1100; i++) await send("GET", "/surveys");
    await app.audit.flush();
    const res = await send("GET", "/audit.csv");
    const reader = res.body!.getReader();
    const chunks: string[] = [];
    for (let r = await reader.read(); !r.done; r = await reader.read()) chunks.push(new TextDecoder().decode(r.value));
    expect(chunks.length).toBeGreaterThan(2);
    const lines = chunks.join("").split("\r\n");
    expect(lines[0]).toBe("seq,at,actor,action,method,path,surveyId,status,ip,requestId,hash");
    expect(lines.length).toBeGreaterThanOrEqual(1100 + 2); // header, the entries, and the empty piece after the last line break
    expect(lines.at(-1)).toBe("");
  });

  it("detects a changed or deleted entry", async () => {
    const { app, db, send } = setup();
    await send("POST", "/surveys", survey);
    await send("GET", "/surveys");
    await send("GET", "/surveys/aud/responses");
    await app.audit.flush();
    expect(await app.audit.verify()).toEqual({ ok: true });
    db.$client.prepare("update audit_log set actor = 'someone-else' where seq = 2").run();
    expect(await app.audit.verify()).toEqual({ ok: false, seq: 2 });
    db.$client.prepare("update audit_log set actor = 'unknown' where seq = 2").run();
    expect(await app.audit.verify()).toEqual({ ok: true });
    db.$client.prepare("delete from audit_log where seq = 2").run();
    expect(await app.audit.verify()).toEqual({ ok: false, seq: 3 });
    expect(verifyAuditChain([])).toEqual({ ok: true });
  });

  it("records a live editing session, not every change", async () => {
    const { app, send, repository } = setup();
    await send("POST", "/surveys", survey);
    await send("POST", "/surveys", { ...survey, id: "other" });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const live = (id: string, n: number) => send("POST", `/surveys/${id}/live`, { clientId: "c", changeId: `${n}`, ops: [{ op: "survey", key: "title", value: `T${n}` }] });
      for (let n = 1; n <= 5; n++) expect((await live("aud", n)).status).toBe(200);
      await live("other", 1);
      // A refused change is always recorded.
      expect((await send("POST", "/surveys/aud/live", { clientId: "c", changeId: "x", ops: [{ op: "survey", key: "id", value: "y" }] })).status).toBe(422);
      vi.setSystemTime(Date.now() + 9 * 60_000);
      await live("aud", 6);
      vi.setSystemTime(Date.now() + 2 * 60_000);
      await live("aud", 7);
      await app.audit.flush();
      const entries = (await repository.listAudit({ limit: 100 })).filter((e) => e.path.endsWith("/live"));
      expect(entries.map((e) => [e.surveyId, e.status])).toEqual([["aud", 200], ["other", 200], ["aud", 422], ["aud", 200]]);
      expect(await app.audit.verify()).toEqual({ ok: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("can be turned off", async () => {
    const { app, send, repository } = setup({ audit: false });
    await send("GET", "/surveys");
    await app.audit.flush();
    expect(await repository.listAudit({ limit: 10 })).toEqual([]);
  });
});
