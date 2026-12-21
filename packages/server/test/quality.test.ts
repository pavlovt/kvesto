import { describe, expect, it } from "vitest";
import { createApp, createSqliteDb, drizzleRepository, openAccess } from "../src/index.js";

const survey = (settings: unknown) => ({
  schemaVersion: 1,
  id: "qa",
  title: "QA",
  ...(settings ? { settings } : {}),
  pages: [
    {
      id: "p",
      elements: [
        { id: "name", type: "text", title: "Name" },
        { id: "check", type: "single-choice", title: "Pick B", attentionCheck: { expected: "b" }, choices: [{ value: "a", label: "A" }, { value: "b", label: "B" }] },
      ],
    },
  ],
});

function setup() {
  const repository = drizzleRepository(createSqliteDb(":memory:"));
  const app = createApp({ repository, authorize: openAccess });
  const send = (method: string, path: string, body?: unknown) =>
    app.request(`http://k.test${path}`, { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), headers: { "content-type": "application/json" } });
  const submit = async (answers: Record<string, unknown>, seconds?: number, meta: Record<string, unknown> = {}) =>
    (await (await send("POST", "/surveys/qa/responses", { answers, meta: { ...(seconds !== undefined ? { timings: { p: seconds } } : {}), ...meta } })).json()) as { id: string; meta?: { quality?: { flags: string[]; seconds?: number } } };
  return { send, submit, repository };
}

describe("response quality flags (M79)", () => {
  it("stores meta.quality on completed responses of a survey that asks for it, and never blocks one", async () => {
    const { send, submit } = setup();
    await send("POST", "/surveys", survey({ quality: {} }));
    for (const s of [60, 62, 64, 58, 61]) await submit({ name: `Person ${s}`, check: "b" }, s);
    const fast = await submit({ name: "Quick", check: "a" }, 5);
    expect(fast.meta!.quality).toEqual({ flags: ["speeder", "attentionFailed"], seconds: 5 });
    const normal = await submit({ name: "Careful", check: "b" }, 59);
    expect(normal.meta!.quality).toEqual({ flags: [], seconds: 59 });
    // The same answers again soon after: a duplicate, but still stored.
    const again = await submit({ name: "Careful", check: "b" }, 59);
    expect(again.meta!.quality!.flags).toEqual(["duplicate"]);
    expect(again.id).toBeTruthy();
  });

  it("ignores a quality value sent by the client, and does nothing without settings.quality", async () => {
    const { send, submit } = setup();
    await send("POST", "/surveys", survey({ quality: {} }));
    const spoofed = await submit({ name: "A", check: "b" }, 50, { quality: { flags: [] } });
    expect(spoofed.meta!.quality).toEqual({ flags: [], seconds: 50 });
    const flagged = await submit({ name: "B", check: "a" }, 50, { quality: { flags: [] } });
    expect(flagged.meta!.quality!.flags).toEqual(["attentionFailed"]);
    await send("DELETE", "/surveys/qa");
    await send("POST", "/surveys", survey(null));
    const plain = await submit({ name: "C", check: "a" }, 5, { quality: { flags: ["speeder"] } });
    expect(plain.meta).toEqual({ timings: { p: 5 } });
  });

  it("filters the list and the export by flag, and can leave flagged responses out", async () => {
    const { send, submit } = setup();
    await send("POST", "/surveys", survey({ quality: {} }));
    const good = await submit({ name: "Good", check: "b" });
    const bad = await submit({ name: "Bad", check: "a" });
    const ids = async (q: string) => ((await (await send("GET", `/surveys/qa/responses?${q}`)).json()) as { items: { id: string }[] }).items.map((r) => r.id);
    expect(await ids("flag=attentionFailed")).toEqual([bad.id]);
    expect(await ids("unflagged=true")).toEqual([good.id]);
    expect(await ids("")).toHaveLength(2);
    expect((await (await send("GET", "/surveys/qa/responses.csv?unflagged=true")).text()).split("\r\n").filter(Boolean)).toHaveLength(2);
  });

  it("recomputes the flags when the median moves", async () => {
    const { send, submit, repository } = setup();
    await send("POST", "/surveys", survey({ quality: { speederFraction: 0.5 } }));
    // The first responses come before there is a median, so nobody is a speeder yet.
    const early = await submit({ name: "Early", check: "b" }, 20);
    expect(early.meta!.quality!.flags).toEqual([]);
    for (const [i, s] of [100, 110, 120, 105].entries()) await submit({ name: `P${i}`, check: "b" }, s);
    const result = await (await send("POST", "/surveys/qa/quality/recompute")).json();
    expect(result).toEqual({ checked: 5, flagged: 1 });
    const stored = await repository.loadResponse("qa", early.id);
    expect((stored!.response.meta as { quality: { flags: string[] } }).quality.flags).toEqual(["speeder"]);
    await send("DELETE", "/surveys/qa");
    await send("POST", "/surveys", survey(null));
    expect((await send("POST", "/surveys/qa/quality/recompute")).status).toBe(400);
    expect((await send("POST", "/surveys/none/quality/recompute")).status).toBe(404);
  });
});

describe("the quality window (G3, M93)", () => {
  it("reads the recent responses once for submissions close together, and still catches a duplicate", async () => {
    const { send, submit, repository } = setup();
    await send("POST", "/surveys", survey({ quality: {} }));
    const list = repository.listResponsesPage.bind(repository);
    let calls = 0;
    repository.listResponsesPage = (...args: Parameters<typeof list>) => (calls++, list(...args));
    await submit({ name: "A", check: "b" }, 60);
    await submit({ name: "B", check: "b" }, 61);
    const again = await submit({ name: "A", check: "b" }, 60);
    expect(again.meta!.quality!.flags).toEqual(["duplicate"]);
    expect(calls).toBe(1);
  });

  it("reads again after the survey changes or a response is deleted", async () => {
    const { send, submit, repository } = setup();
    await send("POST", "/surveys", survey({ quality: {} }));
    const list = repository.listResponsesPage.bind(repository);
    let calls = 0;
    repository.listResponsesPage = (...args: Parameters<typeof list>) => (calls++, list(...args));
    const first = await submit({ name: "A", check: "b" }, 60);
    await send("DELETE", `/surveys/qa/responses/${first.id}`);
    const second = await submit({ name: "A", check: "b" }, 60);
    expect(second.meta!.quality!.flags).toEqual([]);
    await send("PUT", "/surveys/qa", survey({ quality: { speederFraction: 0.4 } }));
    await submit({ name: "C", check: "b" }, 60);
    expect(calls).toBe(3);
  });
});
