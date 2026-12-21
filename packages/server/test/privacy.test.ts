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
    expect((await t.send("POST", `/surveys/att/responses/${t.attacker.id}/forget`, { token: t.attacker.resumeToken })).status).toBe(204);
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
