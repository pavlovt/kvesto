import { describe, expect, it, vi } from "vitest";
import type { Survey, SurveyResponse } from "@kvesto/core";
import { createApp, createSqliteDb, drizzleRepository, openAccess, signWebhook } from "@kvesto/server";
import { automation, automationPayload, createRelay, googleSheets, slack, slackMessage, toRecord, verifySignature, type Target } from "../src/index.js";

const survey = {
  schemaVersion: 1,
  id: "fb",
  title: "Feedback",
  pages: [
    {
      id: "p",
      elements: [
        { id: "name", type: "text", title: "Name", pii: true },
        { id: "score", type: "rating", title: "Score" },
        { id: "likes", type: "multiple-choice", title: "What did you like?", choices: [{ value: "food", label: "The <food>" }, { value: "music", label: "Music & dancing" }] },
        { id: "note", type: "comment", title: "Anything else?" },
      ],
    },
  ],
} as unknown as Survey;

const response = (answers: Record<string, unknown>): SurveyResponse =>
  ({ id: "r1", surveyId: "fb", answers, createdAt: "2026-12-01T10:00:00.000Z", status: "complete" }) as unknown as SurveyResponse;

/** A fetch that records requests and answers from `reply`. */
function mockFetch(reply: (url: string, init: RequestInit) => Response = () => new Response("ok")) {
  const calls: { url: string; method: string; body: string; headers: Record<string, string> }[] = [];
  const fetch = vi.fn(async (url: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ url: String(url), method: init.method ?? "GET", body: String(init.body ?? ""), headers: (init.headers ?? {}) as Record<string, string> });
    return reply(String(url), init);
  });
  return { calls, fetch: fetch as unknown as typeof globalThis.fetch };
}

/** A signed request, as Kvesto's dispatcher sends one. */
const delivery = (secret: string, payload: unknown, headers: Record<string, string> = {}) => {
  const body = JSON.stringify(payload);
  return new Request("https://relay.example.com/kvesto", {
    method: "POST",
    body,
    headers: { "content-type": "application/json", "kvesto-signature": signWebhook(secret, body), "kvesto-delivery": "dlv_1", ...headers },
  });
};

describe("verifySignature", () => {
  it("accepts what the server signs and refuses a wrong secret, a changed body, an old or missing signature", async () => {
    const body = JSON.stringify({ event: "response.completed" });
    const header = signWebhook("whsec_a", body);
    expect(await verifySignature("whsec_a", header, body)).toBe(true);
    expect(await verifySignature("whsec_b", header, body)).toBe(false);
    expect(await verifySignature("whsec_a", header, `${body} `)).toBe(false);
    expect(await verifySignature("whsec_a", signWebhook("whsec_a", body, Math.floor(Date.now() / 1000) - 301), body)).toBe(false);
    expect(await verifySignature("whsec_a", header.replace(/v1=.{4}/, "v1=0000"), body)).toBe(false);
    expect(await verifySignature("whsec_a", header.replace(/v1=\w+/, "v1=ab"), body)).toBe(false);
    expect(await verifySignature("whsec_a", null, body)).toBe(false);
    expect(await verifySignature("whsec_a", "nonsense", body)).toBe(false);
  });
});

