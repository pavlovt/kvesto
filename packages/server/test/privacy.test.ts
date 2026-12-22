import { afterEach, describe, expect, it, vi } from "vitest";
import { unregisterQuestionType } from "@kvesto/core";
import { createApp, createSqliteDb, drizzleRepository, openAccess, type Authorize } from "../src/index.js";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);

const survey = (settings: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  id: "gdpr",
  title: "Privacy",
  settings,
  hiddenFields: ["campaign", "email"],
  pages: [
    {
      id: "p",
      elements: [
        { id: "name", type: "text", title: "Name", pii: true },
        { id: "rating", type: "rating", title: "Rating", min: 1, max: 5 },
        { id: "photo", type: "file", title: "Photo", accept: ["image/*"] },
        { id: "agree", type: "boolean", title: "I agree to the privacy policy", consent: true },
      ],
    },
  ],
});

function setup(settings: Record<string, unknown> = {}, authorize: Authorize = openAccess, extra: Record<string, unknown> = {}) {
  const db = createSqliteDb(":memory:");
  const fetch = vi.fn(async () => new Response("ok"));
  const app = createApp({
    repository: drizzleRepository(db),
    authorize,
    webhooks: { fetch: fetch as unknown as typeof globalThis.fetch, retryDelays: [0], outbound: { resolve: async () => ["93.184.216.34"] } },
    ...extra,
  });
  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(`http://kvesto.test${path}`, { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), headers: { "content-type": "application/json", ...headers } });
  const answer = (answers: Record<string, unknown>, meta?: Record<string, unknown>) => send("POST", "/surveys/gdpr/responses", { answers, ...(meta ? { meta } : {}) });
  const upload = async () => {
    const form = new FormData();
    form.set("questionId", "photo");
    form.set("file", new File([PNG], "me.png", { type: "image/png" }));
    return (await app.request("http://kvesto.test/surveys/gdpr/files", { method: "POST", body: form })).json();
  };
  return { app, db, fetch, send, answer, upload, ready: send("POST", "/surveys", survey(settings)) };
}

/** Everything allowed except reading `pii` answers. */
const noPii: Authorize = (_c, r) => r.action !== "response:read-pii";

afterEach(() => vi.useRealTimers());

describe("consent", () => {
  it("refuses a response until the consent box is ticked, then records the text and the time", async () => {
    const { answer, ready } = setup();
    await ready;
    const no = await answer({ name: "Ana", agree: false });
    expect(no.status).toBe(400);
    expect(JSON.stringify(await no.json())).toContain("Please agree to continue.");
    expect((await answer({ name: "Ana" })).status).toBe(400);
    const yes = await answer({ name: "Ana", agree: true }, { consent: { agree: { text: "forged", at: "1999-01-01" } } });
    expect(yes.status).toBe(201);
    const { meta } = await yes.json();
    expect(meta.consent.agree.text).toBe("I agree to the privacy policy");
    expect(Date.now() - Date.parse(meta.consent.agree.at)).toBeLessThan(5_000);
  });
});

describe("anonymous surveys", () => {
  it("store no respondent id, identifying hidden fields or client meta", async () => {
    const { app, db, ready, send } = createAppForAnonymous();
    await ready;
    const res = await send(
      "POST",
      "/surveys/gdpr/responses",
      { answers: { rating: 4, agree: true }, meta: { hidden: { campaign: "spring", email: "ana@example.com" }, userAgent: "Firefox", ip: "1.2.3.4" } },
      { "user-agent": "Firefox/140", "x-forwarded-for": "1.2.3.4", "x-user": "ana@example.com" },
    );
    expect(res.status).toBe(201);
    const rows = db.$client.prepare("select * from responses").all();
    const raw = JSON.stringify(rows);
    for (const secret of ["ana@example.com", "Firefox", "1.2.3.4"]) expect(raw).not.toContain(secret);
    expect(raw).toContain("spring");
    void app;
  });

  function createAppForAnonymous() {
    const s = setup({ anonymous: true, anonymousHidden: ["campaign"] }, openAccess, { identifyRespondent: (c: { req: { header: (n: string) => string | undefined } }) => c.req.header("x-user") ?? null });
    return s;
  }
});

describe("masking pii answers", () => {
  it("masks them in lists, exports and webhooks without response:read-pii", async () => {
    const { app, fetch, send, answer, ready } = setup({}, noPii);
    await ready;
    await send("POST", "/surveys/gdpr/webhooks", { url: "https://hooks.test/h" });
    await answer({ name: "Ana Petrova", rating: 5, agree: true });
    const list = await (await send("GET", "/surveys/gdpr/responses")).json();
    expect(list.items[0].answers).toMatchObject({ name: "[redacted]", rating: 5 });
    const csv = await (await send("GET", "/surveys/gdpr/responses.csv")).text();
    expect(csv).not.toContain("Ana Petrova");
    expect(csv).toContain("[redacted]");
    await new Promise((r) => setTimeout(r, 10));
    await app.webhooks.flush();
    const body = String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body);
    expect(body).not.toContain("Ana Petrova");
    expect(body).toContain("[redacted]");
    app.webhooks.stop();
  });

  it("refuses an ?answer= filter on a pii question (or its other text) without response:read-pii, so it can't be used to guess", async () => {
    const { send, answer, ready } = setup({}, noPii);
    await ready;
    await answer({ name: "Ana Petrova", rating: 5, agree: true });
    for (const path of ["/surveys/gdpr/responses", "/surveys/gdpr/responses.csv"]) {
      expect((await send("GET", `${path}?answer=name:Ana%20Petrova`)).status).toBe(403);
      expect((await send("GET", `${path}?answer=rating:5&answer=name:x`)).status).toBe(403);
      expect((await send("GET", `${path}?answer=rating:5`)).status).toBe(200);
    }
    // An "other" text can't be filtered on at all (the name is not a question id), so it tells nothing either.
    expect((await (await send("GET", "/surveys/gdpr/responses?answer=name.other:nobody")).json()).total).toBe(1);
    const allowed = setup();
    await allowed.ready;
    await allowed.answer({ name: "Ana Petrova", agree: true });
    expect((await (await allowed.send("GET", "/surveys/gdpr/responses?answer=name:Ana%20Petrova")).json()).total).toBe(1);
  });

  it("shows them to a caller that may read them", async () => {
    const { send, answer, ready } = setup();
    await ready;
    await answer({ name: "Ana Petrova", agree: true });
    const list = await (await send("GET", "/surveys/gdpr/responses")).json();
    expect(list.items[0].answers.name).toBe("Ana Petrova");
  });
});

describe("releasing a quiz score", () => {
  const quizSurvey = {
    ...survey({ quiz: { passMark: 0.5, releaseScores: "manual" } }),
    pages: [{ id: "p", elements: [{ id: "name", type: "text", title: "Name", pii: true }, { id: "q1", type: "single-choice", title: "Q1", choices: [{ value: "a", label: "A" }], correctAnswer: "a" }] }],
  };
  const release = async (authorize: Authorize) => {
    const { send, answer, ready } = setup({}, authorize);
    await ready;
    await send("PUT", "/surveys/gdpr", quizSurvey);
    const saved = await (await answer({ name: "Ana Petrova", q1: "a" })).json();
    const res = await send("POST", `/surveys/gdpr/responses/${saved.id}/release`);
    expect(res.status).toBe(200);
    return res.json();
  };

  it("masks pii answers for a caller without response:read-pii", async () => {
    const body = await release(noPii);
    expect(body.meta.quiz.released).toBe(true);
    expect(body.answers.name).toBe("[redacted]");
  });

  it("returns them in the clear to a caller that may read them", async () => {
    const body = await release(openAccess);
    expect(body.answers.name).toBe("Ana Petrova");
  });
});