describe("from a Kvesto server to every target", () => {
  it("sends one completed response on to Slack, Google Sheets and an automation tool, with `pii` still masked", async () => {
    const slackApi = mockFetch();
    const sheetsApi = mockFetch((url, init) => Response.json(init.method === "GET" ? {} : { updates: {} }));
    const zapier = mockFetch();
    let relay: (r: Request) => Promise<Response> = async () => new Response("not ready", { status: 503 });
    const app = createApp({
      repository: drizzleRepository(createSqliteDb(":memory:")),
      authorize: openAccess,
      webhooks: {
        fetch: (async (url: string | URL, init?: RequestInit) => relay(new Request(url, init))) as typeof fetch,
        retryDelays: [0],
        outbound: { resolve: async () => ["93.184.216.34"] },
      },
    });
    const send = (method: string, path: string, body?: unknown) =>
      app.request(`http://kvesto.test${path}`, { method, headers: { "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    expect((await send("POST", "/surveys", survey)).status).toBe(201);
    const hook = await (await send("POST", "/surveys/fb/webhooks", { url: "https://relay.example.com/kvesto" })).json();
    relay = createRelay({
      secret: hook.secret,
      survey,
      targets: [
        slack({ webhookUrl: "https://hooks.slack.com/services/T/B/x", fetch: slackApi.fetch }),
        googleSheets({ spreadsheetId: "sheet-1", accessToken: async () => "ya29.token", fetch: sheetsApi.fetch }),
        automation({ url: "https://hooks.zapier.com/hooks/catch/1/abc", headers: { "x-key": "k" }, fetch: zapier.fetch }),
      ],
    });

    const created = await send("POST", "/surveys/fb/responses", { answers: { name: "Ana Petrova", score: 4, likes: ["food", "music"] } });
    expect(created.status).toBe(201);
    await new Promise((r) => setTimeout(r, 10));
    await app.webhooks.flush();

    const log = await (await send("GET", `/surveys/fb/webhooks/${hook.id}/deliveries`)).json();
    expect(log.items.map((d: { status: string }) => d.status)).toEqual(["succeeded"]);
    const everything = JSON.stringify([slackApi.calls, sheetsApi.calls, zapier.calls]);
    expect(everything).not.toContain("Ana");
    expect(everything).toContain("[redacted]");

    expect(slackApi.calls).toHaveLength(1);
    const message = JSON.parse(slackApi.calls[0]!.body);
    expect(message.text).toBe("New response: Feedback");
    expect(JSON.stringify(message.blocks)).toContain("*What did you like?*\\nThe &lt;food&gt;, Music &amp; dancing");

    expect(sheetsApi.calls.map((c) => `${c.method} ${decodeURIComponent(c.url.replace("https://sheets.googleapis.com/v4/spreadsheets/sheet-1/values/", ""))}`)).toEqual([
      "GET 1:1",
      "PUT 1:1?valueInputOption=RAW",
      "POST A1:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS",
    ]);
    expect(sheetsApi.calls[0]!.headers.authorization).toBe("Bearer ya29.token");
    expect(JSON.parse(sheetsApi.calls[1]!.body).values[0]).toEqual(["id", "submitted", "status", "Name", "Score", "What did you like?", "Anything else?"]);
    const row = JSON.parse(sheetsApi.calls[2]!.body).values[0];
    expect(row.slice(2)).toEqual(["complete", "[redacted]", "4", "The <food>, Music & dancing", ""]);

    const payload = JSON.parse(zapier.calls[0]!.body);
    expect(zapier.calls[0]!.headers["x-key"]).toBe("k");
    expect(payload).toMatchObject({
      event: "response.completed",
      surveyId: "fb",
      surveyTitle: "Feedback",
      status: "complete",
      answers: { name: "[redacted]", score: "4", likes: "The <food>, Music & dancing", note: "" },
      titles: { name: "Name", score: "Score", likes: "What did you like?", note: "Anything else?" },
    });
    expect(payload.deliveryId).toMatch(/.+/);
    app.webhooks.stop();
  });
});

describe("createRelay", () => {
  const recorder = () => {
    const records: unknown[] = [];
    const target: Target = { name: "memory", send: async (r) => void records.push(r) };
    return { records, target };
  };

  it("masks `pii` answers again when the server sent them unmasked", async () => {
    const { records, target } = recorder();
    const relay = createRelay({ secret: "whsec_s", survey: async (id) => (id === "fb" ? survey : undefined), targets: [target] });
    const res = await relay(delivery("whsec_s", { event: "response.completed", surveyId: "fb", response: response({ name: "Ana", score: 5 }) }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sent: ["memory"] });
    expect(JSON.stringify(records)).not.toContain("Ana");
    expect(records[0]).toMatchObject({ deliveryId: "dlv_1", response: { answers: { name: "[redacted]", score: 5 } } });
  });

  it("refuses unsigned, wrongly signed and malformed requests, and a payload for another survey", async () => {
    const { records, target } = recorder();
    const relay = createRelay({ secret: "whsec_s", survey, targets: [target] });
    const payload = { event: "response.completed", surveyId: "fb", response: response({ score: 5 }) };
    expect((await relay(delivery("whsec_other", payload))).status).toBe(401);
    expect((await relay(new Request("https://relay.example.com/kvesto", { method: "POST", body: JSON.stringify(payload) }))).status).toBe(401);
    expect((await relay(new Request("https://relay.example.com/kvesto"))).status).toBe(405);
    expect((await relay(delivery("whsec_s", { hello: "world" }))).status).toBe(400);
    const forged = new Request("https://relay.example.com/kvesto", { method: "POST", body: "{nope", headers: { "kvesto-signature": signWebhook("whsec_s", "{nope") } });
    expect((await relay(forged)).status).toBe(400);
    expect((await relay(delivery("whsec_s", { ...payload, surveyId: "other" }))).status).toBe(400);
    expect(records).toHaveLength(0);
  });

  it("sends a retry only to the targets that have not got the delivery yet, given a seen store", async () => {
    const { records, target } = recorder();
    let up = false;
    const flaky: Target = { name: "flaky", send: async () => (up ? undefined : Promise.reject(new Error("down"))) };
    const payload = { event: "response.completed", surveyId: "fb", response: response({ score: 5 }) };
    const relay = createRelay({ secret: "s", survey, targets: [target, flaky], seen: new Set<string>() });
    const headers = { "kvesto-delivery": "d1" };
    expect((await relay(delivery("s", payload, headers))).status).toBe(502);
    expect(records).toHaveLength(1);
    up = true;
    expect((await relay(delivery("s", payload, headers))).status).toBe(200);
    expect(records).toHaveLength(1); // the first target was not sent the same row again
    const next = { ...payload, response: response({ score: 4 }) };
    expect((await relay(delivery("s", next, { "kvesto-delivery": "d2" }))).status).toBe(200);
    expect(records).toHaveLength(2); // a new delivery goes to everyone
  });

  it("remembers a delivery by the hash of its signed body, not by the unsigned Kvesto-Delivery header", async () => {
    const { records, target } = recorder();
    const payload = { event: "response.completed", surveyId: "fb", response: response({ score: 5 }) };
    const seen = new Set<string>();
    const relay = createRelay({ secret: "s", survey, targets: [target], seen });
    expect((await relay(delivery("s", payload, { "kvesto-delivery": "d1" }))).status).toBe(200);
    // the same signed body with another (unsigned) header value is the same delivery
    expect((await relay(delivery("s", payload, { "kvesto-delivery": "other" }))).status).toBe(200);
    expect(records).toHaveLength(1);
    // and a request with no header at all is remembered too
    const bare = new Request("https://relay.example.com/kvesto", { method: "POST", body: JSON.stringify(payload), headers: { "kvesto-signature": signWebhook("s", JSON.stringify(payload)) } });
    expect((await relay(bare)).status).toBe(200);
    expect(records).toHaveLength(1);
    expect([...seen].every((k) => /^[0-9a-f]{64}:memory$/.test(k))).toBe(true);
  });

  it("refuses a body over maxBodyBytes with 413, by its length header and by its real size", async () => {
    const { records, target } = recorder();
    const payload = { event: "response.completed", surveyId: "fb", response: response({ note: "x".repeat(500) }) };
    const small = createRelay({ secret: "s", targets: [target], maxBodyBytes: 200 });
    expect((await small(delivery("s", payload))).status).toBe(413);
    const lying = delivery("s", payload, { "content-length": "10" });
    expect((await small(lying)).status).toBe(413);
    expect(records).toHaveLength(0);
    const roomy = createRelay({ secret: "s", targets: [target], maxBodyBytes: 100_000 });
    expect((await roomy(delivery("s", payload))).status).toBe(200);
    expect(records).toHaveLength(1);
  });

  it("answers 400, not a crash, to a payload whose response is null", async () => {
    const { records, target } = recorder();
    const relay = createRelay({ secret: "s", survey, targets: [target] });
    expect((await relay(delivery("s", { event: "response.completed", surveyId: "fb", response: null }))).status).toBe(400);
    expect(records).toHaveLength(0);
  });

  it("refuses two targets with the same name, and lets each target be named", async () => {
    const a: Target = { name: "a", send: async () => undefined };
    expect(() => createRelay({ secret: "s", targets: [a, { ...a }] })).toThrow(/duplicate target name "a"/i);
    const f = mockFetch();
    const one = slack({ webhookUrl: "https://hooks.slack.com/1", name: "slack-1", fetch: f.fetch });
    const two = slack({ webhookUrl: "https://hooks.slack.com/2", name: "slack-2", fetch: f.fetch });
    expect([one.name, two.name]).toEqual(["slack-1", "slack-2"]);
    expect(() => createRelay({ secret: "s", targets: [one, two] })).not.toThrow();
    expect(googleSheets({ spreadsheetId: "s", accessToken: "t", name: "sheet-b" }).name).toBe("sheet-b");
    expect(automation({ url: "https://x", name: "zap" }).name).toBe("zap");
    expect(() => createRelay({ secret: "s", targets: [slack({ webhookUrl: "https://hooks.slack.com/1" }), slack({ webhookUrl: "https://hooks.slack.com/2" })] })).toThrow(/duplicate/i);
  });

  it("skips events it wasn't asked for, and answers 502 when a target fails so Kvesto retries", async () => {
    const { records, target } = recorder();
    const broken: Target = { name: "broken", send: async () => Promise.reject(new Error("Slack answered 500: oops")) };
    const payload = { event: "response.updated", surveyId: "fb", response: response({ score: 5 }) };
    const only = createRelay({ secret: "s", events: ["response.completed"], targets: [target] });
    expect(await (await only(delivery("s", payload))).json()).toEqual({ skipped: "response.updated" });
    expect(records).toHaveLength(0);
    const failing = await createRelay({ secret: "s", targets: [target, broken] })(delivery("s", payload));
    expect(failing.status).toBe(502);
    expect(await failing.json()).toEqual({ error: "Sending failed", failed: ["broken: Slack answered 500: oops"] });
    expect(records).toHaveLength(1);
  });
});

describe("records without the survey", () => {
  it("use the answers' keys and raw values", () => {
    const record = toRecord({ event: "response.completed", surveyId: "fb", response: response({ score: 4, likes: ["food", "music"], where: { lat: 1 } }) });
    expect(record.surveyTitle).toBe("fb");
    expect(record.fields).toEqual([
      { key: "id", label: "id", value: "r1" },
      { key: "submitted", label: "submitted", value: "2026-12-01T10:00:00.000Z" },
      { key: "status", label: "status", value: "complete" },
      { key: "score", label: "score", value: "4" },
      { key: "likes", label: "likes", value: "food, music" },
      { key: "where", label: "where", value: '{"lat":1}' },
    ]);
    expect(automationPayload(record).answers).toEqual({ score: "4", likes: "food, music", where: '{"lat":1}' });
  });
});

describe("googleSheets", () => {
  it("fills the sheet's own columns by title, in its order, and adds a column for a new question", async () => {
    const api = mockFetch((url, init) =>
      Response.json(init.method === "GET" ? { values: [["Score", "My notes", "id", "Name", "submitted", "status", "What did you like?"]] } : {}),
    );
    const target = googleSheets({ spreadsheetId: "s/1", sheet: "Ana's tab", accessToken: "t", fetch: api.fetch });
    await target.send(toRecord({ event: "response.completed", surveyId: "fb", response: response({ score: 3, note: "=HYPERLINK(1)" }) }, survey));
    const urls = api.calls.map((c) => decodeURIComponent(c.url));
    expect(urls[0]).toBe("https://sheets.googleapis.com/v4/spreadsheets/s/1/values/'Ana''s tab'!1:1");
    expect(api.calls[0]!.url).toContain("spreadsheets/s%2F1/");
    expect(JSON.parse(api.calls[1]!.body).values[0]).toEqual(["Score", "My notes", "id", "Name", "submitted", "status", "What did you like?", "Anything else?"]);
    expect(JSON.parse(api.calls[2]!.body).values[0]).toEqual(["3", "", "r1", "", "2026-12-01T10:00:00.000Z", "complete", "", "=HYPERLINK(1)"]);
    expect(urls[2]).toContain("valueInputOption=RAW");
  });

  it("writes no header when every column is there, and fails with Google's answer", async () => {
    const header = ["id", "submitted", "status", "Name", "Score", "What did you like?", "Anything else?"];
    const ok = mockFetch((url, init) => Response.json(init.method === "GET" ? { values: [header] } : {}));
    await googleSheets({ spreadsheetId: "s", accessToken: "t", fetch: ok.fetch }).send(toRecord({ event: "response.completed", surveyId: "fb", response: response({ score: 1 }) }, survey));
    expect(ok.calls.map((c) => c.method)).toEqual(["GET", "POST"]);
    const denied = mockFetch(() => new Response('{"error":{"status":"PERMISSION_DENIED"}}', { status: 403 }));
    await expect(googleSheets({ spreadsheetId: "s", accessToken: "t", fetch: denied.fetch }).send(toRecord({ event: "response.completed", surveyId: "fb", response: response({}) }, survey))).rejects.toThrow(
      'Google Sheets answered 403: {"error":{"status":"PERMISSION_DENIED"}}',
    );
  });
});

describe("googleSheets, two deliveries at once", () => {
  it("keeps every new column, however many deliveries read the header together", async () => {
    // A sheet that answers a read and a write after a tick, so that reads of two deliveries would overlap.
    let header: string[] = ["id"];
    const rows: string[][] = [];
    const sheet = vi.fn(async (_url: string | URL | Request, init: RequestInit = {}) => {
      await new Promise((r) => setTimeout(r, 5));
      const body = init.body ? JSON.parse(String(init.body)) : {};
      if (init.method === "PUT") header = body.values[0];
      else if (init.method === "POST") rows.push(body.values[0]);
      return Response.json(init.method === "GET" ? { values: [header] } : {});
    }) as unknown as typeof globalThis.fetch;
    const target = googleSheets({ spreadsheetId: "race", accessToken: "t", fetch: sheet });
    const base = toRecord({ event: "response.completed", surveyId: "fb", response: response({}) }, survey);
    // Each delivery brings a question the sheet has no column for yet.
    const send = (name: string) => target.send({ ...base, fields: [{ key: "id", label: "id", value: name }, { key: name, label: `Question ${name}`, value: `answer ${name}` }] });
    await Promise.all([send("a"), send("b"), send("c")]);
    expect(header).toEqual(["id", "Question a", "Question b", "Question c"]);
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      const name = row[0]!;
      expect(row[header.indexOf(`Question ${name}`)], name).toBe(`answer ${name}`);
    }
  });

  it("goes on with the next delivery when one fails", async () => {
    let reads = 0;
    const api = mockFetch((_url, init) => (init.method === "GET" && ++reads === 1 ? new Response("no", { status: 500 }) : Response.json({ values: [["id", "submitted", "status", "Name", "Score", "What did you like?", "Anything else?"]] })));
    const target = googleSheets({ spreadsheetId: "after-failure", accessToken: "t", fetch: api.fetch });
    const record = toRecord({ event: "response.completed", surveyId: "fb", response: response({ score: 1 }) }, survey);
    const first = target.send(record);
    const second = target.send(record);
    await expect(first).rejects.toThrow("Google Sheets answered 500");
    await expect(second).resolves.toBeUndefined();
  });
});

describe("slack", () => {
  it("splits many answers into sections of ten, leaves out empty ones, and can leave out all of them", async () => {
    const many = {
      ...survey,
      pages: [{ id: "p", elements: Array.from({ length: 23 }, (_, i) => ({ id: `q${i}`, type: "text", title: `Q${i}` })) }],
    } as unknown as Survey;
    const answers = Object.fromEntries(Array.from({ length: 23 }, (_, i) => [`q${i}`, i === 5 ? "" : `a${i}`]));
    const record = toRecord({ event: "response.reviewed", surveyId: "fb", response: response(answers) }, many);
    const message = slackMessage(record);
    expect(message.text).toBe("Response reviewed: Feedback");
    const sections = message.blocks.filter((b) => b.type === "section") as { fields: unknown[] }[];
    expect(sections.map((s) => s.fields.length)).toEqual([10, 10, 2]);
    expect(slackMessage(record, false).blocks.map((b) => b.type)).toEqual(["header", "context"]);
    const api = mockFetch(() => new Response("invalid_payload", { status: 400 }));
    await expect(slack({ webhookUrl: "https://hooks.slack.com/x", fetch: api.fetch }).send(record)).rejects.toThrow("Slack answered 400: invalid_payload");
  });

  it("gives up on a service that never answers", async () => {
    const hang = ((_url: string, init?: RequestInit) =>
      new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)))) as unknown as typeof fetch;
    const record = toRecord({ event: "response.completed", surveyId: "fb", response: response({}) }, survey);
    await expect(slack({ webhookUrl: "https://hooks.slack.com/x", timeoutMs: 20, fetch: hang }).send(record)).rejects.toThrow();
    await expect(automation({ url: "https://hooks.zapier.com/x", timeoutMs: 20, fetch: hang }).send(record)).rejects.toThrow();
    await expect(googleSheets({ spreadsheetId: "s", accessToken: "t", timeoutMs: 20, fetch: hang }).send(record)).rejects.toThrow();
  });
});