describe("deleting responses", () => {
  it("deletes a response and its files (response:delete)", async () => {
    const seen: string[] = [];
    const { app, send, answer, upload, ready } = setup({}, (_c, r) => (seen.push(r.action), true));
    await ready;
    const file = await upload();
    const saved = await (await answer({ name: "Ana", agree: true, photo: [file] })).json();
    expect((await app.request(file.url)).status).toBe(200);
    expect((await send("DELETE", `/surveys/gdpr/responses/${saved.id}`)).status).toBe(204);
    expect(seen).toContain("response:delete");
    expect((await app.request(file.url)).status).toBe(404);
    expect((await send("DELETE", `/surveys/gdpr/responses/${saved.id}`)).status).toBe(404);
  });

  it("lets the respondent download and delete their own response with its token", async () => {
    const { send, answer, ready } = setup();
    await ready;
    const saved = await (await answer({ name: "Ana", agree: true })).json();
    expect(saved.resumeToken).toMatch(new RegExp(`^${saved.id}\\.`));
    expect((await send("POST", `/surveys/gdpr/responses/${saved.id}/mine`, { token: `${saved.id}.wrong` })).status).toBe(403);
    const mine = await send("POST", `/surveys/gdpr/responses/${saved.id}/mine`, { token: saved.resumeToken });
    expect(mine.status).toBe(200);
    expect((await mine.json()).answers.name).toBe("Ana");
    expect((await send("POST", `/surveys/gdpr/responses/${saved.id}/forget`, { token: saved.resumeToken })).status).toBe(204);
    expect((await send("POST", `/surveys/gdpr/responses/${saved.id}/mine`, { token: saved.resumeToken })).status).toBe(404);
  });

  it("purges responses older than retentionDays, with their files", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { app, send, answer, upload, ready } = setup({ retentionDays: 30 });
    await ready;
    const file = await upload();
    await answer({ name: "Old", agree: true, photo: [file] });
    vi.setSystemTime(Date.now() + 20 * 86_400_000);
    await answer({ name: "Newer", agree: true });
    vi.setSystemTime(Date.now() + 15 * 86_400_000);
    expect(await app.privacy.purge()).toBe(1);
    const list = await (await send("GET", "/surveys/gdpr/responses")).json();
    expect(list.items.map((r: { answers: { name: string } }) => r.answers.name)).toEqual(["Newer"]);
    expect((await app.request(file.url)).status).toBe(404);
  });
});

describe("what names a file comes from the survey, and a file another response mentions stays (M93)", () => {
  const attack = (settings: Record<string, unknown> = {}) => ({
    schemaVersion: 1,
    id: "att",
    title: "Files",
    settings,
    pages: [
      {
        id: "p",
        elements: [
          { id: "shot", type: "file", title: "Shot", accept: ["image/*"] },
          {
            id: "links",
            type: "panel",
            repeat: {},
            elements: [
              { id: "url", type: "text", title: "Url" },
              { id: "proof", type: "file", title: "Proof", accept: ["image/*"], maxFiles: 2 },
            ],
          },
          { id: "geo", type: "x-geo", title: "Where" },
        ],
      },
    ],
  });
  const png16 = () => {
    const bytes = new Uint8Array(16).fill(1);
    bytes.set(PNG.slice(0, 8));
    return bytes;
  };

  function rig(settings: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
    const app = createApp({
      repository: drizzleRepository(createSqliteDb(":memory:")),
      authorize: openAccess,
      questionTypes: [{ type: "x-geo" as const }],
      ...extra,
    });
    const send = (method: string, path: string, body?: unknown, host = "kvesto.test") =>
      app.request(`http://${host}${path}`, { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), headers: { "content-type": "application/json" } });
    const upload = async (questionId = "shot", host = "kvesto.test") => {
      const form = new FormData();
      form.set("questionId", questionId);
      form.set("file", new File([png16()], "me.png", { type: "image/png" }));
      return (await app.request(`http://${host}/surveys/att/files`, { method: "POST", body: form })).json() as Promise<{ name: string; type: string; size: number; url: string }>;
    };
    const answer = async (answers: Record<string, unknown>, host = "kvesto.test") => {
      const res = await send("POST", "/surveys/att/responses", { answers }, host);
      expect(res.status).toBe(201);
      return (await res.json()) as { id: string; resumeToken: string };
    };
    const served = async (file: { url: string }) => (await app.request(`http://kvesto.test${pathOf(file)}`)).status;
    return { app, send, upload, answer, served, ready: send("POST", "/surveys", attack(settings)) };
  }
  /** `/surveys/S/files/F`, whatever is in front of it (a `publicUrl` can have a path). */
  const pathOf = (file: { url: string }) => /\/surveys\/[^/]+\/files\/[^/?]+/.exec(file.url)![0];

  afterEach(() => unregisterQuestionType("x-geo"));

  /** The victim's file `F`, named by the victim's response, and an attacker's response that names it by `named`. */
  async function victimAndAttacker(named: (path: string) => Record<string, unknown>, settings: Record<string, unknown> = {}) {
    const r = rig(settings);
    await r.ready;
    const file = await r.upload();
    const attacker = await r.answer(named(pathOf(file)));
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 20 * 86_400_000);
    const victim = await r.answer({ shot: [file] });
    return { ...r, file, attacker, victim };
  }

  it("does not delete a file that an attacker's text answer names, on forget, delete or purge", async () => {
    const text = (path: string) => ({ links: [{ url: path }] });
    const forgot = await victimAndAttacker(text);
    expect((await forgot.send("POST", `/surveys/att/responses/${forgot.attacker.id}/forget`, { token: forgot.attacker.resumeToken })).status).toBe(204);
    expect(await forgot.served(forgot.file)).toBe(200);
    const deleted = await victimAndAttacker(text);
    expect((await deleted.send("DELETE", `/surveys/att/responses/${deleted.attacker.id}`)).status).toBe(204);
    expect(await deleted.served(deleted.file)).toBe(200);
    const purged = await victimAndAttacker(text, { retentionDays: 30 });
    vi.setSystemTime(Date.now() + 15 * 86_400_000);
    expect(await purged.app.privacy.purge()).toBe(1);
    expect(await purged.served(purged.file)).toBe(200);
  });

  it("does the same for an absolute URL and for a custom type's answer", async () => {
    for (const named of [
      (path: string) => ({ links: [{ url: `https://other.example${path}` }] }),
      (path: string) => ({ geo: { url: path } }),
      (path: string) => ({ geo: { url: `https://other.example${path}` } }),
    ]) {
      const t = await victimAndAttacker(named);
      expect((await t.send("POST", `/surveys/att/responses/${t.attacker.id}/forget`, { token: t.attacker.resumeToken })).status).toBe(204);
      expect(await t.served(t.file)).toBe(200);
      vi.useRealTimers();
    }
  });

  it("keeps a file that another response names as a file, until that response goes too (S15)", async () => {
    const t = await victimAndAttacker((path) => ({ shot: [{ name: "x.png", type: "image/png", size: 16, url: path }] }));
    // An admin's delete: forgetting also removes the files a response owns, and here the other response named it first,
    // which takes knowing an upload's address before its uploader has sent it (`uploads.test.ts` has the forget case).
    expect((await t.send("DELETE", `/surveys/att/responses/${t.attacker.id}`)).status).toBe(204);
    expect(await t.served(t.file)).toBe(200);
    expect((await t.send("DELETE", `/surveys/att/responses/${t.victim.id}`)).status).toBe(204);
    expect(await t.served(t.file)).toBe(404);
  });

  it("deletes a response's own file on forget whatever host its URL names (an earlier publicUrl)", async () => {
    const r = rig({}, { publicUrl: "https://forms.example.com/kvesto" });
    await r.ready;
    const file = await r.upload();
    const saved = await r.answer({ shot: [{ ...file, url: `http://internal:3000${pathOf(file)}` }] });
    expect(await r.served(file)).toBe(200);
    expect((await r.send("POST", `/surveys/att/responses/${saved.id}/forget`, { token: saved.resumeToken })).status).toBe(204);
    expect(await r.served(file)).toBe(404);
  });

  it("signs, counts and deletes the file of a repeating panel's item", async () => {
    const r = rig({}, { uploads: { signedUrls: { ttlSeconds: 60 }, responseQuota: 20 } });
    await r.ready;
    const [one, two] = [await r.upload("proof"), await r.upload("proof")];
    expect((await r.send("POST", "/surveys/att/responses", { answers: { links: [{ url: "u", proof: [one, two] }] } })).status).toBe(413);
    const saved = await r.answer({ links: [{ url: "u", proof: [one] }] });
    const [stored] = (await (await r.send("GET", "/surveys/att/responses")).json()).items;
    expect(stored.answers.links[0].url).toBe("u");
    expect(stored.answers.links[0].proof[0].url).toMatch(/\?expires=\d+&signature=/);
    expect((await r.send("DELETE", `/surveys/att/responses/${saved.id}`)).status).toBe(204);
    // The upload's URLs are signed, so they are asked for as they are.
    expect((await r.app.request(one.url)).status).toBe(404);
    expect((await r.app.request(two.url)).status).toBe(200);
  });
});