describe("outgoing requests", () => {
  it("do not follow redirects (redirect: \"error\")", async () => {
    const seen: (RequestRedirect | undefined)[] = [];
    const f = (async (_url: string, init: RequestInit = {}) => {
      seen.push(init.redirect);
      return new Response(JSON.stringify({ values: [] }));
    }) as unknown as typeof fetch;
    const record = toRecord({ event: "response.completed", surveyId: "fb", response: response({}) }, survey);
    await slack({ webhookUrl: "https://hooks.slack.com/x", fetch: f }).send(record);
    await automation({ url: "https://hooks.zapier.com/x", fetch: f }).send(record);
    await googleSheets({ spreadsheetId: "s", accessToken: "t", fetch: f }).send(record);
    expect(seen.length).toBeGreaterThanOrEqual(5);
    expect(seen.every((r) => r === "error")).toBe(true);
  });
});

describe("answers to questions named like the response's own columns", () => {
  const named = {
    schemaVersion: 1,
    id: "named",
    title: "Named",
    pages: [{ id: "p", elements: ["id", "submitted", "status"].map((id) => ({ id, type: "text", title: `Your ${id}` })) }],
  } as unknown as Survey;
  const payload = {
    event: "response.completed",
    surveyId: "named",
    response: { id: "r1", createdAt: "2026-01-01T10:00:00.000Z", answers: { id: "my id", submitted: "yesterday", status: "Approved" } },
  } as unknown as { event: string; surveyId: string; response: SurveyResponse };

  it("reaches automation tools and Slack, next to the response's id, time and status", () => {
    for (const s of [undefined, named]) {
      const record = toRecord(payload, s);
      const out = automationPayload(record);
      expect(out).toMatchObject({ responseId: "r1", submitted: "2026-01-01T10:00:00.000Z", status: "complete" });
      expect(out.answers).toEqual({ id: "my id", submitted: "yesterday", status: "Approved" });
      expect(out.titles.status).toBe(s ? "Your status" : "status");
      const message = JSON.stringify(slackMessage(record));
      for (const answer of ["my id", "yesterday", "Approved", "Response r1 · 2026-01-01T10:00:00.000Z"]) expect(message).toContain(answer);
    }
  });
});