describe("a response remembers which of its answers were personal (S7d, M93)", () => {
  /** Everything allowed, and reading `pii` answers only with the header `x-pii`. */
  const mayRead: Authorize = (c, r) => r.action !== "response:read-pii" || c.req.header("x-pii") === "1";
  const reader = { "x-pii": "1" };
  const unmarked = (settings: Record<string, unknown> = {}) => {
    const base = survey(settings);
    return { ...base, pages: [{ id: "p", elements: base.pages[0]!.elements.map((e) => (e.id === "name" ? { id: "name", type: "text", title: "Name" } : e)) }] };
  };
  type Items = { items: { id: string; answers: Record<string, unknown>; piiKeys?: string[] }[]; total: number };
  const names = (list: Items) => list.items.map((r) => r.answers.name).sort();

  async function rig(settings: Record<string, unknown> = {}) {
    const s = setup(settings, mayRead);
    await s.ready;
    const list = async (query = "", headers: Record<string, string> = {}) => (await (await s.send("GET", `/surveys/gdpr/responses${query}`, undefined, headers)).json()) as Items;
    const put = (body: unknown) => s.send("PUT", "/surveys/gdpr", body);
    return { ...s, list, put };
  }

  it("keeps old answers masked after the mark is removed, in the list, the CSV and the summary; a response stored since is in the clear", async () => {
    const { send, answer, list, put } = await rig();
    await answer({ name: "Ana Petrova", agree: true });
    expect((await put(unmarked())).status).toBe(200);
    expect(names(await list())).toEqual(["[redacted]"]);
    const csv = await (await send("GET", "/surveys/gdpr/responses.csv")).text();
    expect(csv).not.toContain("Ana Petrova");
    expect(csv).toContain("[redacted]");
    const summary = await (await send("GET", "/surveys/gdpr/summary")).text();
    expect(summary).not.toContain("Ana Petrova");
    await answer({ name: "Bo Newer", agree: true });
    expect(names(await list())).toEqual(["Bo Newer", "[redacted]"]);
    // A caller who may read personal answers sees both.
    expect(names(await list("", reader))).toEqual(["Ana Petrova", "Bo Newer"]);
    expect(await (await send("GET", "/surveys/gdpr/responses.csv", undefined, reader)).text()).toContain("Ana Petrova");
  });

  it("does the same for a published survey whose newer version has no mark", async () => {
    const { send, answer, list, put } = await rig();
    expect((await send("POST", "/surveys/gdpr/publish", {})).status).toBe(201);
    await answer({ name: "Ana Petrova", agree: true });
    await put(unmarked());
    expect((await send("POST", "/surveys/gdpr/publish", {})).status).toBe(201);
    expect(names(await list())).toEqual(["[redacted]"]);
    expect(names(await list("", reader))).toEqual(["Ana Petrova"]);
  });

  it("keeps the old key masked when the question is deleted or renamed", async () => {
    const { answer, list, put } = await rig();
    await answer({ name: "Ana Petrova", agree: true });
    const base = survey();
    const without = (elements: unknown[]) => ({ ...base, pages: [{ id: "p", elements }] });
    const [, ...rest] = base.pages[0]!.elements;
    await put(without(rest));
    expect(names(await list())).toEqual(["[redacted]"]);
    await put(without([{ id: "full_name", type: "text", title: "Name" }, ...rest]));
    const [item] = (await list()).items;
    expect(item!.answers).toMatchObject({ name: "[redacted]" });
    expect((await list("", reader)).items[0]!.answers.name).toBe("Ana Petrova");
  });

  it("masks the items of a repeating panel after the panel is removed, and after its id becomes a text question", async () => {
    const { send, answer, list, put } = await rig();
    const base = survey();
    const withPanel = (elements: unknown[]) => ({ ...base, pages: [{ id: "p", elements: [...elements, base.pages[0]!.elements[3]] }] });
    const kidName = { id: "kidName", type: "text", title: "Kid", pii: true };
    await put(withPanel([{ id: "kids", type: "panel", repeat: {}, elements: [kidName, { id: "toy", type: "text", title: "Toy" }] }]));
    await answer({ kids: [{ kidName: "Mia", toy: "car" }, { kidName: "Leo", toy: "ball" }], agree: true });
    const masked = { kids: [{ kidName: "[redacted]", toy: "car" }, { kidName: "[redacted]", toy: "ball" }] };
    expect((await list()).items[0]!.answers).toMatchObject(masked);
    await put(withPanel([]));
    expect((await list()).items[0]!.answers).toMatchObject(masked);
    await put(withPanel([{ id: "kids", type: "text", title: "Kids" }]));
    expect((await list()).items[0]!.answers).toMatchObject(masked);
    expect(await (await send("GET", "/surveys/gdpr/responses.csv")).text()).not.toMatch(/Mia|Leo/);
  });

  it("gives a filter on an answer that was personal no match, whatever the value: no count to learn it from", async () => {
    const { send, answer, list, put } = await rig();
    await answer({ name: "Ana Petrova", agree: true });
    await put(unmarked());
    const query = "?answer=name:Ana%20Petrova";
    expect((await list(query)).total).toBe(0);
    expect((await list(query, reader)).total).toBe(1);
    const csv = await send("GET", `/surveys/gdpr/responses.csv${query}`);
    expect(csv.status).toBe(200);
    expect((await csv.text()).trim().split("\n")).toHaveLength(1);
    const summary = async (headers: Record<string, string> = {}) => (await (await send("GET", `/surveys/gdpr/summary${query}`, undefined, headers)).json()) as { total: number };
    expect((await summary()).total).toBe(0);
    expect((await summary(reader)).total).toBe(1);
    // A response stored since is found.
    await answer({ name: "Ana Petrova", agree: true });
    expect((await list(query)).total).toBe(1);
    expect((await list(query, reader)).total).toBe(2);
  });

  it("keeps the answers masked in the release of a score, the revisions, an edit and the review webhook", async () => {
    const quiz = (marked: boolean) => ({
      ...survey({ quiz: { passMark: 0.5, releaseScores: "manual" }, responseEdits: true }),
      pages: [{ id: "p", elements: [{ id: "name", type: "text", title: "Name", ...(marked ? { pii: true } : {}) }, { id: "q1", type: "single-choice", title: "Q1", choices: [{ value: "a", label: "A" }], correctAnswer: "a" }] }],
    });
    const { app, fetch, send, answer, put } = await rig();
    await put(quiz(true));
    const saved = await (await answer({ name: "Ana Petrova", q1: "a" })).json();
    await put(quiz(false));
    const released = await (await send("POST", `/surveys/gdpr/responses/${saved.id}/release`)).json();
    expect(released.answers.name).toBe("[redacted]");
    const edit = await send("PUT", `/surveys/gdpr/responses/${saved.id}/answers`, { answers: { name: "Ana P.", q1: "a" }, reason: "typo" });
    expect(edit.status).toBe(200);
    expect(JSON.stringify(await edit.json())).not.toMatch(/Ana Petrova|Ana P\./);
    const revisions = await (await send("GET", `/surveys/gdpr/responses/${saved.id}/revisions`)).text();
    expect(revisions).not.toMatch(/Ana Petrova|Ana P\./);
    expect(await (await send("GET", `/surveys/gdpr/responses/${saved.id}/revisions`, undefined, reader)).text()).toContain("Ana Petrova");
    await send("POST", "/surveys/gdpr/webhooks", { url: "https://hooks.test/h", events: ["response.reviewed", "response.updated"] });
    expect((await send("PATCH", `/surveys/gdpr/responses/${saved.id}/review`, { status: "in-review" })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 20));
    await app.webhooks.flush();
    const bodies = fetch.mock.calls.map((call) => String((call as unknown as [string, RequestInit])[1].body));
    expect(bodies.length).toBeGreaterThan(0);
    expect(bodies.join("")).not.toMatch(/Ana Petrova|Ana P\./);
    expect(bodies.join("")).toContain("[redacted]");
    app.webhooks.stop();
  });

  it("keeps the record when the respondent edits an old response under the new survey", async () => {
    const { db, send, answer, list, put } = await rig({ allowEdit: true });
    const saved = await (await answer({ name: "Ana Petrova", agree: true })).json();
    await put(unmarked({ allowEdit: true }));
    const edited = await send("PATCH", `/surveys/gdpr/responses/${saved.id}`, { token: saved.resumeToken, answers: { name: "Ana B", agree: true } });
    expect(edited.status).toBe(200);
    expect(names(await list())).toEqual(["[redacted]"]);
    expect(names(await list("", reader))).toEqual(["Ana B"]);
    expect(JSON.parse((db.$client.prepare("select pii_keys from responses").get() as { pii_keys: string }).pii_keys)).toEqual(["name"]);
  });

  it("masks rows stored before the record existed by every version of their survey, and stamps a never-published survey", async () => {
    const published = await rig();
    await published.send("POST", "/surveys/gdpr/publish", {});
    await published.answer({ name: "Ana Petrova", agree: true });
    await published.put(unmarked());
    await published.send("POST", "/surveys/gdpr/publish", {});
    published.db.$client.exec("update responses set pii_keys = null");
    expect(names(await published.list())).toEqual(["[redacted]"]);
    expect((await published.list("?answer=name:Ana%20Petrova")).total).toBe(0);
    expect((await published.list("?answer=agree:true")).total).toBe(1);

    const draft = await rig();
    await draft.answer({ name: "Ana Petrova", agree: true });
    draft.db.$client.exec("update responses set pii_keys = null");
    await draft.put(unmarked());
    expect((draft.db.$client.prepare("select pii_keys from responses").get() as { pii_keys: string | null }).pii_keys).not.toBeNull();
    expect(names(await draft.list())).toEqual(["[redacted]"]);
    expect((await draft.list("?answer=name:Ana%20Petrova")).total).toBe(0);
  });

  it("guard: a question marked later masks the answers stored before", async () => {
    const { answer, list, put } = await rig();
    await put(unmarked());
    await answer({ name: "Ana Petrova", agree: true });
    expect(names(await list())).toEqual(["Ana Petrova"]);
    await put(survey());
    expect(names(await list())).toEqual(["[redacted]"]);
  });

  it("returns piiKeys, documents it, and ignores one sent with a submission", async () => {
    const { send, answer, list } = await rig();
    const res = await answer({ name: "Ana Petrova", rating: 5, agree: true }, undefined);
    const created = await res.json();
    expect(res.status).toBe(201);
    const sent = await send("POST", "/surveys/gdpr/responses", { answers: { rating: 4, agree: true }, piiKeys: ["rating"] });
    expect(sent.status).toBe(201);
    const { items } = await list();
    const byRating = (n: number) => items.find((r) => r.answers.rating === n)!;
    expect(byRating(5).piiKeys).toEqual(["name"]);
    expect(byRating(4).piiKeys).toEqual(["name"]); // the record is the survey's, not what the client sent
    expect(created.piiKeys).toEqual(["name"]);
    const spec = await (await send("GET", "/openapi.json")).json();
    expect(spec.components.schemas.SurveyResponse.properties.piiKeys).toBeDefined();
  });
});
