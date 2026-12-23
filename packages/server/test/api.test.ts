import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { purposeKey } from "../src/keys.js";
import { readFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { anyAuthorize, apiKeyAuth, createApp, createSqliteDb, drizzleRepository, oidcLogin, openAccess, tokenAuth, userAuth, type KvestoAction, type Role } from "../src/index.js";
import { liveHub } from "../src/live.js";
import { applyOps, completionStats, liveSync, quizScores, summarizeResponses, unregisterQuestionType, type Survey, type SurveyResponse } from "@kvesto/core";

/** `size` bytes that start with the PNG signature, so the server sees a real PNG. */
const pngBytes = (size: number) => {
  const bytes = new Uint8Array(size).fill(7);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].slice(0, size));
  return bytes;
};

const survey = {
  schemaVersion: 1,
  id: "feedback",
  title: "Product feedback",
  pages: [
    {
      id: "p1",
      elements: [
        { id: "email", type: "text", inputType: "email", title: "Email", required: true },
        { id: "score", type: "rating", title: "Score", min: 0, max: 10 },
      ],
    },
  ],
};

const uploads = {
  schemaVersion: 1,
  id: "uploads",
  title: "Uploads",
  pages: [
    {
      id: "p1",
      elements: [
        { id: "kind", type: "single-choice", title: "Kind", choices: [{ value: "bug", label: "Bug" }, { value: "idea", label: "Idea" }] },
        {
          id: "shot",
          type: "file",
          title: "Screenshot",
          accept: ["image/*"],
          maxSize: 1000,
          visibleIf: { question: "kind", op: "eq", value: "bug" },
          required: true,
        },
        { id: "note", type: "text", title: "Note" },
      ],
    },
  ],
};

let app: ReturnType<typeof createApp>;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    ...(body !== undefined ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}),
  });

beforeEach(() => {
  app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess });
});

describe("surveys", () => {
  it("creates, reads, lists, replaces and deletes a survey", async () => {
    expect((await send("POST", "/surveys", survey)).status).toBe(201);
    expect((await send("POST", "/surveys", survey)).status).toBe(409);

    const got = await send("GET", "/surveys/feedback");
    expect(got.status).toBe(200);
    expect((await got.json()).title).toBe("Product feedback");

    const put = await send("PUT", "/surveys/feedback", { ...survey, title: "Renamed" });
    expect(put.status).toBe(200);

    const list = await (await send("GET", "/surveys")).json();
    expect(list.items).toMatchObject([{ id: "feedback", title: "Renamed", responseCount: 0 }]);

    expect((await send("DELETE", "/surveys/feedback")).status).toBe(204);
    expect((await send("GET", "/surveys/feedback")).status).toBe(404);
    expect((await send("DELETE", "/surveys/feedback")).status).toBe(404);
  });

  it("rejects invalid survey JSON with a list of issues", async () => {
    const res = await send("POST", "/surveys", { ...survey, pages: [] });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(body.issues[0].path).toEqual(["pages"]);
  });

  it("reports a bad field of a question at its own path", async () => {
    const bad = { ...survey, pages: [{ id: "p", elements: [{ id: "q", type: "text", title: "Q", visibleIf: { question: "a", op: "zz", value: 1 } }] }] };
    const res = await send("POST", "/surveys", bad);
    expect(res.status).toBe(400);
    expect((await res.json()).issues.map((i: { path: unknown[] }) => i.path)).toEqual([["pages", 0, "elements", 0, "visibleIf", "op"]]);
  });

  it("rejects a PUT whose body id differs from the path", async () => {
    expect((await send("PUT", "/surveys/other", survey)).status).toBe(400);
  });
});

describe("responses", () => {
  beforeEach(async () => {
    await send("POST", "/surveys", survey);
  });

  it("stores valid responses and lists them with pagination", async () => {
    for (const score of [3, 9]) {
      const res = await send("POST", "/surveys/feedback/responses", { answers: { email: "a@b.co", score } });
      expect(res.status).toBe(201);
      expect((await res.json()).id).toBeTruthy();
    }
    const page = await (await send("GET", "/surveys/feedback/responses?limit=1")).json();
    expect(page.total).toBe(2);
    expect(page.items).toHaveLength(1);

    const list = await (await send("GET", "/surveys")).json();
    expect(list.items[0].responseCount).toBe(2);
  });

  it("validates answers against the survey with the core rules", async () => {
    const res = await send("POST", "/surveys/feedback/responses", { answers: { score: 42, extra: "x" } });
    expect(res.status).toBe(400);
    const { issues } = await res.json();
    expect(issues.map((i: { path: string[] }) => i.path.join("."))).toEqual(
      expect.arrayContaining(["answers.extra", "answers.email", "answers.score"]),
    );
  });

  it("returns 404 for unknown surveys", async () => {
    expect((await send("POST", "/surveys/nope/responses", { answers: {} })).status).toBe(404);
    expect((await send("GET", "/surveys/nope/responses")).status).toBe(404);
  });

  it("stores a submission once for the same idempotency key, even when sent at once", async () => {
    const body = { answers: { email: "a@b.co" }, meta: { idempotencyKey: "retry-key-0001" } };
    const first = await send("POST", "/surveys/feedback/responses", body);
    expect(first.status).toBe(201);
    const again = await send("POST", "/surveys/feedback/responses", body);
    expect(again.status).toBe(200);
    expect((await again.json()).id).toBe((await first.json()).id);
    const both = await Promise.all([1, 2].map(() => send("POST", "/surveys/feedback/responses", { ...body, meta: { idempotencyKey: "retry-key-0002" } })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
    const list = await (await send("GET", "/surveys/feedback/responses")).json();
    expect(list.total).toBe(2);
    // The key is a client detail: it is not kept in the response's meta.
    expect(JSON.stringify(list.items)).not.toContain("retry-key");
  });

  it("answers a retry with the id, status and time only, not the stored answers", async () => {
    const body = { answers: { email: "a@b.co" }, meta: { idempotencyKey: "retry-key-0003" } };
    const first = await (await send("POST", "/surveys/feedback/responses", body)).json();
    const again = await send("POST", "/surveys/feedback/responses", body);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ id: first.id, status: "complete", createdAt: first.createdAt });
  });

  it("refuses a malformed idempotency key", async () => {
    const res = await send("POST", "/surveys/feedback/responses", { answers: { email: "a@b.co" }, meta: { idempotencyKey: "short" } });
    expect(res.status).toBe(400);
  });

  it("deletes responses with their survey", async () => {
    await send("POST", "/surveys/feedback/responses", { answers: { email: "a@b.co" } });
    await send("DELETE", "/surveys/feedback");
    await send("POST", "/surveys", survey);
    expect((await (await send("GET", "/surveys/feedback/responses")).json()).total).toBe(0);
  });
});

describe("conditional logic in responses", () => {
  beforeEach(async () => {
    await send("POST", "/surveys", uploads);
  });

  it("requires visible questions and drops answers to hidden ones", async () => {
    const bug = await send("POST", "/surveys/uploads/responses", { answers: { kind: "bug" } });
    expect(bug.status).toBe(400);
    expect((await bug.json()).issues[0].path).toEqual(["answers", "shot"]);

    const idea = await send("POST", "/surveys/uploads/responses", {
      answers: { kind: "idea", shot: [{ name: "x.png", type: "image/png", size: 1, url: "u" }], note: "hi" },
    });
    expect(idea.status).toBe(201);
    expect((await idea.json()).answers).toEqual({ kind: "idea", note: "hi" });
  });

  it("rejects surveys whose conditions point forward", async () => {
    const bad = structuredClone(uploads) as any;
    bad.id = "bad";
    bad.pages[0].elements[0].visibleIf = { question: "note", op: "notEmpty" };
    const res = await send("POST", "/surveys", bad);
    expect(res.status).toBe(400);
    expect((await res.json()).issues[0].message).toMatch(/earlier question/);
  });
});

describe("files", () => {
  const upload = (questionId: string, file: File, surveyId = "uploads") => {
    const form = new FormData();
    form.set("questionId", questionId);
    form.set("file", file);
    return app.request(`http://kvesto.test/surveys/${surveyId}/files`, { method: "POST", body: form });
  };
  const png = (size = 10, name = "shot.png") => new File([pngBytes(size)], name, { type: "image/png" });

  beforeEach(async () => {
    await send("POST", "/surveys", uploads);
  });

  it("stores a file, returns its answer entry and serves it back", async () => {
    const res = await upload("shot", png());
    expect(res.status).toBe(201);
    const entry = await res.json();
    expect(entry).toMatchObject({ name: "shot.png", type: "image/png", size: 10 });
    expect(entry.url).toMatch(/^http:\/\/kvesto\.test\/surveys\/uploads\/files\/[\w-]+$/);

    const got = await app.request(entry.url);
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("image/png");
    expect(got.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(pngBytes(10));

    const saved = await send("POST", "/surveys/uploads/responses", { answers: { kind: "bug", shot: [entry] } });
    expect(saved.status).toBe(201);
  });

  it("accepts an uploaded file inside an item of a repeating panel", async () => {
    const docs = {
      schemaVersion: 1,
      id: "docs",
      title: "Docs",
      pages: [{ id: "p", elements: [{ id: "docs", type: "panel", repeat: { min: 1 }, elements: [{ id: "scan", type: "file", title: "Scan", accept: ["image/png"] }] }] }],
    };
    expect((await send("POST", "/surveys", docs)).status).toBe(201);
    const res = await upload("scan", png(), "docs");
    expect(res.status).toBe(201);
    const entry = await res.json();
    const saved = await send("POST", "/surveys/docs/responses", { answers: { docs: [{ scan: [entry] }] } });
    expect(saved.status).toBe(201);
    expect((await saved.json()).answers).toEqual({ docs: [{ scan: [entry] }] });
    const malformed = await send("POST", "/surveys/docs/responses", { answers: { docs: [{ scan: [{ url: entry.url }] }] } });
    expect(malformed.status).toBe(400);
  });

  it("serves risky types as downloads", async () => {
    const html = { ...uploads, id: "any", pages: [{ id: "p", elements: [{ id: "f", type: "file", title: "F" }] }] };
    await send("POST", "/surveys", html);
    const entry = await (await upload("f", new File(["<script>"], "x.html", { type: "text/html" }), "any")).json();
    const got = await app.request(entry.url);
    expect(got.headers.get("content-disposition")).toMatch(/^attachment/);
  });

  it("enforces the question's type and size rules", async () => {
    const wrongType = await upload("shot", new File(["x"], "a.txt", { type: "text/plain" }));
    expect(wrongType.status).toBe(400);
    expect((await wrongType.json()).error).toMatch(/not an accepted/);
    const tooBig = await upload("shot", png(2000));
    expect(tooBig.status).toBe(400);
    expect((await tooBig.json()).error).toMatch(/larger than/);
    expect((await upload("note", png())).status).toBe(400);
    expect((await upload("shot", png(), "nope")).status).toBe(404);
  });

  it("enforces the server-wide limit", async () => {
    app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), maxFileSize: 100 });
    const any = { ...uploads, id: "any", pages: [{ id: "p", elements: [{ id: "f", type: "file", title: "F" }] }] };
    await send("POST", "/surveys", any);
    expect((await upload("f", png(500), "any")).status).toBe(413);
    expect((await upload("f", png(50), "any")).status).toBe(201);
  });

  it("returns 404 for unknown files and deletes files with their survey", async () => {
    expect((await send("GET", "/surveys/uploads/files/nope")).status).toBe(404);
    const entry = await (await upload("shot", png())).json();
    await send("DELETE", "/surveys/uploads");
    await send("POST", "/surveys", uploads);
    expect((await app.request(entry.url)).status).toBe(404);
  });
});

describe("panels", () => {
  it("stores surveys with panels and validates answers inside visible panels", async () => {
    const grouped = {
      schemaVersion: 1,
      id: "grouped",
      title: "Grouped",
      pages: [
        {
          id: "p1",
          elements: [
            { id: "pet", type: "boolean", title: "Pet?" },
            {
              id: "about",
              type: "panel",
              title: "About the pet",
              visibleIf: { question: "pet", op: "eq", value: true },
              elements: [{ id: "name", type: "text", title: "Name", required: true }],
            },
          ],
        },
      ],
    };
    expect((await send("POST", "/surveys", grouped)).status).toBe(201);
    expect(await (await send("GET", "/surveys/grouped")).json()).toEqual(grouped);
    expect((await send("POST", "/surveys/grouped/responses", { answers: { pet: true } })).status).toBe(400);
    const ok = await send("POST", "/surveys/grouped/responses", { answers: { pet: false, name: "ignored" } });
    expect(ok.status).toBe(201);
    expect((await ok.json()).answers).toEqual({ pet: false });
    const doc = await (await send("GET", "/openapi.json")).json();
    expect(doc.components.schemas.Panel).toBeDefined();
  });
});

describe("end screens", () => {
  const withRedirect = (url: string, hosts?: string[]) => ({
    schemaVersion: 1,
    id: "ends",
    title: "Ends",
    ...(hosts ? { settings: { redirectHosts: hosts } } : {}),
    pages: [{ id: "p", elements: [{ id: "q", type: "text", title: "Q" }] }],
    endScreens: [{ id: "done", title: "Done", redirect: { url } }],
  });

  it("only stores a redirect to a host the survey lists", async () => {
    const refused = await send("POST", "/surveys", withRedirect("https://evil.test/x?a={q}", ["example.com"]));
    expect(refused.status).toBe(400);
    expect(JSON.stringify(await refused.json())).toMatch(/redirectHosts/);
    expect((await send("POST", "/surveys", withRedirect("https://example.com/x?a={q}"))).status).toBe(400);
    expect((await send("POST", "/surveys", withRedirect("https://example.com/x?a={q}", ["example.com"]))).status).toBe(201);
  });
});

describe("A/B groups", () => {
  const ab = {
    schemaVersion: 1,
    id: "ab",
    title: "AB",
    pages: [
      { id: "a", randomGroup: "offer", elements: [{ id: "qa", type: "text", title: "A", required: true }] },
      { id: "b", randomGroup: "offer", elements: [{ id: "qb", type: "text", title: "B", required: true }] },
    ],
  };

  it("checks the answers against the group the seed picks, and needs a seed", async () => {
    expect((await send("POST", "/surveys", ab)).status).toBe(201);
    const { randomizeSurvey } = await import("@kvesto/core");
    const seed = "seed-7";
    const shown = randomizeSurvey(ab as never, seed).pages[0]!.id;
    const [mine, other] = shown === "a" ? ["qa", "qb"] : ["qb", "qa"];
    const ok = await send("POST", "/surveys/ab/responses", { answers: { [mine!]: "yes" }, meta: { seed } });
    expect(ok.status).toBe(201);
    expect((await ok.json()).meta).toEqual({ seed });
    expect((await send("POST", "/surveys/ab/responses", { answers: { [other!]: "yes" }, meta: { seed } })).status).toBe(400);
    const none = await send("POST", "/surveys/ab/responses", { answers: { qa: "yes" } });
    expect(none.status).toBe(400);
    expect((await none.json()).error).toMatch(/meta\.seed/);
    expect((await send("POST", "/surveys/ab/responses", { answers: { qa: "yes" }, meta: { seed: "no spaces!" } })).status).toBe(400);
  });
});

describe("repeating panels", () => {
  it("validates items and stores them under the panel id", async () => {
    const family = {
      schemaVersion: 1,
      id: "family",
      title: "Family",
      pages: [
        {
          id: "p1",
          elements: [
            {
              id: "kids",
              type: "panel",
              repeat: { min: 1, max: 2 },
              elements: [
                { id: "name", type: "text", title: "Name", required: true },
                { id: "age", type: "rating", title: "Age", min: 0, max: 18 },
              ],
            },
          ],
        },
      ],
    };
    expect((await send("POST", "/surveys", family)).status).toBe(201);
    const bad = await send("POST", "/surveys/family/responses", { answers: { kids: [{ age: 3 }] } });
    expect(bad.status).toBe(400);
    expect((await bad.json()).issues).toEqual([{ path: ["answers", "kids", 0, "name"], message: "This question is required." }]);
    const ok = await send("POST", "/surveys/family/responses", { answers: { kids: [{ name: "Ana", age: 7 }, { name: "Ivo" }] } });
    expect(ok.status).toBe(201);
    expect((await ok.json()).answers).toEqual({ kids: [{ name: "Ana", age: 7 }, { name: "Ivo" }] });
  });

  it("validates and stores a repeating panel inside another", async () => {
    const nested = {
      schemaVersion: 1,
      id: "nested",
      title: "Nested",
      pages: [
        {
          id: "p1",
          elements: [
            {
              id: "kids",
              type: "panel",
              repeat: { min: 1 },
              elements: [
                { id: "name", type: "text", title: "Name", required: true },
                { id: "toys", type: "panel", repeat: { min: 1 }, elements: [{ id: "toy", type: "text", title: "Toy", required: true }] },
              ],
            },
          ],
        },
      ],
    };
    expect((await send("POST", "/surveys", nested)).status).toBe(201);
    const bad = await send("POST", "/surveys/nested/responses", { answers: { kids: [{ name: "Ana", toys: [{ toy: "Car" }, {}] }] } });
    expect(bad.status).toBe(400);
    expect((await bad.json()).issues).toEqual([{ path: ["answers", "kids", 0, "toys", 1, "toy"], message: "This question is required." }]);
    const answers = { kids: [{ name: "Ana", toys: [{ toy: "Car" }, { toy: "Doll" }] }] };
    const ok = await send("POST", "/surveys/nested/responses", { answers });
    expect(ok.status).toBe(201);
    expect((await ok.json()).answers).toEqual(answers);
  });
});

describe("validators", () => {
  const signup = {
    schemaVersion: 1,
    id: "signup",
    title: "Signup",
    pages: [
      {
        id: "p1",
        elements: [
          { id: "nick", type: "text", title: "Nick", validators: [{ type: "length", min: 3, message: "At least 3" }] },
          { id: "invite", type: "text", title: "Invite code", validators: [{ type: "custom", name: "invite" }] },
        ],
      },
    ],
  };

  it("rejects responses that break a validator, with its message", async () => {
    app = createApp({
      repository: drizzleRepository(createSqliteDb(":memory:")),
      authorize: openAccess,
      validators: { invite: (v) => v === "KV-1" || "Unknown invite code" },
    });
    expect((await send("POST", "/surveys", signup)).status).toBe(201);
    const bad = await send("POST", "/surveys/signup/responses", { answers: { nick: "ab", invite: "nope" } });
    expect(bad.status).toBe(400);
    expect((await bad.json()).issues).toEqual([
      { path: ["answers", "nick"], message: "At least 3" },
      { path: ["answers", "invite"], message: "Unknown invite code" },
    ]);
    expect((await send("POST", "/surveys/signup/responses", { answers: { nick: "abc", invite: "KV-1" } })).status).toBe(201);
  });

  it("refuses answers to custom validators the server doesn't know", async () => {
    expect((await send("POST", "/surveys", signup)).status).toBe(201);
    const res = await send("POST", "/surveys/signup/responses", { answers: { invite: "KV-1" } });
    expect(res.status).toBe(400);
  });

  it("rejects surveys with invalid validators", async () => {
    const broken = structuredClone(signup);
    (broken.pages[0]!.elements[0] as { validators: unknown[] }).validators = [{ type: "pattern", pattern: "(" }];
    expect((await send("POST", "/surveys", broken)).status).toBe(400);
  });
});

describe("access control", () => {
  const KEY = "s3cret-key";
  const authed = (method: string, path: string, body?: unknown, key?: string) =>
    app.request(path, {
      method,
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(key ? { authorization: `Bearer ${key}` } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  const upload = (key?: string) => {
    const form = new FormData();
    form.set("questionId", "shot");
    form.set("file", new File([pngBytes(10)], "a.png", { type: "image/png" }));
    return app.request("/surveys/uploads/files", { method: "POST", body: form, headers: key ? { authorization: `Bearer ${key}` } : {} });
  };

  beforeEach(async () => {
    app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: apiKeyAuth({ keys: [KEY] }) });
    expect((await authed("POST", "/surveys", survey, KEY)).status).toBe(201);
    expect((await authed("POST", "/surveys", uploads, KEY)).status).toBe(201);
  });

  it("keeps the respondent routes public", async () => {
    expect((await authed("GET", "/surveys/feedback")).status).toBe(200);
    expect((await authed("POST", "/surveys/feedback/responses", { answers: { email: "a@b.co" } })).status).toBe(201);
    const up = await upload();
    expect(up.status).toBe(201);
    const { url } = await up.json();
    expect((await app.request(new URL(url).pathname)).status).toBe(200);
    expect((await authed("GET", "/health")).status).toBe(200);
    expect((await authed("GET", "/openapi.json")).status).toBe(200);
  });

  it("needs a key to list, edit or delete surveys and to read responses", async () => {
    const admin: [string, string, unknown?][] = [
      ["GET", "/surveys"],
      ["POST", "/surveys", { ...survey, id: "other" }],
      ["PUT", "/surveys/feedback", survey],
      ["GET", "/surveys/feedback/responses"],
      ["DELETE", "/surveys/feedback"],
    ];
    for (const [method, path, body] of admin) {
      const none = await authed(method, path, body);
      expect(none.status, `${method} ${path}`).toBe(401);
      expect(none.headers.get("www-authenticate")).toMatch(/^Bearer/);
      expect((await authed(method, path, body, "wrong")).status, `${method} ${path}`).toBe(401);
    }
    // Nothing changed while refused.
    expect((await authed("GET", "/surveys", undefined, KEY)).status).toBe(200);
    expect((await authed("GET", "/surveys/feedback")).status).toBe(200);
    for (const [method, path, body] of admin) {
      expect((await authed(method, path, body, KEY)).status, `${method} ${path}`).toBeLessThan(300);
    }
  });

  it("can lock down the respondent routes too", async () => {
    app = createApp({
      repository: drizzleRepository(createSqliteDb(":memory:")),
      authorize: apiKeyAuth({ keys: [KEY], publicActions: [] }),
    });
    expect((await authed("POST", "/surveys", uploads, KEY)).status).toBe(201);
    expect((await authed("GET", "/surveys/uploads")).status).toBe(401);
    expect((await upload()).status).toBe(401);
    expect((await upload(KEY)).status).toBe(201);
  });

  it("asks a custom authorize function about each action, with the survey id", async () => {
    const seen: string[] = [];
    app = createApp({
      repository: drizzleRepository(createSqliteDb(":memory:")),
      authorize: (_c, { action, surveyId }) => {
        seen.push(`${action}:${surveyId ?? "-"}`);
        return action !== ("response:read" satisfies KvestoAction);
      },
    });
    await authed("POST", "/surveys", survey);
    await authed("GET", "/surveys/feedback");
    expect((await authed("GET", "/surveys/feedback/responses")).status).toBe(403);
    expect(seen).toEqual(["survey:write:-", "survey:read:feedback", "response:read:feedback"]);
  });

  it("warns when no authorize option is given", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    createApp({ repository: drizzleRepository(createSqliteDb(":memory:")) });
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/authorize/));
    warn.mockClear();
    createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess });
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("rejects an empty key list", () => {
    expect(() => apiKeyAuth({ keys: ["", ""] })).toThrow(/at least one/);
  });
});

describe("health and logging (M90)", () => {
  it("says it is ready only while the database answers", async () => {
    const repository = drizzleRepository(createSqliteDb(":memory:"));
    const logged: unknown[][] = [];
    const app = createApp({ repository, authorize: apiKeyAuth({ keys: ["k"] }), logger: { error: (...a) => void logged.push(a), warn: () => undefined } });
    const ready = await app.request("/health/ready"); // no key needed, like /health
    expect(ready.status).toBe(200);
    expect(await ready.json()).toEqual({ status: "ok" });

    repository.surveyExists = async () => {
      throw new Error("database down");
    };
    const down = await app.request("/health/ready");
    expect(down.status).toBe(503);
    expect(await down.json()).toMatchObject({ error: "The database does not answer" });
    expect((await app.request("/health")).status).toBe(200); // the process itself is still up
    expect(JSON.stringify(logged)).not.toContain("database down"); // asked every few seconds: not a log line each time
  });

  it("writes its log lines to the logger it was given", async () => {
    const errors: unknown[][] = [];
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const repository = drizzleRepository(createSqliteDb(":memory:"));
      const app = createApp({ repository, authorize: openAccess, logger: { error: (...a) => void errors.push(a), warn: () => undefined } });
      repository.listSurveys = async () => {
        throw new Error("database down");
      };
      expect((await app.request("/surveys")).status).toBe(500);
      expect(errors).toHaveLength(1);
      expect(String(errors[0]![0])).toMatch(/^\[kvesto\] request .+ failed/);
      expect(quiet).not.toHaveBeenCalled();
    } finally {
      quiet.mockRestore();
    }
  });
});

describe("metrics (M90)", () => {
  const quiet = { error: () => undefined, warn: () => undefined };

  it("counts requests by status class, rate-limit refusals and server errors", async () => {
    const repository = drizzleRepository(createSqliteDb(":memory:"));
    const app = createApp({ repository, authorize: openAccess, rateLimit: { budgets: { admin: { limit: 3, windowSeconds: 60 } } }, logger: quiet });
    expect(await app.metrics()).toEqual({
      requests: { total: 0, byStatus: { "2xx": 0, "3xx": 0, "4xx": 0, "5xx": 0 } },
      rateLimited: 0,
      webhooks: { waiting: 0, failed: 0 },
      uptimeSeconds: expect.any(Number),
    });
    expect((await app.request("/health")).status).toBe(200); // no budget
    expect((await app.request("/surveys")).status).toBe(200);
    expect((await app.request("/nowhere")).status).toBe(404);
    repository.listSurveys = async () => {
      throw new Error("database down");
    };
    expect((await app.request("/surveys")).status).toBe(500);
    expect((await app.request("/surveys")).status).toBe(429); // the fourth admin request in the window
    expect(await app.metrics()).toMatchObject({
      requests: { total: 5, byStatus: { "2xx": 2, "3xx": 0, "4xx": 2, "5xx": 1 } },
      rateLimited: 1,
    });
  });

  it("counts webhook deliveries waiting for a retry and those given up on", async () => {
    for (const [retryDelays, expected] of [
      [[3_600_000], { waiting: 1, failed: 0 }],
      [[], { waiting: 0, failed: 1 }],
    ] as const) {
      const app = createApp({
        repository: drizzleRepository(createSqliteDb(":memory:")),
        authorize: openAccess,
        webhooks: {
          fetch: (async () => new Response("down", { status: 503 })) as unknown as typeof fetch,
          retryDelays: [...retryDelays],
          outbound: { resolve: async () => ["93.184.216.34"] },
        },
      });
      const post = (path: string, body: unknown) => app.request(path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
      await post("/surveys", survey);
      expect((await post("/surveys/feedback/webhooks", { url: "https://hooks.test/h" })).status).toBe(201);
      expect((await post("/surveys/feedback/responses", { answers: { email: "ana@example.com" } })).status).toBe(201);
      await new Promise((r) => setTimeout(r, 10));
      await app.webhooks.flush();
      expect((await app.metrics()).webhooks).toEqual(expected);
      app.webhooks.stop();
    }
  });

  it("serves the counters as Prometheus text to site administrators only (GET /metrics)", async () => {
    const repository = drizzleRepository(createSqliteDb(":memory:"));
    const app = createApp({ repository, authorize: tokenAuth({ store: repository, adminKeys: ["admin-key"] }) });
    const get = (path: string, token?: string) => app.request(path, token ? { headers: { authorization: `Bearer ${token}` } } : {});
    const made = await app.request("/tokens", {
      method: "POST",
      body: JSON.stringify({ name: "ed", role: "editor" }),
      headers: { "content-type": "application/json", authorization: "Bearer admin-key" },
    });
    const { token: editor } = (await made.json()) as { token: string };
    expect((await get("/metrics")).status).toBe(401);
    expect((await get("/metrics", editor)).status).toBe(403);
    const res = await get("/metrics", "admin-key");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^text\/plain; version=0\.0\.4/);
    const text = await res.text();
    expect(text).toMatch(/^# TYPE kvesto_requests_total counter$/m);
    expect(text).toMatch(/^kvesto_requests_total\{status="2xx"\} 1$/m); // the token
    expect(text).toMatch(/^kvesto_requests_total\{status="4xx"\} 2$/m); // the two refusals
    expect(text).toMatch(/^kvesto_rate_limited_total 0$/m);
    expect(text).toMatch(/^kvesto_webhook_deliveries_waiting 0$/m);
    expect(text).toMatch(/^kvesto_webhook_deliveries_failed_total 0$/m);
    expect(text).toMatch(/^kvesto_uptime_seconds \d+$/m);
    // How long requests took, by route pattern (audit T11).
    expect(text).toMatch(/^# TYPE kvesto_request_duration_seconds histogram$/m);
    expect(text).toMatch(/^kvesto_request_duration_seconds_bucket\{route="\/tokens",le="\+Inf"\} 1$/m);
    expect(text).toMatch(/^kvesto_request_duration_seconds_count\{route="\/tokens"\} 1$/m);
    // Refused scrapes are in the audit log, successful ones are not: a monitor asks every few seconds.
    await app.audit.flush();
    const audit = (await (await get("/audit", "admin-key")).json()) as { items: { path: string; status: number }[] };
    expect(audit.items.filter((e) => e.path === "/metrics").map((e) => e.status)).toEqual([401, 403]);
  });
});

describe("documentation", () => {
  it("says which optional services it has, so the editor can grey out what would not work (audit T1)", async () => {
    expect(await (await send("GET", "/capabilities")).json()).toEqual({ challenge: false, mail: false, messages: false });
    app = createApp({
      repository: drizzleRepository(createSqliteDb(":memory:")),
      authorize: openAccess,
      verifyChallenge: () => true,
      sendMail: async () => {},
    });
    expect(await (await send("GET", "/capabilities")).json()).toEqual({ challenge: true, mail: true, messages: true });
  });

  it("gives the package's version in the OpenAPI document", async () => {
    const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    expect((await (await send("GET", "/openapi.json")).json()).info.version).toBe(version);
  });

  it("serves an OpenAPI 3.1 document covering every route", async () => {
    const res = await send("GET", "/openapi.json");
    expect(res.status).toBe(200);
    const doc = await res.json();
    expect(doc.openapi).toBe("3.1.0");
    expect(Object.keys(doc.paths).sort()).toEqual(
      [
        "/health",
        "/health/ready",
        "/metrics",
        "/capabilities",
        "/audit",
        "/audit.csv",
        "/tokens",
        "/tokens/{tokenId}",
        "/library",
        "/library/{itemId}",
        "/me",
        "/users",
        "/users/{userId}/disabled",
        "/workspaces",
        "/workspaces/{workspaceId}/members",
        "/workspaces/{workspaceId}/members/{userId}",
        "/workspaces/{workspaceId}/invitations",
        "/workspaces/{workspaceId}/invitations/{invitationId}",
        "/invitations/accept",
        "/surveys/{id}/shares/{userId}",
        "/surveys/{id}/reports",
        "/surveys/{id}/reports/{reportId}",
        "/reports/shared",
        "/surveys/{id}/quality/recompute",
        "/surveys/{id}/responses/{responseId}/review",
        "/surveys/{id}/responses/{responseId}/decisions",
        "/surveys/{id}/responses/{responseId}/answers",
        "/surveys/{id}/responses/{responseId}/revisions",
        "/s/{id}",
        "/l/{id}",
        "/s/embed.js",
        "/s/sw.js",
        "/s/assets/{file}",
        "/surveys",
        "/surveys/{id}",
        "/surveys/{id}/responses",
        "/surveys/{id}/responses.csv",
        "/surveys/{id}/summary",
        "/surveys/{id}/responses/{responseId}",
        "/surveys/{id}/responses/{responseId}/resume",
        "/surveys/{id}/responses/{responseId}/mine",
        "/surveys/{id}/responses/{responseId}/forget",
        "/surveys/{id}/responses/{responseId}/release",
        "/surveys/{id}/choice-sources/{name}",
        "/surveys/{id}/quota-check",
        "/targeting",
        "/surveys/{id}/quotas",
        "/surveys/{id}/contact-lists",
        "/surveys/{id}/contact-lists/{listId}",
        "/surveys/{id}/contact-lists/{listId}/send",
        "/surveys/{id}/reminders",
        "/surveys/{id}/unsubscribe",
        "/surveys/{id}/comments",
        "/surveys/{id}/comments/{commentId}",
        "/surveys/{id}/live",
        "/surveys/{id}/publish",
        "/surveys/{id}/versions",
        "/surveys/{id}/versions/{version}",
        "/surveys/{id}/versions/{version}/rollback",
        "/surveys/{id}/test-responses",
        "/surveys/{id}/files",
        "/surveys/{id}/files/{fileId}",
        "/surveys/{id}/webhooks",
        "/surveys/{id}/webhooks/{webhookId}",
        "/surveys/{id}/webhooks/{webhookId}/deliveries",
      ].sort(),
    );
    expect(Object.keys(doc.components.schemas)).toEqual(
      expect.arrayContaining(["Survey", "ResponseInput", "SurveyResponse", "Error", "Condition", "FileAnswer", "FileUpload"]),
    );
    const upload = doc.paths["/surveys/{id}/files"].post.requestBody.content["multipart/form-data"];
    expect(upload.schema.$ref).toBe("#/components/schemas/FileUpload");
    expect(doc.components.schemas.FileUpload.properties.file).toMatchObject({ type: "string", format: "binary" });
    expect(doc.components.securitySchemes.bearerAuth).toMatchObject({ type: "http", scheme: "bearer" });
    expect(doc.paths["/surveys"].get.security).toEqual([{ bearerAuth: [] }]);
    expect(doc.paths["/surveys/{id}/responses"].get.security).toEqual([{ bearerAuth: [] }]);
    expect(doc.paths["/surveys/{id}/responses"].post.security).toBeUndefined();
    expect(doc.paths["/surveys/{id}"].get.security).toBeUndefined();
  });

  it("serves the interactive docs UI", async () => {
    const res = await send("GET", "/docs");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/text\/html/);
  });

  it("pins the docs script to a version and allows only it, with a nonce, in the Content Security Policy (audit T3)", async () => {
    const res = await send("GET", "/docs");
    const html = await res.text();
    const script = /<script src="([^"]+)"/.exec(html)?.[1];
    expect(script).toMatch(/@scalar\/api-reference@\d+\.\d+\.\d+/);
    const csp = res.headers.get("content-security-policy")!;
    const nonce = /nonce-([\w-]+)/.exec(csp)?.[1];
    expect(nonce).toBeTruthy();
    expect(html).toContain(`nonce="${nonce}"`);
    expect(csp).toContain(new URL(script!).origin);
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
    // A new nonce for every page.
    expect(/nonce-([\w-]+)/.exec((await send("GET", "/docs")).headers.get("content-security-policy")!)?.[1]).not.toBe(nonce);
  });
});

describe("expressions", () => {
  const exprSurvey = {
    schemaVersion: 1,
    id: "expr",
    title: "Expressions",
    pages: [
      {
        id: "p1",
        elements: [
          { id: "age", type: "text", inputType: "number", title: "Age" },
          { id: "vat", type: "text", title: "VAT", required: true, visibleIf: { expr: "adult({age}) and {age} < 100" } },
        ],
      },
    ],
  };
  const functions = { adult: (age: unknown) => Number(age) >= 18 };

  it("refuses a survey that calls a function the server does not have", async () => {
    const res = await send("POST", "/surveys", exprSurvey);
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain('Unknown expression function \\"adult\\"');
    expect((await send("PUT", "/surveys/expr", exprSurvey)).status).toBe(400);
  });

  it("refuses an expression that does not parse", async () => {
    const res = await send("POST", "/surveys", { ...exprSurvey, pages: [{ id: "p1", elements: [{ id: "a", type: "text", title: "A", visibleIf: { expr: "{a" } }] }] });
    expect(res.status).toBe(400);
  });

  it("validates responses with registered functions", async () => {
    app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess, functions });
    expect((await send("POST", "/surveys", exprSurvey)).status).toBe(201);
    expect((await send("POST", "/surveys/expr/responses", { answers: { age: "30" } })).status).toBe(400);
    expect((await send("POST", "/surveys/expr/responses", { answers: { age: "12", vat: "x" } })).status).toBe(201);
    const ok = await send("POST", "/surveys/expr/responses", { answers: { age: "30", vat: "BG1" } });
    expect(ok.status).toBe(201);
  });
});

describe("calculated values", () => {
  const calc = {
    schemaVersion: 1,
    id: "calc",
    title: "Calc",
    variables: [{ name: "total", expr: "{price} * {qty}" }],
    pages: [
      {
        id: "p1",
        elements: [
          { id: "price", type: "text", inputType: "number", title: "Price", readOnly: true, defaultValue: "5" },
          { id: "qty", type: "text", inputType: "number", title: "Qty" },
          { id: "sum", type: "computed", title: "Sum", expr: "{total}" },
        ],
      },
    ],
  };

  it("stores the recalculated value, not the one the client sent", async () => {
    expect((await send("POST", "/surveys", calc)).status).toBe(201);
    const res = await send("POST", "/surveys/calc/responses", { answers: { price: "5", qty: "3", sum: 1 } });
    expect(res.status).toBe(201);
    expect((await res.json()).answers).toEqual({ price: "5", qty: "3", sum: 15 });
  });

  it("refuses a changed read-only answer", async () => {
    await send("POST", "/surveys", calc);
    const res = await send("POST", "/surveys/calc/responses", { answers: { price: "1", qty: "3" } });
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain("can't be changed");
  });

  it("refuses a variable cycle", async () => {
    const bad = { ...calc, id: "cyc", variables: [{ name: "a1", expr: "{b1}" }, { name: "b1", expr: "{a1}" }] };
    expect((await send("POST", "/surveys", bad)).status).toBe(400);
  });
});

describe("custom question types", () => {
  const stars = {
    schemaVersion: 1,
    id: "stars",
    title: "Stars",
    pages: [{ id: "p1", elements: [{ id: "s", type: "x-stars", title: "Stars", max: 3 }] }],
  };
  const starsType = {
    type: "x-stars" as const,
    validate: (q: { max?: unknown }, v: unknown) => (typeof v === "number" && v >= 1 && v <= Number(q.max) ? null : "Pick 1 to max stars."),
  };

  it("refuses a survey with an unknown type, then validates answers with the registered type", async () => {
    unregisterQuestionType("x-stars");
    const res = await send("POST", "/surveys", stars);
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain('unknown question type \\"x-stars\\"');

    app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess, questionTypes: [starsType] });
    expect((await send("POST", "/surveys", stars)).status).toBe(201);
    expect((await send("POST", "/surveys/stars/responses", { answers: { s: 5 } })).status).toBe(400);
    expect((await send("POST", "/surveys/stars/responses", { answers: { s: 2 } })).status).toBe(201);
    unregisterQuestionType("x-stars");
  });
});

describe("editing back to what a response held", () => {
  const passes = {
    schemaVersion: 1,
    id: "passes",
    title: "Passes",
    settings: { allowEdit: true },
    pages: [
      {
        id: "p1",
        elements: [
          { id: "pass", type: "x-pass", title: "Pass" },
          { id: "guests", type: "panel", title: "Guests", repeat: {}, elements: [{ id: "extra", type: "x-pass", title: "Extra" }] },
        ],
      },
    ],
  };

  it("switches back to an answer an earlier edit replaced, and only for the response that held it", async () => {
    /** As the payment and booking verifiers: a value is used up once, by one response. */
    const used = new Set<string>();
    const each = (a: Record<string, unknown>) => [
      ...(a.pass ? [{ key: "pass", value: String(a.pass) }] : []),
      ...((a.guests ?? []) as { extra?: string }[]).flatMap((g, i) => (g.extra ? [{ key: `guests.${i}.extra`, value: g.extra }] : [])),
    ];
    app = createApp({
      repository: drizzleRepository(createSqliteDb(":memory:")),
      authorize: openAccess,
      questionTypes: [{ type: "x-pass", validate: () => null }],
      verifyAnswers: {
        claims: ["x-pass"],
        verify: () => [],
        commit: (_s, answers, stored, heldBefore) => {
          const kept = new Set(each(stored ?? {}).map((a) => `${a.key}=${a.value}`));
          for (const { key, value } of each(answers)) {
            if (kept.has(`${key}=${value}`) || heldBefore?.(key, value)) continue;
            if (used.has(value)) return [{ questionId: key, message: "used" }];
            used.add(value);
          }
          return [];
        },
      },
    });
    expect((await send("POST", "/surveys", passes)).status).toBe(201);
    const submit = (answers: unknown, meta?: unknown) => send("POST", "/surveys/passes/responses", { answers, ...(meta ? { meta } : {}) });
    const first = (await (await submit({ pass: "A", guests: [{ extra: "G1" }] })).json()) as { id: string; resumeToken: string };
    const edit = (answers: unknown) => send("PATCH", `/surveys/passes/responses/${first.id}`, { token: first.resumeToken, answers, status: "complete" });
    expect((await edit({ pass: "B", guests: [{ extra: "G2" }] })).status).toBe(200);
    expect((await edit({ pass: "A", guests: [{ extra: "G1" }] })).status).toBe(200);
    expect((await edit({ pass: "B", guests: [{ extra: "G2" }] })).status).toBe(200);
    // Held for one question, not for another.
    expect((await edit({ pass: "B", guests: [{ extra: "A" }] })).status).toBe(400);
    // Still no second response's, whatever it claims about its past.
    expect((await submit({ pass: "A" })).status).toBe(400);
    const other = (await (await submit({ pass: "C" })).json()) as { id: string; resumeToken: string };
    const forged = { token: other.resumeToken, answers: { pass: "A" }, status: "complete", meta: { heldBefore: ["x"] } };
    expect((await send("PATCH", `/surveys/passes/responses/${other.id}`, forged)).status).toBe(400);
    const listed = (await (await send("GET", "/surveys/passes/responses")).json()) as { items: SurveyResponse[] };
    expect(listed.items.find((r) => r.id === other.id)!.meta?.heldBefore).toBeUndefined();
    unregisterQuestionType("x-pass");
  });
});

describe("signatures", () => {
  it("uploads a signature as a PNG and accepts it in a response", async () => {
    const signed = {
      schemaVersion: 1,
      id: "signed",
      title: "Signed",
      pages: [{ id: "p1", elements: [{ id: "sig", type: "signature", title: "Sign", required: true }] }],
    };
    expect((await send("POST", "/surveys", signed)).status).toBe(201);
    const upload = (file: File) => {
      const form = new FormData();
      form.set("questionId", "sig");
      form.set("file", file);
      return app.request("http://kvesto.test/surveys/signed/files", { method: "POST", body: form });
    };
    expect((await upload(new File(["x"], "s.jpg", { type: "image/jpeg" }))).status).toBe(400);
    const res = await upload(new File([pngBytes(8)], "signature.png", { type: "image/png" }));
    expect(res.status).toBe(201);
    const entry = await res.json();
    expect((await send("POST", "/surveys/signed/responses", { answers: { sig: [entry] } })).status).toBe(201);
    expect((await app.request(entry.url)).headers.get("content-type")).toBe("image/png");
  });
});

describe("localized surveys", () => {
  const multi = {
    schemaVersion: 1,
    id: "multi",
    title: { en: "Feedback", de: "Rückmeldung" },
    locales: ["en", "de"],
    pages: [{ id: "p1", elements: [{ id: "name", type: "text", title: { en: "Name", de: "Name" }, required: true }] }],
  };

  it("stores every translation, lists the default title and answers in the respondent's language", async () => {
    expect((await send("POST", "/surveys", multi)).status).toBe(201);
    expect((await (await send("GET", "/surveys/multi")).json()).title).toEqual({ en: "Feedback", de: "Rückmeldung" });
    expect((await (await send("GET", "/surveys")).json()).items[0].title).toBe("Feedback");
    const res = await app.request("/surveys/multi/responses", {
      method: "POST",
      body: JSON.stringify({ answers: {} }),
      headers: { "content-type": "application/json", "accept-language": "de-AT,de;q=0.9,en;q=0.5" },
    });
    expect((await res.json()).issues[0].message).toBe("Diese Frage ist erforderlich.");
  });
});

describe("partial responses", () => {
  const patch = (rid: string, body: unknown) => send("PATCH", `/surveys/feedback/responses/${rid}`, body);
  beforeEach(async () => {
    await send("POST", "/surveys", survey);
  });

  it("saves progress without required answers and returns a resume token", async () => {
    const res = await send("POST", "/surveys/feedback/responses", { answers: { score: 7 }, status: "partial" });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.status).toBe("partial");
    const [rid, secret] = body.resumeToken.split(".");
    expect(rid).toBe(body.id);
    expect(secret).toMatch(/^[\w-]{20,}$/);
    // Shapes are still checked.
    expect((await send("POST", "/surveys/feedback/responses", { answers: { score: 99 }, status: "partial" })).status).toBe(400);
  });

  it("updates, resumes and completes a partial response with its token, and only with it", async () => {
    const { id, resumeToken } = await (await send("POST", "/surveys/feedback/responses", { answers: { score: 7 }, status: "partial" })).json();
    expect((await patch(id, { token: `${id}.wrong`, answers: { score: 8 }, status: "partial" })).status).toBe(403);
    expect((await patch(id, { token: "other.secret", answers: { score: 8 }, status: "partial" })).status).toBe(403);
    expect((await patch(id, { answers: { score: 8 } })).status).toBe(400);

    const updated = await patch(id, { token: resumeToken, answers: { score: 8 }, status: "partial" });
    expect(updated.status).toBe(200);
    expect((await updated.json()).answers).toEqual({ score: 8 });

    const resumed = await send("POST", `/surveys/feedback/responses/${id}/resume`, { token: resumeToken });
    expect((await resumed.json()).answers).toEqual({ score: 8 });
    expect((await send("POST", `/surveys/feedback/responses/${id}/resume`, { token: `${id}.nope` })).status).toBe(403);

    // Completing checks everything, required answers included.
    expect((await patch(id, { token: resumeToken, answers: { score: 8 } })).status).toBe(400);
    const done = await patch(id, { token: resumeToken, answers: { score: 8, email: "a@b.co" } });
    expect(done.status).toBe(200);
    expect((await done.json()).status).toBe("complete");
    expect((await patch(id, { token: resumeToken, answers: { score: 1, email: "a@b.co" } })).status).toBe(409);
    expect((await send("POST", `/surveys/feedback/responses/${id}/resume`, { token: resumeToken })).status).toBe(409);
  });

  it("hides unreleased quiz scores when resuming an editable response", async () => {
    await send("PUT", "/surveys/manual-quiz", {
      schemaVersion: 1,
      id: "manual-quiz",
      title: "Manual Quiz",
      settings: { allowEdit: true, quiz: { releaseScores: "manual", passMark: 0.5 } },
      pages: [{ id: "p", elements: [{ id: "q", type: "single-choice", title: "Q", choices: [{ value: "a", label: "A" }, { value: "b", label: "B" }], correctAnswer: "a", points: 10 }] }],
    });
    const created = await (await send("POST", "/surveys/manual-quiz/responses", { answers: { q: "a" } })).json();
    expect(created.meta?.quiz).toEqual({ released: false });
    const resumed = await send("POST", `/surveys/manual-quiz/responses/${created.id}/resume`, { token: created.resumeToken });
    expect(resumed.status).toBe(200);
    expect((await resumed.json()).meta?.quiz).toEqual({ released: false });
  });

  it("completes a partial response once when two requests arrive together", async () => {
    const completed = vi.fn();
    app = createApp({
      repository: drizzleRepository(createSqliteDb(":memory:")),
      authorize: openAccess,
      onResponse: (event) => void (event === "response.completed" && completed()),
    });
    await send("POST", "/surveys", survey);
    const { id, resumeToken } = await (await send("POST", "/surveys/feedback/responses", { answers: { score: 7 }, status: "partial" })).json();
    const done = () => patch(id, { token: resumeToken, answers: { score: 8, email: "a@b.co" } });
    const statuses = (await Promise.all([done(), done()])).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409]);
    await vi.waitFor(() => expect(completed).toHaveBeenCalled());
    expect(completed).toHaveBeenCalledTimes(1);
  });

  it("leaves partial responses out of lists and counts unless asked", async () => {
    await send("POST", "/surveys/feedback/responses", { answers: { score: 1 }, status: "partial" });
    await send("POST", "/surveys/feedback/responses", { answers: { email: "a@b.co", score: 2 } });
    const list = async (q = "") => (await send("GET", `/surveys/feedback/responses${q}`)).json();
    expect((await list()).total).toBe(1);
    expect((await list("?status=partial")).total).toBe(1);
    const all = await list("?status=all");
    expect(all.total).toBe(2);
    expect(all.items.map((r: { status: string }) => r.status).sort()).toEqual(["complete", "partial"]);
    expect(all.items.some((r: Record<string, unknown>) => "resumeToken" in r || "resumeTokenHash" in r)).toBe(false);
    expect((await (await send("GET", "/surveys")).json()).items[0].responseCount).toBe(1);
  });

  it("works end to end through httpStorage and the model", async () => {
    const { createSurvey, httpStorage } = await import("@kvesto/core");
    const storage = httpStorage({ baseUrl: "http://kvesto.test", fetch: (input, init) => app.request(String(input), init) });
    const twoPages = { ...survey, id: "two", pages: [survey.pages[0], { id: "p2", elements: [{ id: "more", type: "text", title: "More" }] }] };
    await send("POST", "/surveys", twoPages);
    const tokens: string[] = [];
    const model = createSurvey({ survey: twoPages, storage, onProgress: (t) => tokens.push(t) });
    model.setValue("email", "a@b.co");
    expect(model.next()).toBe(true);
    await new Promise((r) => setTimeout(r, 10));
    await model.saveProgress();
    expect(tokens.length).toBeGreaterThan(0);
    const draft = await storage.loadProgress("two", tokens.at(-1)!);
    expect(draft).toMatchObject({ answers: { email: "a@b.co" }, pageIndex: 1 });

    const again = createSurvey({ survey: twoPages, storage, resume: draft! });
    expect(again.snapshot.page.id).toBe("p2");
    again.setValue("more", "x");
    const result = await again.complete();
    expect(result!.saved!.status).toBe("complete");
    const all = await (await send("GET", "/surveys/two/responses?status=all")).json();
    expect(all.total).toBe(1);
    expect(all.items[0].answers).toEqual({ email: "a@b.co", more: "x" });
  });
});

describe("response timings (M59)", () => {
  it("keeps meta.timings as seconds per page and drops nonsense", async () => {
    await send("POST", "/surveys", { schemaVersion: 1, id: "timed", title: "Timed", pages: [{ id: "p1", elements: [{ id: "q", type: "text", title: "Q" }] }] });
    const post = async (timings: unknown) => (await (await send("POST", "/surveys/timed/responses", { answers: { q: "a" }, meta: { timings } })).json()).meta;
    expect(await post({ p1: 12.5, q: 3 })).toEqual({ timings: { p1: 12.5, q: 3 } });
    expect(await post({ p1: 12.5, bad: -1, huge: 1e9, text: "x" })).toEqual({ timings: { p1: 12.5 } });
    expect(await post("fast")).toBeUndefined();
    expect(await post([1, 2])).toBeUndefined();
  });
});

describe("hidden fields", () => {
  const tracked = {
    schemaVersion: 1,
    id: "tracked",
    title: "Tracked",
    hiddenFields: ["source"],
    pages: [{ id: "p1", elements: [{ id: "code", type: "text", title: "Code", required: true, visibleIf: { question: "source", op: "eq", value: "promo" } }] }],
  };

  it("uses hidden values from meta.hidden in validation, keeps only declared ones, and filters by them", async () => {
    await send("POST", "/surveys", tracked);
    expect((await send("POST", "/surveys/tracked/responses", { answers: {}, meta: { hidden: { source: "promo" } } })).status).toBe(400);
    const ok = await send("POST", "/surveys/tracked/responses", { answers: { code: "X" }, meta: { hidden: { source: "promo", sneaky: "1" }, ua: "t" } });
    expect((await ok.json()).meta).toEqual({ hidden: { source: "promo" }, ua: "t" });
    await send("POST", "/surveys/tracked/responses", { answers: {}, meta: { hidden: { source: "ads" } } });
    await send("POST", "/surveys/tracked/responses", { answers: {} });
    const list = async (q: string) => (await (await send("GET", `/surveys/tracked/responses${q}`)).json()).total;
    expect(await list("")).toBe(3);
    expect(await list("?hidden=source:promo")).toBe(1);
    expect(await list("?hidden=source:ads")).toBe(1);
    expect(await list("?hidden=source:none")).toBe(0);
  });

  it("merges the meta of an update into the stored one, hidden fields per key (B13)", async () => {
    await send("POST", "/surveys", { ...tracked, id: "merged", hiddenFields: ["source", "campaign"] });
    const made = await send("POST", "/surveys/merged/responses", { answers: {}, status: "partial", meta: { hidden: { source: "promo" }, ua: "t" } });
    const { id, resumeToken } = await made.json();
    const patch = async (body: Record<string, unknown>) => (await (await send("PATCH", `/surveys/merged/responses/${id}`, { token: resumeToken, status: "partial", answers: {}, ...body })).json()).meta;
    expect(await patch({ meta: { hidden: { campaign: "spring" } } })).toEqual({ hidden: { source: "promo", campaign: "spring" }, ua: "t" });
    expect(await patch({ meta: { ua: "u" } })).toEqual({ hidden: { source: "promo", campaign: "spring" }, ua: "u" });
    expect(await patch({})).toEqual({ hidden: { source: "promo", campaign: "spring" }, ua: "u" });
    expect(await patch({ meta: { hidden: { source: "ads" } } })).toEqual({ hidden: { source: "ads", campaign: "spring" }, ua: "u" });
  });
});

describe("quizzes", () => {
  const quiz = {
    schemaVersion: 1,
    id: "quiz",
    title: "Quiz",
    settings: { quiz: { passMark: 0.5, releaseScores: "manual" } },
    pages: [
      {
        id: "p1",
        elements: [
          { id: "q1", type: "single-choice", title: "Q1", required: true, choices: [{ value: "a", label: "A" }, { value: "b", label: "B" }], correctAnswer: "b" },
          { id: "q2", type: "text", title: "Q2", correctAnswer: "yes" },
        ],
      },
    ],
  };

  it("recalculates the score instead of trusting the client, and releases it by hand", async () => {
    await send("POST", "/surveys", quiz);
    const res = await send("POST", "/surveys/quiz/responses", { answers: { q1: "a", q2: "yes" }, meta: { quiz: { score: 99, max: 2, passed: true } } });
    const body = await res.json();
    // The respondent hears nothing about the score until it is released; the stored one is the server's own.
    expect(body.meta.quiz).toEqual({ released: false });
    const listed = await (await send("GET", "/surveys/quiz/responses")).json();
    expect(listed.items[0].meta.quiz).toEqual({ score: 1, max: 2, passed: true, released: false });
    const mine = async () => (await send("POST", `/surveys/quiz/responses/${body.id}/mine`, { token: body.resumeToken })).json();
    expect((await mine()).meta.quiz).toEqual({ released: false });
    const released = await send("POST", `/surveys/quiz/responses/${body.id}/release`);
    expect((await released.json()).meta.quiz.released).toBe(true);
    expect((await mine()).meta.quiz).toEqual({ score: 1, max: 2, passed: true, released: true });
  });

  it("hides an unreleased score from the reply that completes a partial response", async () => {
    await send("POST", "/surveys", quiz);
    const partial = await (await send("POST", "/surveys/quiz/responses", { answers: { q1: "b" }, status: "partial" })).json();
    const done = await send("PATCH", `/surveys/quiz/responses/${partial.id}`, { token: partial.resumeToken, answers: { q1: "b", q2: "yes" }, status: "complete" });
    expect((await done.json()).meta.quiz).toEqual({ released: false });
  });

  describe("answer keys", () => {
    const KEY = "admin-key";
    const keyed = (extra: Record<string, unknown>) => ({ ...quiz, ...extra });
    const admin = (method: string, path: string, body?: unknown) =>
      app.request(path, { method, headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    beforeEach(() => {
      app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: apiKeyAuth({ keys: [KEY] }) });
    });

    it("leaves them out of the survey served to respondents when scores are released by hand", async () => {
      await admin("POST", "/surveys", quiz);
      const res = await app.request("/surveys/quiz");
      expect(res.status).toBe(200);
      expect(res.headers.get("www-authenticate")).toBeNull();
      const text = await res.text();
      expect(text).not.toContain("correctAnswer");
      expect(JSON.parse(text).pages[0].elements[0].choices).toHaveLength(2);
      expect(await (await admin("GET", "/surveys/quiz")).text()).toContain("correctAnswer");
    });

    it("sends the editor's whole survey as private and no-store, so a shared cache or service worker never keeps it", async () => {
      await admin("POST", "/surveys", quiz);
      const res = await admin("GET", "/surveys/quiz");
      expect(await res.text()).toContain("correctAnswer");
      expect(res.headers.get("cache-control")).toBe("private, no-store");
    });

    it("keeps them when the browser needs them to show the result", async () => {
      await admin("POST", "/surveys", keyed({ settings: { quiz: { releaseScores: "immediately" } } }));
      expect(await (await app.request("/surveys/quiz")).text()).toContain("correctAnswer");
    });

    it("keeps them when an expression uses the score", async () => {
      const withScore = keyed({ variables: [{ name: "result", expr: "score() * 2" }] });
      await admin("POST", "/surveys", withScore);
      expect(await (await app.request("/surveys/quiz")).text()).toContain("correctAnswer");
    });
  });

  it("accepts a timed-out submission without required answers only when the signed start time shows the limit has passed", async () => {
    const late = (answers: Record<string, unknown>, start?: string | null) => ({ answers, meta: { quiz: { timedOut: true }, ...(start ? { start } : {}) } });
    await send("POST", "/surveys", quiz);
    expect((await send("POST", "/surveys/quiz/responses", late({ q2: "yes" }))).status).toBe(400);
    const consent = { id: "ok", type: "boolean", title: "I agree", consent: true };
    await send("PUT", "/surveys/quiz", { ...quiz, settings: { quiz: { timeLimit: 60 } }, pages: [{ ...quiz.pages[0]!, elements: [...quiz.pages[0]!.elements, consent] }] });
    const start = (await app.request("/surveys/quiz")).headers.get("x-kvesto-start");
    expect(start).toBeTruthy();
    // The claim alone, or a start time inside the limit, is not enough.
    expect((await send("POST", "/surveys/quiz/responses", late({ q2: "yes", ok: true }))).status).toBe(400);
    expect((await send("POST", "/surveys/quiz/responses", late({ q2: "yes", ok: true }, start))).status).toBe(400);
    const draft = await (await send("POST", "/surveys/quiz/responses", { answers: { ok: true }, status: "partial", meta: { start } })).json();
    const finish = (answers: Record<string, unknown>) => send("PATCH", `/surveys/quiz/responses/${draft.id}`, { token: draft.resumeToken, status: "complete", ...late(answers) });
    expect((await finish({ q2: "yes", ok: true })).status).toBe(400);
    vi.useFakeTimers({ now: Date.now() + 56_000, toFake: ["Date"] });
    try {
      // Consent is never skipped.
      expect((await send("POST", "/surveys/quiz/responses", late({ q2: "yes" }, start))).status).toBe(400);
      const ok = await send("POST", "/surveys/quiz/responses", late({ q2: "yes", ok: true }, start));
      expect(ok.status).toBe(201);
      expect((await ok.json()).meta.quiz).toMatchObject({ score: 1, timedOut: true, released: true });
      // A draft counts from the start time it was created with.
      expect((await finish({ q2: "yes" })).status).toBe(400);
      expect((await finish({ q2: "yes", ok: true })).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("response listing", () => {
  it("pages with a cursor and filters by answer and date", async () => {
    await send("POST", "/surveys", survey);
    for (const score of [1, 2, 3, 4, 5]) await send("POST", "/surveys/feedback/responses", { answers: { email: `${score}@x.co`, score } });
    const page = async (q: string) => (await send("GET", `/surveys/feedback/responses${q}`)).json();
    // Responses made in the same millisecond are ordered by id; together the pages hold each one exactly once.
    const scores = (p: { items: { answers: { score: number } }[] }) => p.items.map((r) => r.answers.score);
    const first = await page("?limit=2");
    const second = await page(`?limit=2&cursor=${first.nextCursor}`);
    const last = await page(`?limit=2&cursor=${second.nextCursor}`);
    expect([first, second, last].map((p) => p.items.length)).toEqual([2, 2, 1]);
    expect([...scores(first), ...scores(second), ...scores(last)].sort()).toEqual([1, 2, 3, 4, 5]);
    expect(last.nextCursor).toBeUndefined();
    expect((await send("GET", "/surveys/feedback/responses?cursor=bogus")).status).toBe(400);

    expect((await page("?answer=score:3")).total).toBe(1);
    expect((await page("?answer=score:3&answer=email:3@x.co")).total).toBe(1);
    expect((await page("?answer=score:9")).total).toBe(0);
    const today = new Date().toISOString().slice(0, 10);
    expect((await page(`?from=${today}`)).total).toBe(5);
    expect((await page(`?to=${today}`)).total).toBe(5);
    expect((await page("?to=2000-01-01")).total).toBe(0);
  });
});

describe("response summary", () => {
  const poll = {
    schemaVersion: 1,
    id: "summed",
    title: "Summed",
    hiddenFields: ["src"],
    settings: { quiz: { passMark: 0.5 } },
    pages: [
      {
        id: "p1",
        elements: [
          { id: "choice", type: "single-choice", title: "Choice", choices: [{ value: "a", label: "A" }, { value: "b", label: "B" }], correctAnswer: "a" },
          { id: "multi", type: "multiple-choice", title: "Multi", choices: [{ value: "x", label: "X" }, { value: "y", label: "Y" }, { value: "z", label: "Z" }] },
          { id: "score", type: "rating", title: "Score", min: 1, max: 5 },
          { id: "name", type: "text", title: "Name", pii: true },
        ],
      },
    ],
  };
  const noPii: Parameters<typeof createApp>[0]["authorize"] = (_c, r) => r.action !== "response:read-pii";
  const noRead: Parameters<typeof createApp>[0]["authorize"] = (_c, r) => r.action !== "response:read";
  const answer = (body: unknown) => send("POST", "/surveys/summed/responses", body);
  // Responses saved within one millisecond share a `createdAt`, and their order then follows the random id: wait so that
  // "the latest" is well defined.
  const later = () => new Promise((r) => setTimeout(r, 3));
  const summary = async (query = "") => (await send("GET", `/surveys/summed/summary${query}`)).json();

  beforeEach(async () => {
    expect((await send("POST", "/surveys", poll)).status).toBe(201);
    await answer({ answers: { choice: "a", multi: ["x", "y"], score: 5, name: "Ada" }, meta: { hidden: { src: "mail" } } });
    await later();
    await answer({ answers: { choice: "b", multi: ["y"], score: 3, name: "Bo" }, meta: { hidden: { src: "web" } } });
    await later();
    await answer({ answers: { choice: "a", multi: ["z"], score: 4, name: "Cy" }, meta: { hidden: { src: "mail" } } });
    await answer({ answers: { choice: "a" }, status: "partial" });
    expect((await send("POST", "/surveys/summed/test-responses", { count: 1, seed: "t" })).status).toBe(201);
  });

  const listed = async (query: string) => (await (await send("GET", `/surveys/summed/responses?limit=500${query}`)).json()).items as SurveyResponse[];

  it("equals the summary and completion of @kvesto/core over the same responses, the latest answers as samples", async () => {
    const def = (await (await send("GET", "/surveys/summed")).json()) as Survey;
    const completes = (await listed("&status=complete")).reverse();
    const started = (await listed("&status=all")).reverse();
    const body = await summary();
    expect(body.total).toBe(3);
    expect(body.questions).toEqual(JSON.parse(JSON.stringify(summarizeResponses(def, completes, 5))));
    expect(body.completion).toEqual(JSON.parse(JSON.stringify(completionStats(def, started))));
    expect(body.completion).toMatchObject({ started: 4, completed: 3 });
    expect(body.scores).toEqual(JSON.parse(JSON.stringify(quizScores(completes))));
    expect(body.scores).toMatchObject({ n: 3 });
    expect(body.flagged).toBe(0);
    expect(body.hidden).toEqual({ src: ["mail", "web"] });
    // Samples are the latest answers: Cy answered last.
    const name = body.questions.find((q: { question: { id: string } }) => q.question.id === "name");
    expect(name.samples[0]).toBe("Cy");
  });

  it("follows the list filters", async () => {
    expect((await summary("?status=all")).total).toBe(4);
    expect((await summary("?status=partial")).total).toBe(1);
    expect((await summary("?test=include")).total).toBe(4);
    expect((await summary("?test=only")).total).toBe(1);
    expect((await summary("?answer=choice:a")).total).toBe(2);
    expect((await summary("?answer=multi:y")).total).toBe(2); // a list answer containing the value
    expect((await summary("?answer=multi:x&answer=choice:a")).total).toBe(1);
    expect((await summary("?from=2999-01-01")).total).toBe(0);
    expect((await summary("?hidden=src:mail")).total).toBe(2);
    expect((await summary("?unflagged=true")).total).toBe(3);
    // The completion figures follow the filters except the status, so partial responses are counted.
    expect((await summary("?hidden=src:web")).completion).toMatchObject({ started: 1, completed: 1 });
    expect((await summary("?answer=choice:a")).completion).toMatchObject({ started: 3, completed: 2 });
    expect((await send("GET", "/surveys/summed/summary?status=bogus")).status).toBe(400);
  });

  it("masks personal answers and refuses to filter on them without response:read-pii", async () => {
    app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: noPii });
    await send("POST", "/surveys", poll);
    await answer({ answers: { choice: "a", name: "Ada" } });
    const res = await send("GET", "/surveys/summed/summary");
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(text).not.toContain("Ada");
    expect(text).toContain("[redacted]");
    const refused = await send("GET", "/surveys/summed/summary?answer=name:Ada");
    expect(refused.status).toBe(403);
    expect((await refused.json()).error).toMatch(/pii/);
    expect((await send("GET", "/surveys/summed/summary?answer=choice:a")).status).toBe(200);
  });

  it("is not found for an unknown survey and needs response:read", async () => {
    expect((await send("GET", "/surveys/nope/summary")).status).toBe(404);
    app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: noRead });
    await send("POST", "/surveys", poll);
    expect((await send("GET", "/surveys/summed/summary")).status).toBe(403);
  });

  it("is read through httpStorage: the summary, and the responses a page at a time", async () => {
    const { httpStorage } = await import("@kvesto/core");
    const storage = httpStorage({ baseUrl: "http://kvesto.test", fetch: (input, init) => app.request(String(input), init) });
    const asked = await storage.loadSummary("summed", { answer: { choice: "a" }, status: "all", hidden: { src: "" }, unflagged: false, locale: "en" });
    expect(asked).toEqual(await summary("?answer=choice:a&status=all&locale=en"));
    expect(asked.total).toBe(3);
    const first = await storage.listResponsesPage("summed", { limit: 2 });
    expect(first.items).toHaveLength(2);
    expect(first.total).toBe(3);
    expect(first.nextCursor).toBeTruthy();
    const second = await storage.listResponsesPage("summed", { limit: 2, cursor: first.nextCursor });
    expect(second.items).toHaveLength(1);
    expect(second.nextCursor).toBeUndefined();
    expect([...first.items, ...second.items].map((r) => r.id).sort()).toEqual((await listed("")).map((r) => r.id).sort());
    expect((await storage.listResponsesPage("summed", { offset: 1, answer: { multi: "y" } })).items).toHaveLength(1);
  });

  it("works through more than one page of responses", async () => {
    for (let i = 0; i < 520; i++) await answer({ answers: { choice: "b", score: 1 } });
    const body = await summary();
    expect(body.total).toBe(523);
    expect(body.questions.find((q: { question: { id: string } }) => q.question.id === "choice").counts).toEqual([
      { value: "a", label: "A", count: 2 },
      { value: "b", label: "B", count: 521 },
    ]);
  });
});

describe("the summary", () => {
  it("is kept for a few seconds, and a response that arrives or is completed shows in the next one at once", async () => {
    const base = drizzleRepository(createSqliteDb(":memory:"));
    let reads = 0;
    const repository = new Proxy(base, {
      get: (target, key, receiver) =>
        key === "listResponsesPage"
          ? (id: string, opts: { limit: number }) => (opts.limit === 500 && reads++, (target.listResponsesPage as (...a: unknown[]) => unknown)(id, opts))
          : Reflect.get(target, key, receiver),
    });
    const own = createApp({ repository, authorize: openAccess });
    const call = (method: string, path: string, body?: unknown) => own.request(path, { method, headers: { "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    await call("POST", "/surveys", survey);
    await call("POST", "/surveys/feedback/responses", { answers: { email: "a@b.co", score: 3 } });
    const total = async () => ((await (await call("GET", "/surveys/feedback/summary")).json()) as { total: number }).total;
    expect(await total()).toBe(1);
    const first = reads;
    expect(first).toBeGreaterThan(0);
    expect(await total()).toBe(1);
    expect(reads, "the second summary read no responses").toBe(first);
    await call("POST", "/surveys/feedback/responses", { answers: { email: "c@d.co", score: 5 } });
    expect(await total()).toBe(2);
    expect(reads).toBeGreaterThan(first);
  });
});

describe("CSV export", () => {
  it("streams a survey of more than two pages: every response once, newest first, with the columns the longest one needs", async () => {
    const repository = drizzleRepository(createSqliteDb(":memory:"));
    const own = createApp({ repository, authorize: openAccess });
    await own.request("/surveys", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ schemaVersion: 1, id: "big", title: "Big", pages: [{ id: "p", elements: [{ id: "kids", type: "panel", repeat: {}, elements: [{ id: "kid", type: "text", title: "Kid" }] }] }] }) });
    const total = 1203;
    // Saved straight to the store (the API would be a thousand requests); the last one has three items, the others one.
    for (let i = 0; i < total; i++) {
      const kids = i === 17 ? [{ kid: "a" }, { kid: "b" }, { kid: "c" }] : [{ kid: `k${i}` }];
      await repository.saveResponse("big", { answers: { kids }, createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString() } as never, {});
    }
    const res = await own.request("/surveys/big/responses.csv");
    const lines = (await res.text()).split("\r\n").filter(Boolean);
    expect(lines[0]).toBe("id,submitted,status,Kid (1),Kid (2),Kid (3)"); // text() drops the byte order mark
    expect(lines).toHaveLength(total + 1);
    expect(new Set(lines.slice(1).map((l) => l.split(",")[0])).size).toBe(total);
    // Newest first, across the page boundaries.
    const times = lines.slice(1).map((l) => l.split(",")[1]!);
    expect(times).toEqual([...times].sort().reverse());
    expect(lines.find((l) => l.includes(",a,b,c"))).toBeDefined();
    expect(lines.filter((l) => l.endsWith(",,"))).toHaveLength(total - 1);
  }, 60_000);
  it("exports every matching response with labels or values, behind the read action", async () => {
    await send("POST", "/surveys", uploads);
    await send("POST", "/surveys/uploads/responses", { answers: { kind: "idea", note: "=SUM(A1)" } });
    await send("POST", "/surveys/uploads/responses", { answers: { kind: "idea", note: "plain" } });
    const res = await send("GET", "/surveys/uploads/responses.csv");
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="uploads-responses.csv"');
    // A byte order mark first, so Excel reads UTF-8 (text() drops it when decoding).
    expect([...new Uint8Array(await res.clone().arrayBuffer()).slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const lines = (await res.text()).split("\r\n");
    expect(lines[0]).toBe("id,submitted,status,Kind,Screenshot,Note");
    expect(lines.filter(Boolean)).toHaveLength(3);
    expect(lines.some((l) => l.endsWith(",Idea,,'=SUM(A1)"))).toBe(true);
    const values = await (await send("GET", "/surveys/uploads/responses.csv?values=true&answer=note:plain")).text();
    expect(values.split("\r\n")[0]).toBe("id,submitted,status,kind,shot,note");
    expect(values.split("\r\n").filter(Boolean)).toHaveLength(2);
    expect(values).toContain(",idea,,plain");

    const locked = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: apiKeyAuth({ keys: ["k"] }) });
    expect((await locked.request("/surveys/uploads/responses.csv")).status).toBe(401);
  });
});


describe("choice options and shared lists", () => {
  const options = {
    schemaVersion: 1,
    id: "options",
    title: "Options",
    choiceLists: { sizes: [{ value: "s", label: "Small" }, { value: "l", label: "Large" }] },
    pages: [
      {
        id: "p1",
        elements: [
          { id: "plan", type: "single-choice", title: "Plan", choices: [{ value: "free", label: "Free" }, { value: "pro", label: "Pro" }] },
          {
            id: "extras",
            type: "multiple-choice",
            title: "Extras",
            other: { required: true },
            choices: [
              { value: "basic", label: "Basic" },
              { value: "api", label: "API", visibleIf: { question: "plan", op: "eq", value: "pro" } },
              { value: "none", label: "None", exclusive: true },
            ],
          },
          { id: "size", type: "dropdown", title: "Size", choices: { list: "sizes" } },
        ],
      },
    ],
  };

  it("stores a survey with a shared list and checks answers against it", async () => {
    expect((await send("POST", "/surveys", options)).status).toBe(201);
    expect((await (await send("GET", "/surveys/options")).json()).pages[0].elements[2].choices).toEqual({ list: "sizes" });
    const ok = await send("POST", "/surveys/options/responses", { answers: { plan: "free", extras: ["basic", "_other"], "extras.other": "Mug", size: "l" } });
    expect(ok.status).toBe(201);
    expect((await ok.json()).answers["extras.other"]).toBe("Mug");
    expect((await send("POST", "/surveys/options/responses", { answers: { size: "xl" } })).status).toBe(400);
  });

  it("refuses exclusive combinations, hidden choices and a missing Other text", async () => {
    await send("POST", "/surveys", options);
    const issues = async (answers: unknown) => (await (await send("POST", "/surveys/options/responses", { answers })).json()).issues?.map((i: { path: string[] }) => i.path.join("."));
    expect(await issues({ plan: "free", extras: ["basic", "none"] })).toEqual(["answers.extras"]);
    expect(await issues({ plan: "free", extras: ["api"] })).toEqual(["answers.extras"]);
    expect(await issues({ plan: "free", extras: ["_other"] })).toEqual(["answers.extras"]);
    expect((await send("POST", "/surveys/options/responses", { answers: { plan: "pro", extras: ["api"] } })).status).toBe(201);
  });

  it("refuses a survey that names a list it does not have", async () => {
    const broken = { ...options, id: "broken", choiceLists: {} };
    expect((await send("POST", "/surveys", broken)).status).toBe(400);
  });
});

describe("emails and editing a submitted response", () => {
  const mailing = {
    schemaVersion: 1,
    id: "mailing",
    title: "Mailing",
    settings: {
      allowEdit: true,
      notify: { to: ["owner@example.com"] },
      autoresponder: { question: "email", subject: "Thanks {name}", message: "We got it, {name}.", includeAnswers: true },
    },
    pages: [
      {
        id: "p",
        elements: [
          { id: "name", type: "text", title: "Name" },
          { id: "email", type: "text", inputType: "email", title: "Email", pii: true },
        ],
      },
    ],
  };
  const setup = async (sendMail: (m: { to: string; subject: string; text: string }) => unknown, survey: unknown = mailing) => {
    app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess, sendMail: sendMail as never, publicUrl: "https://forms.example.com/" });
    expect((await send("POST", "/surveys", survey)).status).toBe(201);
  };
  const flush = () => new Promise((r) => setTimeout(r, 10));

  it("tells the owners without personal data, and thanks the respondent", async () => {
    const mails: { to: string; subject: string; text: string }[] = [];
    await setup((m) => void mails.push(m));
    const res = await send("POST", "/surveys/mailing/responses", { answers: { name: "Ana", email: "ana@example.com" } });
    await flush();
    const owner = mails.find((m) => m.to === "owner@example.com")!;
    expect(owner.text).toContain("Name: Ana");
    expect(owner.text).not.toContain("ana@example.com");
    expect(owner.text).toContain(`https://forms.example.com/surveys/mailing/responses/${(await res.json()).id}`);
    const thanks = mails.find((m) => m.to === "ana@example.com")!;
    expect(thanks.subject).toBe("Thanks Ana");
    expect(thanks.text).toContain("We got it, Ana.");
    expect(thanks.text).toContain("Email: ana@example.com");
    expect(mails).toHaveLength(2);
  });

  it("never builds the link in the owners' mail from the request's Host header (audit T6)", async () => {
    const mails: { to: string; text: string }[] = [];
    app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess, sendMail: ((m: { to: string; text: string }) => void mails.push(m)) as never });
    expect((await send("POST", "/surveys", mailing)).status).toBe(201);
    const res = await app.request("http://evil.example/surveys/mailing/responses", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ answers: { name: "Ana" } }) });
    expect(res.status).toBe(201);
    await flush();
    const owner = mails.find((m) => m.to === "owner@example.com")!;
    expect(owner.text).not.toContain("evil.example");
    expect(owner.text).toContain("Name: Ana");
  });

  it("sends nothing for a draft, and once when the draft is completed", async () => {
    const mails: unknown[] = [];
    await setup((m) => void mails.push(m));
    const { id, resumeToken } = await (await send("POST", "/surveys/mailing/responses", { answers: { name: "Ana" }, status: "partial" })).json();
    await flush();
    expect(mails).toHaveLength(0);
    const done = await send("PATCH", `/surveys/mailing/responses/${id}`, { token: resumeToken, answers: { name: "Ana", email: "ana@example.com" } });
    expect(done.status).toBe(200);
    await flush();
    expect(mails).toHaveLength(2);
  });

  it("never loses a response over a mail failure, and sends nothing for an address with line breaks", async () => {
    const mails: { to: string }[] = [];
    const fail = vi.spyOn(console, "error").mockImplementation(() => {});
    await setup((m) => {
      mails.push(m);
      throw new Error("smtp down");
    });
    const ok = await send("POST", "/surveys/mailing/responses", { answers: { name: "Ana", email: "ana@example.com" } });
    expect(ok.status).toBe(201);
    await flush();
    expect(mails).toHaveLength(2);
    expect(fail).toHaveBeenCalled();
    fail.mockRestore();
    mails.length = 0;
    const bad = await send("POST", "/surveys/mailing/responses", { answers: { name: "Bob", email: "bob@example.com\r\nBcc: evil@example.com" } });
    expect(bad.status).toBe(400);
    await flush();
    expect(mails).toHaveLength(0);
  });

  it("lets the token holder change a submitted response, and keeps it submitted", async () => {
    const mails: unknown[] = [];
    await setup((m) => void mails.push(m));
    const { id, resumeToken } = await (await send("POST", "/surveys/mailing/responses", { answers: { name: "Ana", email: "ana@example.com" } })).json();
    await flush();
    mails.length = 0;
    const resumed = await send("POST", `/surveys/mailing/responses/${id}/resume`, { token: resumeToken });
    expect(resumed.status).toBe(200);
    expect((await resumed.json()).status).toBe("complete");
    const edit = (body: unknown) => send("PATCH", `/surveys/mailing/responses/${id}`, body);
    expect((await edit({ token: `${id}.wrong`, answers: { name: "X", email: "ana@example.com" } })).status).toBe(403);
    const changed = await edit({ token: resumeToken, answers: { name: "Anna", email: "ana@example.com" } });
    expect(changed.status).toBe(200);
    expect((await changed.json()).answers.name).toBe("Anna");
    expect((await edit({ token: resumeToken, answers: { name: "Anna" }, status: "partial" })).status).toBe(409);
    await flush();
    expect(mails).toHaveLength(0);
  });

  it("lets the token holder edit a submitted response of a survey that is full (M93, audit B4)", async () => {
    await setup(() => {}, { ...mailing, id: "capped", settings: { allowEdit: true, maxResponses: 1 } });
    const { id, resumeToken } = await (await send("POST", "/surveys/capped/responses", { answers: { name: "Ana" } })).json();
    expect((await send("POST", "/surveys/capped/responses", { answers: { name: "Bob" } })).status).toBe(409);
    const edit = await send("PATCH", `/surveys/capped/responses/${id}`, { token: resumeToken, answers: { name: "Anna" } });
    expect(edit.status).toBe(200);
    expect((await edit.json()).answers.name).toBe("Anna");
  });

  it("keeps submitted responses closed without allowEdit", async () => {
    await setup(() => {}, { ...mailing, id: "plain", settings: {} });
    const { id, resumeToken } = await (await send("POST", "/surveys/plain/responses", { answers: { name: "Ana" } })).json();
    expect((await send("POST", `/surveys/plain/responses/${id}/resume`, { token: resumeToken })).status).toBe(409);
  });
});

describe("remote choice sources", () => {
  const remote = {
    schemaVersion: 1,
    id: "where",
    title: "Where",
    pages: [
      {
        id: "p",
        elements: [
          { id: "country", type: "dropdown", title: "Country", choices: [{ value: "bg", label: "Bulgaria" }] },
          { id: "city", type: "dropdown", title: "City", choicesFrom: { source: "cities", dependsOn: ["country"] } },
        ],
      },
    ],
  };
  const calls: string[] = [];
  const setup = async (url = "https://api.example.com/cities?country={country}") => {
    calls.length = 0;
    app = createApp({
      repository: drizzleRepository(createSqliteDb(":memory:")),
      authorize: openAccess,
      choiceSources: { cities: { url, items: "data", valueField: "id", labelField: "name" }, secret: { url: "https://api.example.com/x" } },
      webhooks: { outbound: { resolve: async (host) => (host === "internal.example.com" ? ["10.0.0.5"] : ["93.184.216.34"]) } },
      choiceFetch: (async (u: URL) => {
        calls.push(String(u));
        return new Response(JSON.stringify({ data: [{ id: "sofia", name: "Sofia" }, { id: "varna", name: "Varna" }, { nope: 1 }] }));
      }) as never,
    });
    expect((await send("POST", "/surveys", remote)).status).toBe(201);
  };
  const ask = (name: string, params: unknown, id = "where") => send("POST", `/surveys/${id}/choice-sources/${name}`, { params });

  it("fetches the host's URL with the answers encoded, maps the items and caches them", async () => {
    await setup();
    const res = await ask("cities", { country: "b g&x=1" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([{ value: "sofia", label: "Sofia" }, { value: "varna", label: "Varna" }]);
    expect(calls).toEqual(["https://api.example.com/cities?country=b%20g%26x%3D1"]);
    await ask("cities", { country: "b g&x=1" });
    expect(calls).toHaveLength(1);
  });

  it("refuses . and .. as a path value", async () => {
    await setup("https://api.example.com/cities/{country}");
    expect((await ask("cities", { country: ".." })).status).toBe(400);
    expect((await ask("cities", { country: "." })).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("only serves sources a question of the survey uses, and only with the parameters it declared", async () => {
    await setup();
    expect((await ask("secret", {})).status).toBe(404);
    expect((await ask("nothing", {})).status).toBe(404);
    expect((await ask("cities", {}, "missing")).status).toBe(404);
    expect((await ask("cities", {})).status).toBe(400);
    expect((await ask("cities", { other: "x" })).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("refuses a URL that points inside the network, and accepts remote answers when responses come", async () => {
    await setup("https://internal.example.com/cities?country={country}");
    const res = await ask("cities", { country: "bg" });
    expect(res.status).toBe(502);
    expect(JSON.stringify(await res.json())).toMatch(/private network/);
    expect(calls).toHaveLength(0);
    const ok = await send("POST", "/surveys/where/responses", { answers: { country: "bg", city: "anything-the-source-gave" } });
    expect(ok.status).toBe(201);
  });

  it("refuses a plain http or localhost URL", async () => {
    await setup("http://localhost:9/cities?country={country}");
    expect((await ask("cities", { country: "bg" })).status).toBe(502);
  });

  it("without a custom fetch, connects through the pinned lookup and refuses a name that starts resolving inside the network", async () => {
    let asked = 0;
    app = createApp({
      repository: drizzleRepository(createSqliteDb(":memory:")),
      authorize: openAccess,
      choiceSources: { cities: { url: "https://rebind.example.com/cities?country={country}", items: "data" } },
      webhooks: { outbound: { resolve: async () => (++asked <= 1 ? ["93.184.216.34"] : ["127.0.0.1"]) } },
    });
    expect((await send("POST", "/surveys", remote)).status).toBe(201);
    const res = await ask("cities", { country: "bg" });
    expect(res.status).toBe(502);
    expect(JSON.stringify(await res.json())).toMatch(/private network/);
    expect(asked).toBe(2);
  });

  it("refuses an answer over 2 MB and hangs up instead of reading it all", async () => {
    let n = 0;
    let hungUp = false;
    const server = createHttpServer((_req, res) => {
      res.writeHead(200);
      res.on("close", () => (hungUp = n < 100));
      const chunk = "x".repeat(100_000);
      const push = () => {
        while (n++ < 100) if (!res.write(chunk)) return void res.once("drain", push);
        res.end();
      };
      push();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const { port } = server.address() as { port: number };
      app = createApp({
        repository: drizzleRepository(createSqliteDb(":memory:")),
        authorize: openAccess,
        choiceSources: { cities: { url: `http://lists.example.com:${port}/c?country={country}`, items: "data" } },
        webhooks: { outbound: { allowHttp: true, allowPrivate: true, resolve: async () => ["127.0.0.1"] } },
      });
      expect((await send("POST", "/surveys", remote)).status).toBe(201);
      const res = await ask("cities", { country: "bg" });
      expect(res.status).toBe(502);
      expect(JSON.stringify(await res.json())).toMatch(/could not be read/);
      await new Promise((r) => setTimeout(r, 50));
      expect(hungUp).toBe(true);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});

describe("test responses", () => {
  const poll = {
    schemaVersion: 1,
    id: "poll",
    title: "Poll",
    settings: { maxResponses: 3 },
    pages: [
      {
        id: "p",
        elements: [
          { id: "pick", type: "single-choice", title: "Pick", required: true, choices: [{ value: "a", label: "A" }, { value: "b", label: "B" }] },
          { id: "why", type: "text", title: "Why", visibleIf: { question: "pick", op: "eq", value: "a" }, required: true },
        ],
      },
    ],
  };
  const list = async (query = "") => (await (await send("GET", `/surveys/poll/responses?limit=500${query}`)).json()) as { items: { answers: Record<string, unknown>; meta?: Record<string, unknown> }[]; total: number };

  beforeEach(async () => {
    expect((await send("POST", "/surveys", poll)).status).toBe(201);
  });

  it("fills a survey with responses that follow its logic, and keeps them out of lists, exports and limits", async () => {
    const made = await send("POST", "/surveys/poll/test-responses", { count: 20, seed: "t1" });
    expect(made.status).toBe(201);
    expect((await made.json()).created).toBe(20);
    // Left out by default, so they can't fill up the survey or show in summaries.
    expect((await list()).total).toBe(0);
    expect((await (await send("GET", "/surveys/poll/responses/export?format=csv")).text()).trim().split("\n")).toHaveLength(1);
    expect((await send("POST", "/surveys/poll/responses", { answers: { pick: "b" } })).status).toBe(201);
    const only = await list("&test=only");
    expect(only.total).toBe(20);
    expect(only.items.every((r) => r.meta?.test === true)).toBe(true);
    for (const r of only.items) expect((r.answers.pick === "a") === (r.answers.why !== undefined)).toBe(true);
    expect((await list("&test=include")).total).toBe(21);
  });

  it("is repeatable by seed", async () => {
    await send("POST", "/surveys/poll/test-responses", { count: 5, seed: "same" });
    const key = async () => (await list("&test=only")).items.map((r) => JSON.stringify(r.answers)).sort();
    const one = await key();
    await send("DELETE", "/surveys/poll/responses?test=true");
    await send("POST", "/surveys/poll/test-responses", { count: 5, seed: "same" });
    expect(await key()).toEqual(one);
  });

  it("deletes only the test responses, and respondents can't mark theirs as tests", async () => {
    await send("POST", "/surveys/poll/test-responses", { count: 4 });
    const sent = await send("POST", "/surveys/poll/responses", { answers: { pick: "b" }, meta: { test: true } });
    expect(sent.status).toBe(201);
    expect((await sent.json()).meta?.test).toBeUndefined();
    const gone = await send("DELETE", "/surveys/poll/responses?test=true");
    expect(await gone.json()).toEqual({ deleted: 4 });
    expect((await list()).total).toBe(1);
    expect((await send("DELETE", "/surveys/poll/responses")).status).toBe(400);
    expect((await send("DELETE", "/surveys/nope/responses?test=true")).status).toBe(404);
    expect((await send("POST", "/surveys/nope/test-responses", { count: 1 })).status).toBe(404);
  });
});

describe("share helpers", () => {
  it("puts the title, description and address of the survey in the page's share tags, escaped", async () => {
    app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess, publicUrl: "https://forms.example.com/" });
    await send("POST", "/surveys", { ...survey, id: "share", title: "Tea <b>& coffee</b>", description: 'Tell us "what" you drink\nevery day' });
    const html = await (await send("GET", "/s/share")).text();
    expect(html).toContain('<meta property="og:title" content="Tea &#60;b&#62;&#38; coffee&#60;/b&#62;">');
    expect(html).toContain('<meta property="og:description" content="Tell us &#34;what&#34; you drink every day">');
    expect(html).toContain('<meta name="twitter:card" content="summary">');
    expect(html).toContain('<meta property="og:url" content="https://forms.example.com/s/share">');
    expect(html).not.toContain("<b>");
  });

  it("marks the page of a survey that has all its responses, so it opens on the full screen", async () => {
    await send("POST", "/surveys", { ...survey, id: "capped", settings: { maxResponses: 1 } });
    expect(await (await send("GET", "/s/capped")).text()).not.toContain("data-full");
    expect((await send("POST", "/surveys/capped/responses", { answers: { email: "a@b.co" } })).status).toBe(201);
    expect(await (await send("GET", "/s/capped")).text()).toMatch(/<body data-survey="capped" data-full>/);
    await send("POST", "/surveys", { ...survey, id: "uncapped" });
    expect(await (await send("GET", "/s/uncapped")).text()).not.toContain("data-full");
  });
  it("redirects a short link to the survey page, and 404s for an unknown survey", async () => {
    await send("POST", "/surveys", survey);
    const res = await send("GET", "/l/feedback");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("../s/feedback");
    expect((await send("GET", "/l/nope")).status).toBe(404);
  });
});

describe("survey versions", () => {
  const v1 = { schemaVersion: 1, id: "ver", title: "First", pages: [{ id: "p", elements: [{ id: "a", type: "text", title: "A", required: true }] }] };
  const v2 = { ...v1, title: "Second", pages: [{ id: "p", elements: [...v1.pages[0]!.elements, { id: "b", type: "text", title: "B", required: true }] }] };
  const titleOf = async (path: string) => (await (await send("GET", path)).json()).title;

  beforeEach(async () => {
    expect((await send("POST", "/surveys", v1)).status).toBe(201);
  });

  it("keeps showing the published version while the draft is edited, and each response records its version", async () => {
    const before = await (await send("POST", "/surveys/ver/responses", { answers: { a: "x" } })).json();
    expect(before.surveyVersion).toBeUndefined();
    const published = await send("POST", "/surveys/ver/publish", { note: "launch" });
    expect(published.status).toBe(201);
    expect(await published.json()).toMatchObject({ version: 1, note: "launch" });
    expect((await send("PUT", "/surveys/ver", v2)).status).toBe(200);
    // Respondents still get, and are checked against, the published survey.
    expect(await titleOf("/surveys/ver")).toBe("First");
    expect(await titleOf("/surveys/ver?draft=true")).toBe("Second");
    const first = await send("POST", "/surveys/ver/responses", { answers: { a: "x" } });
    expect(first.status).toBe(201);
    expect((await first.json()).surveyVersion).toBe(1);
    expect((await send("POST", "/surveys/ver/publish", {})).status).toBe(201);
    expect(await titleOf("/surveys/ver")).toBe("Second");
    expect((await send("POST", "/surveys/ver/responses", { answers: { a: "x" } })).status).toBe(400);
    const second = await send("POST", "/surveys/ver/responses", { answers: { a: "x", b: "y" } });
    expect((await second.json()).surveyVersion).toBe(2);
  });

  it("never changes an earlier version, and lists responses per version", async () => {
    await send("POST", "/surveys/ver/publish", {});
    await send("PUT", "/surveys/ver", v2);
    await send("POST", "/surveys/ver/responses", { answers: { a: "one" } });
    await send("POST", "/surveys/ver/publish", {});
    await send("PUT", "/surveys/ver", { ...v2, title: "Third, still a draft" });
    await send("POST", "/surveys/ver/responses", { answers: { a: "two", b: "z" } });
    expect(await titleOf("/surveys/ver/versions/1")).toBe("First");
    expect(await titleOf("/surveys/ver/versions/2")).toBe("Second");
    const list = (await (await send("GET", "/surveys/ver/versions")).json()) as { version: number }[];
    expect(list.map((v) => v.version)).toEqual([2, 1]);
    const only = async (n: number) => ((await (await send("GET", `/surveys/ver/responses?version=${n}`)).json()) as { items: { answers: { a: string } }[] }).items.map((r) => r.answers.a);
    expect(await only(1)).toEqual(["one"]);
    expect(await only(2)).toEqual(["two"]);
    expect((await send("GET", "/surveys/ver/versions/9")).status).toBe(404);
  });

  it("rolls back by publishing the old version again as a new one", async () => {
    await send("POST", "/surveys/ver/publish", {});
    await send("PUT", "/surveys/ver", v2);
    await send("POST", "/surveys/ver/publish", {});
    const back = await send("POST", "/surveys/ver/versions/1/rollback");
    expect(back.status).toBe(201);
    expect(await back.json()).toMatchObject({ version: 3, note: "Rolled back to version 1" });
    expect(await titleOf("/surveys/ver")).toBe("First");
    expect(await titleOf("/surveys/ver?draft=true")).toBe("First");
    expect(await titleOf("/surveys/ver/versions/2")).toBe("Second");
    expect((await send("POST", "/surveys/ver/versions/7/rollback")).status).toBe(404);
    expect((await send("POST", "/surveys/nope/publish", {})).status).toBe(404);
  });

  it("gives drafts only to editors", async () => {
    // Nobody can write here, so seed the survey straight into the repository.
    const repo = drizzleRepository(createSqliteDb(":memory:"));
    await repo.createSurvey(v1 as never);
    app = createApp({ repository: repo, authorize: (_c, r) => r.action !== "survey:write" });
    expect((await send("GET", "/surveys/ver")).status).toBe(200);
    expect((await send("GET", "/surveys/ver?draft=true")).status).toBe(403);
    expect((await send("POST", "/surveys/ver/publish", {})).status).toBe(403);
  });
});
// ── Collaborative editing (M67) ──

/** The events of a server-sent event stream, until `n` of them came (comments are left out). */
async function readEvents(res: Response, n: number): Promise<{ event: string; data: string; id?: string }[]> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const events: { event: string; data: string; id?: string }[] = [];
  let buffer = "";
  while (events.length < n) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    for (let end = buffer.indexOf("\n\n"); end >= 0; end = buffer.indexOf("\n\n")) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const lines = block.split("\n").filter((l) => !l.startsWith(":"));
      if (!lines.length) continue;
      const field = (name: string) => lines.filter((l) => l.startsWith(`${name}: `)).map((l) => l.slice(name.length + 2));
      events.push({ event: field("event")[0] ?? "message", data: field("data").join("\n"), ...(field("id").length ? { id: field("id")[0] } : {}) });
    }
  }
  await reader.cancel();
  return events;
}

/** A minimal `EventSource` over `fetch` streaming, for `liveSync` in tests. */
function eventSourceOver(fetcher: (url: string) => Promise<Response>) {
  return class {
    private listeners = new Map<string, ((e: { data: string }) => void)[]>();
    private reader?: ReadableStreamDefaultReader<Uint8Array>;
    private closed = false;
    constructor(url: string) {
      void this.run(url);
    }
    addEventListener(type: string, fn: (e: { data: string }) => void) {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
    }
    close() {
      this.closed = true;
      void this.reader?.cancel();
    }
    private async run(url: string) {
      const res = await fetcher(url);
      this.reader = res.body!.getReader();
      if (this.closed) return void this.reader.cancel();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await this.reader.read().catch(() => ({ value: undefined, done: true }));
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        for (let end = buffer.indexOf("\n\n"); end >= 0; end = buffer.indexOf("\n\n")) {
          const lines = buffer.slice(0, end).split("\n");
          buffer = buffer.slice(end + 2);
          const type = lines.find((l) => l.startsWith("event: "))?.slice(7) ?? "message";
          const data = lines.filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)).join("\n");
          if (lines.some((l) => l.startsWith("data: "))) for (const fn of this.listeners.get(type) ?? []) fn({ data });
        }
      }
    }
  };
}

describe("comments on elements", () => {
  it("lists, adds, replies to, resolves, edits and deletes comments", async () => {
    await send("POST", "/surveys", survey);
    expect(await (await send("GET", "/surveys/feedback/comments")).json()).toEqual({ comments: [] });
    const added = await send("POST", "/surveys/feedback/comments", { elementId: "score", text: "  Use 1-5?  " });
    expect(added.status).toBe(201);
    const comment = await added.json();
    expect(comment).toMatchObject({ surveyId: "feedback", elementId: "score", parentId: null, text: "Use 1-5?", authorId: null, resolvedAt: null });
    const reply = await (await send("POST", "/surveys/feedback/comments", { elementId: "score", parentId: comment.id, text: "Yes" })).json();
    expect(reply.parentId).toBe(comment.id);

    const resolved = await send("PATCH", `/surveys/feedback/comments/${comment.id}`, { resolved: true });
    expect(resolved.status).toBe(200);
    expect((await resolved.json()).resolvedAt).toEqual(expect.any(String));
    expect(await (await send("PATCH", `/surveys/feedback/comments/${comment.id}`, { text: "Use 1-7?", resolved: false })).json()).toMatchObject({ text: "Use 1-7?", resolvedAt: null });
    expect((await (await send("GET", "/surveys/feedback/comments")).json()).comments).toHaveLength(2);

    expect((await send("DELETE", `/surveys/feedback/comments/${comment.id}`)).status).toBe(204);
    expect((await (await send("GET", "/surveys/feedback/comments")).json()).comments).toEqual([]); // the reply went with it
    expect((await send("DELETE", `/surveys/feedback/comments/${comment.id}`)).status).toBe(404);
    expect((await send("PATCH", `/surveys/feedback/comments/${comment.id}`, { resolved: true })).status).toBe(404);
  });

  it("refuses bad comments and unknown surveys", async () => {
    await send("POST", "/surveys", survey);
    expect((await send("POST", "/surveys/feedback/comments", { text: "   " })).status).toBe(400);
    expect((await send("POST", "/surveys/feedback/comments", { text: "x".repeat(5001) })).status).toBe(400);
    expect((await send("POST", "/surveys/feedback/comments", { text: "Hi", parentId: "nope" })).status).toBe(400);
    expect((await send("POST", "/surveys/missing/comments", { text: "Hi" })).status).toBe(404);
    expect((await send("GET", "/surveys/missing/comments")).status).toBe(404);
    // A comment of one survey is not reachable through another.
    await send("POST", "/surveys", { ...survey, id: "other" });
    const { id } = await (await send("POST", "/surveys/feedback/comments", { text: "Hi" })).json();
    expect((await send("PATCH", `/surveys/other/comments/${id}`, { resolved: true })).status).toBe(404);
    expect((await send("DELETE", `/surveys/other/comments/${id}`)).status).toBe(404);
  });

  it("goes with the survey", async () => {
    await send("POST", "/surveys", survey);
    await send("POST", "/surveys/feedback/comments", { text: "Hi" });
    await send("DELETE", "/surveys/feedback");
    await send("POST", "/surveys", survey);
    expect(await (await send("GET", "/surveys/feedback/comments")).json()).toEqual({ comments: [] });
  });

  it("is documented in the OpenAPI spec, with the live routes", async () => {
    const spec = await (await send("GET", "/openapi.json")).json();
    expect(Object.keys(spec.paths["/surveys/{id}/comments"])).toEqual(expect.arrayContaining(["get", "post"]));
    expect(Object.keys(spec.paths["/surveys/{id}/comments/{commentId}"])).toEqual(expect.arrayContaining(["patch", "delete"]));
    expect(spec.paths["/surveys/{id}/live"].get.responses["200"].content).toHaveProperty(["text/event-stream"]);
    expect(spec.paths["/surveys/{id}/live"].post.requestBody.content["application/json"].schema).toEqual({ $ref: "#/components/schemas/LiveChange" });
    expect(spec.components.schemas).toHaveProperty("SurveyOp");
  });
});

describe("comments and live editing with users and workspaces", () => {
  const SECRET = "session-secret-for-tests";
  const ORIGIN = "http://kvesto.test";
  const cookieFor = (sub: string, role: Role = "editor") => {
    const body = Buffer.from(JSON.stringify({ sub, email: `${sub}@example.com`, name: sub, role, exp: Math.floor(Date.now() / 1000) + 86_400 })).toString("base64url");
    return { cookie: `kvesto_session=${body}.${createHmac("sha256", purposeKey(SECRET, "session")).update(body).digest("base64url")}` };
  };
  const setup = () => {
    const repository = drizzleRepository(createSqliteDb(":memory:"));
    const app = createApp({ repository, publicUrl: ORIGIN, authorize: anyAuthorize(userAuth({ store: repository, sessionSecret: SECRET }), tokenAuth({ store: repository, workspaces: repository })) });
    const as = (who: { cookie: string }) => (method: string, path: string, body?: unknown, workspace?: string) =>
      app.request(`${ORIGIN}${path}`, {
        method,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        headers: { "content-type": "application/json", origin: ORIGIN, cookie: who.cookie, ...(workspace ? { "x-kvesto-workspace": workspace } : {}) },
      });
    /** `sub` makes a workspace with `surveyId` in it; the others join it with their roles. */
    const team = async (sub: string, surveyId: string, members: Record<string, Role> = {}) => {
      const owner = as(cookieFor(sub));
      const ws = (await (await owner("POST", "/workspaces", { name: `${sub} team` })).json()) as { id: string };
      expect((await owner("POST", "/surveys", { ...survey, id: surveyId }, ws.id)).status).toBe(201);
      const people: Record<string, ReturnType<typeof as>> = {};
      for (const [member, role] of Object.entries(members)) {
        const { token } = await (await owner("POST", `/workspaces/${ws.id}/invitations`, { email: `${member}@example.com`, role })).json();
        people[member] = as(cookieFor(member, "viewer"));
        expect((await people[member]!("POST", "/invitations/accept", { token })).status).toBe(200);
      }
      return { owner, people, ws: ws.id };
    };
    return { app, repository, as, team };
  };

  it("lets editors comment, viewers read, only the author or an owner change or delete, and no one from another workspace in", async () => {
    const { app, team } = setup();
    const { owner, people } = await team("ann", "s", { bob: "editor", eve: "editor", vic: "viewer" });
    const [bob, eve, vic] = [people.bob!, people.eve!, people.vic!];
    const made = await bob("POST", "/surveys/s/comments", { elementId: "email", text: "Required?" });
    expect(made.status).toBe(201);
    const comment = await made.json();
    expect(comment).toMatchObject({ authorName: "bob", authorId: expect.any(String) });

    // Comments are about the draft: for editors, not viewers, and never public like the survey itself.
    expect((await (await eve("GET", "/surveys/s/comments")).json()).comments).toHaveLength(1);
    expect((await vic("GET", "/surveys/s/comments")).status).toBe(403);
    expect((await app.request(`${ORIGIN}/surveys/s/comments`)).status).toBe(401);
    expect((await vic("POST", "/surveys/s/comments", { text: "Me too" })).status).toBe(403);
    expect((await vic("PATCH", `/surveys/s/comments/${comment.id}`, { resolved: true })).status).toBe(403);

    // Another editor may resolve it, not reword or delete it.
    expect((await eve("PATCH", `/surveys/s/comments/${comment.id}`, { resolved: true })).status).toBe(200);
    expect((await eve("PATCH", `/surveys/s/comments/${comment.id}`, { text: "Changed" })).status).toBe(403);
    expect((await eve("DELETE", `/surveys/s/comments/${comment.id}`)).status).toBe(403);
    expect((await bob("PATCH", `/surveys/s/comments/${comment.id}`, { text: "Required, really?" })).status).toBe(200);
    expect((await owner("PATCH", `/surveys/s/comments/${comment.id}`, { text: "Owner's edit" })).status).toBe(200);

    const { owner: carl } = await team("carl", "c-survey");
    expect((await carl("GET", "/surveys/s/comments")).status).toBe(403);
    expect((await carl("POST", "/surveys/s/comments", { text: "Sneaky" })).status).toBe(403);
    expect((await carl("DELETE", `/surveys/s/comments/${comment.id}`)).status).toBe(403);
    expect((await carl("GET", "/surveys/s/live")).status).toBe(403);
    expect((await carl("POST", "/surveys/s/live", { clientId: "c", changeId: "1", ops: [] })).status).toBe(403);

    expect((await owner("DELETE", `/surveys/s/comments/${comment.id}`)).status).toBe(204);
  });

  it("streams live changes to an editor with only the session cookie, and refuses viewers", async () => {
    const { app, team } = setup();
    const { owner, people } = await team("ann", "s", { bob: "editor", vic: "viewer" });
    const vic = people.vic!;
    expect((await vic("POST", "/surveys/s/live", { clientId: "v", changeId: "1", ops: [{ op: "survey", key: "title", value: "Viewer's" }] })).status).toBe(403);
    expect((await vic("GET", "/surveys/s/live")).status).toBe(403);
    expect((await app.request(`${ORIGIN}/surveys/s/live`)).status).toBe(401);
    // What an EventSource sends: the cookie, no other headers.
    const stream = await app.request(`${ORIGIN}/surveys/s/live?since=0`, { headers: { cookie: cookieFor("bob").cookie } });
    expect(stream.status).toBe(200);
    expect(stream.headers.get("content-type")).toMatch(/^text\/event-stream/);
    expect((await owner("POST", "/surveys/s/live", { clientId: "a", changeId: "1", ops: [{ op: "survey", key: "title", value: "Renamed" }] })).status).toBe(200);
    const [event] = await readEvents(stream, 1);
    expect(event).toMatchObject({ event: "change", id: expect.stringMatching(/^[\w-]+:1$/) });
    expect(JSON.parse(event!.data)).toEqual({ clientId: "a", changeId: "1", ops: [{ op: "survey", key: "title", value: "Renamed" }], seq: 1 });
  });

  it("ends an editor's stream once they are no longer allowed to see the draft", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const { app, team } = setup();
      const { owner, people, ws } = await team("ann", "s", { bob: "editor", eve: "editor" });
      const open = (who: string) => app.request(`${ORIGIN}/surveys/s/live?since=0`, { headers: { cookie: cookieFor(who).cookie } });
      const [bobs, eves] = [await open("bob"), await open("eve")];
      const bob = ((await (await people.bob!("GET", "/me")).json()) as { user: { id: string } }).user.id;
      expect((await owner("DELETE", `/workspaces/${ws}/members/${bob}`)).status).toBe(204);
      // Access is checked again with each keep-alive.
      await vi.advanceTimersByTimeAsync(25_000);
      expect((await owner("POST", "/surveys/s/live", { clientId: "a", changeId: "1", ops: [{ op: "survey", key: "title", value: "After" }] })).status).toBe(200);
      expect(await readEvents(bobs, 1)).toEqual([]);
      expect(await readEvents(eves, 1)).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("takes a limited number of streams per survey", async () => {
    const { app, team } = setup();
    await team("ann", "s");
    const open = () => app.request(`${ORIGIN}/surveys/s/live`, { headers: { cookie: cookieFor("ann").cookie } });
    const streams = [];
    for (let i = 0; i < 100; i++) streams.push(await open());
    expect(streams.every((r) => r.status === 200)).toBe(true);
    const refused = await open();
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("30");
    // One that ends makes room.
    await streams[0]!.body!.cancel();
    await new Promise((r) => setTimeout(r, 20));
    expect((await open()).status).toBe(200);
  });
});

describe("live co-editing", () => {
  const titleOf = (id: string, title: string) => ({ op: "element" as const, id, props: { title } });

  it("orders concurrent changes, applies them all to the draft and streams them in order", async () => {
    await send("POST", "/surveys", survey);
    const [a, b] = await Promise.all([
      send("POST", "/surveys/feedback/live", { clientId: "a", changeId: "1", ops: [titleOf("email", "Your email")] }),
      send("POST", "/surveys/feedback/live", { clientId: "b", changeId: "1", ops: [titleOf("score", "Your score"), { op: "survey", key: "description", value: "New" }] }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([(await a.json()).seq, (await b.json()).seq].sort()).toEqual([1, 2]);
    const draft = await (await send("GET", "/surveys/feedback?draft=true")).json();
    expect(draft.pages[0].elements.map((e: { title: string }) => e.title)).toEqual(["Your email", "Your score"]);
    expect(draft.description).toBe("New");

    const events = await readEvents(await send("GET", "/surveys/feedback/live?since=0"), 2);
    // Event ids are `<epoch>:<seq>`; the seq in the change stays a number.
    const epoch = (await send("GET", "/surveys/feedback?draft=true")).headers.get("x-kvesto-live-seq")!.split(":")[0]!;
    expect(events.map((e) => [e.event, e.id])).toEqual([["change", `${epoch}:1`], ["change", `${epoch}:2`]]);
    expect(events.map((e) => JSON.parse(e.data).seq)).toEqual([1, 2]);
    // Only what came after `since`.
    const later = await readEvents(await send("GET", `/surveys/feedback/live?since=${epoch}:1`), 1);
    expect(JSON.parse(later[0]!.data).seq).toBe(2);
  });

  it("tells an editor loading the draft the seq it is at, so it can listen from there", async () => {
    await send("POST", "/surveys", survey);
    const first = (await send("GET", "/surveys/feedback?draft=true")).headers.get("x-kvesto-live-seq")!;
    expect(first).toMatch(/^[\w-]+:0$/);
    const epoch = first.split(":")[0];
    // A draft loaded while a change is being stored comes with the seq that change gets.
    const [, loaded] = await Promise.all([
      send("POST", "/surveys/feedback/live", { clientId: "a", changeId: "1", ops: [titleOf("email", "Your email")] }),
      send("GET", "/surveys/feedback?draft=true"),
    ]);
    const draft = await loaded.json();
    expect(loaded.headers.get("x-kvesto-live-seq")).toBe(`${epoch}:${draft.pages[0].elements[0].title === "Your email" ? 1 : 0}`);
    expect((await send("GET", "/surveys/feedback?draft=true")).headers.get("x-kvesto-live-seq")).toBe(`${epoch}:1`);
    // Respondents' copy doesn't have it.
    expect((await app.request("/surveys/feedback")).headers.get("x-kvesto-live-seq")).toBeNull();
  });

  it("applies a retried change once", async () => {
    await send("POST", "/surveys", survey);
    const change = { clientId: "a", changeId: "7", ops: [{ op: "add", id: "extra", value: { id: "extra", type: "text", title: "Extra" }, container: { page: "p1" }, after: null }] };
    expect(await (await send("POST", "/surveys/feedback/live", change)).json()).toEqual({ seq: 1 });
    expect(await (await send("POST", "/surveys/feedback/live", change)).json()).toEqual({ seq: 1 });
    expect(await (await send("POST", "/surveys/feedback/live", { ...change, changeId: "8", ops: [] })).json()).toEqual({ seq: 2 });
    const draft = await (await send("GET", "/surveys/feedback?draft=true")).json();
    expect(draft.pages[0].elements.map((e: { id: string }) => e.id)).toEqual(["extra", "email", "score"]);
  });

  it("refuses a change that would make the survey invalid, without a sequence number", async () => {
    await send("POST", "/surveys", survey);
    const bad = await send("POST", "/surveys/feedback/live", { clientId: "a", changeId: "1", ops: [{ op: "survey", key: "schemaVersion", value: "one" }] });
    expect(bad.status).toBe(422);
    expect(await bad.json()).toMatchObject({ error: expect.any(String), issues: [expect.objectContaining({ path: ["schemaVersion"] })] });
    expect((await send("POST", "/surveys/feedback/live", { clientId: "a", changeId: "2", ops: [{ op: "survey", key: "id", value: "stolen" }] })).status).toBe(422);
    expect((await send("POST", "/surveys/feedback/live", { clientId: "a", changeId: "3", ops: [{ op: "element", id: "email", props: { title: "Mail" } }] })).status).toBe(200);
    expect((await (await send("GET", "/surveys/feedback?draft=true")).json()).schemaVersion).toBe(1);
    const [only] = await readEvents(await send("GET", "/surveys/feedback/live?since=0"), 1);
    expect(JSON.parse(only!.data)).toMatchObject({ changeId: "3", seq: 1 });
    // Not a valid change at all, and a key that would reach a prototype.
    expect((await send("POST", "/surveys/feedback/live", { clientId: "a", changeId: "4", ops: [{ op: "explode" }] })).status).toBe(400);
    const proto = await send("POST", "/surveys/feedback/live", { clientId: "a", changeId: "5", ops: [{ op: "element", id: "email", props: JSON.parse('{"__proto__":{"polluted":1}}') }] });
    expect([200, 400]).toContain(proto.status);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    const email = (await (await send("GET", "/surveys/feedback?draft=true")).json()).pages[0].elements[0];
    expect(Object.getPrototypeOf(email)).toBe(Object.prototype);
    expect(email.polluted).toBeUndefined();
    // Every name that an object already has through its prototype is refused as a key.
    for (const [i, key] of ["toString", "hasOwnProperty", "constructor", "prototype"].entries()) {
      const r = await send("POST", "/surveys/feedback/live", { clientId: "a", changeId: `p${i}`, ops: [{ op: "survey", key, value: 1 }] });
      expect(r.status, key).toBe(400);
    }
    expect((await send("POST", "/surveys/missing/live", { clientId: "a", changeId: "6", ops: [] })).status).toBe(404);
    expect((await send("GET", "/surveys/missing/live")).status).toBe(404);
  });

  it("tells a client to reload when it is too far behind or ahead", async () => {
    await send("POST", "/surveys", survey);
    await send("POST", "/surveys/feedback/live", { clientId: "a", changeId: "1", ops: [titleOf("email", "One")] });
    const epoch = (await send("GET", "/surveys/feedback?draft=true")).headers.get("x-kvesto-live-seq")!.split(":")[0]!;
    // A `since` ahead of this process gets a reset with where the server is.
    const [reset] = await readEvents(await send("GET", `/surveys/feedback/live?since=${epoch}:40`), 1);
    expect(reset).toMatchObject({ event: "reset" });
    expect(JSON.parse(reset!.data)).toEqual({ seq: 1, epoch });
    // So does one without an epoch, or from another one (before a restart): its seq numbers are not this process's.
    expect((await readEvents(await send("GET", "/surveys/feedback/live?since=1"), 1))[0]).toMatchObject({ event: "reset" });
    expect((await readEvents(await send("GET", "/surveys/feedback/live?since=old:1"), 1))[0]).toMatchObject({ event: "reset" });
    expect((await readEvents(await send("GET", "/surveys/feedback/live?since=old:0"), 1))[0]).toMatchObject({ event: "reset" });
    // A reconnecting EventSource's Last-Event-ID wins over the `since` in its URL.
    await send("POST", "/surveys/feedback/live", { clientId: "a", changeId: "2", ops: [titleOf("email", "Two")] });
    const resumed = await app.request("/surveys/feedback/live?since=0", { headers: { "last-event-id": `${epoch}:1` } });
    expect(JSON.parse((await readEvents(resumed, 1))[0]!.data).seq).toBe(2);
    const restarted = await app.request(`/surveys/feedback/live?since=${epoch}:0`, { headers: { "last-event-id": "old:2" } });
    expect((await readEvents(restarted, 1))[0]).toMatchObject({ event: "reset" });
    expect((await send("GET", "/surveys/feedback/live?since=nonsense")).status).toBe(400);
    // Older than the changes kept.
    const hub = liveHub({ buffer: 3 });
    for (let i = 1; i <= 5; i++) await hub.submit("s", { clientId: "a", changeId: `${i}`, ops: [] }, async () => null);
    const at = (seq: number) => ({ epoch: hub.epochOf("s"), seq });
    expect(hub.listen("s", at(1), () => {})).toMatchObject({ reset: 5, backlog: [] });
    expect(hub.listen("s", at(2), () => {}).backlog.map((c) => c.seq)).toEqual([3, 4, 5]);
    // A new process (or a channel forgotten while idle) starts a new epoch, so the same seq is not taken for its own.
    const next = liveHub({ buffer: 3 });
    for (let i = 1; i <= 5; i++) await next.submit("s", { clientId: "a", changeId: `${i}`, ops: [] }, async () => null);
    expect(next.epochOf("s")).not.toBe(hub.epochOf("s"));
    expect(next.listen("s", at(4), () => {})).toMatchObject({ reset: 5, backlog: [] });
  });

  it("puts a saved survey and a rollback between the live changes, and streams what they changed", async () => {
    await send("POST", "/surveys", survey);
    const loaded = await send("GET", "/surveys/feedback?draft=true");
    let state = (await loaded.json()) as Parameters<typeof applyOps>[0];
    const stream = await send("GET", `/surveys/feedback/live?since=${loaded.headers.get("x-kvesto-live-seq")}`);
    // A live change, then a save from an editor that didn't have it yet, then another live change.
    expect((await send("POST", "/surveys/feedback/live", { clientId: "a", changeId: "1", ops: [titleOf("email", "Live")] })).status).toBe(200);
    const saved = { ...survey, description: "Saved", pages: [{ ...survey.pages[0], elements: [survey.pages[0].elements[1]] }] };
    expect((await send("PUT", "/surveys/feedback", saved)).status).toBe(200);
    expect((await send("POST", "/surveys/feedback/live", { clientId: "a", changeId: "2", ops: [titleOf("score", "After")] })).status).toBe(200);
    const events = await readEvents(stream, 3);
    expect(events.map((e) => [JSON.parse(e.data).clientId, JSON.parse(e.data).seq])).toEqual([["a", 1], ["kvesto-server", 2], ["a", 3]]);
    for (const e of events) state = applyOps(state, JSON.parse(e.data).ops);
    const draft = await (await send("GET", "/surveys/feedback?draft=true")).json();
    expect(state).toEqual(draft);
    expect(draft).toMatchObject({ description: "Saved", pages: [{ elements: [{ id: "score", title: "After" }] }] });

    // A rollback too.
    expect((await send("POST", "/surveys/feedback/publish", {})).status).toBe(201);
    expect((await send("POST", "/surveys/feedback/live", { clientId: "a", changeId: "3", ops: [{ op: "survey", key: "title", value: "Later" }] })).status).toBe(200);
    const listening = await send("GET", `/surveys/feedback/live?since=${(await send("GET", "/surveys/feedback?draft=true")).headers.get("x-kvesto-live-seq")}`);
    expect((await send("POST", "/surveys/feedback/versions/1/rollback")).status).toBe(201);
    const [rollback] = await readEvents(listening, 1);
    state = applyOps({ ...draft, title: "Later" }, JSON.parse(rollback!.data).ops);
    expect(state).toEqual(await (await send("GET", "/surveys/feedback?draft=true")).json());
    expect(state.title).toBe(survey.title);
  });

  it("keeps two editors in step through liveSync", async () => {
    await send("POST", "/surveys", survey);
    const fetcher = async (url: string | URL | Request, init?: RequestInit) => app.request(String(url), init);
    const EventSource = eventSourceOver(async (url) => app.request(url)) as unknown as typeof globalThis.EventSource;
    const editors = ["a", "b"].map((name) => {
      let state = survey as unknown as Parameters<typeof applyOps>[0];
      const got: number[] = [];
      const sync = liveSync({ baseUrl: "http://localhost", surveyId: "feedback", since: 0, fetch: fetcher as typeof fetch, EventSource });
      const stop = sync.subscribe((change) => {
        state = applyOps(state, change.ops);
        got.push(change.seq);
      });
      return { name, sync, stop, got, state: () => state };
    });
    const [a, b] = editors as [(typeof editors)[0], (typeof editors)[0]];
    await Promise.all([
      a.sync.send({ clientId: "a", changeId: "1", ops: [titleOf("email", "A's email")] }),
      b.sync.send({ clientId: "b", changeId: "1", ops: [titleOf("score", "B's score")] }),
      a.sync.send({ clientId: "a", changeId: "2", ops: [{ op: "remove", id: "score" }] }),
    ]);
    await vi.waitFor(() => expect([a.got.length, b.got.length]).toEqual([3, 3]));
    expect(a.got).toEqual([1, 2, 3]);
    expect(b.got).toEqual([1, 2, 3]);
    expect(a.state()).toEqual(b.state());
    const draft = await (await send("GET", "/surveys/feedback?draft=true")).json();
    expect(a.state().pages[0]!.elements.map((e) => e.id)).toEqual(draft.pages[0].elements.map((e: { id: string }) => e.id));
    expect(draft.pages[0].elements.map((e: { id: string; title: string }) => [e.id, e.title])).toEqual([["email", "A's email"]]);
    // A refused change is an error for the sender.
    await expect(a.sync.send({ clientId: "a", changeId: "3", ops: [{ op: "survey", key: "schemaVersion", value: "x" }] })).rejects.toMatchObject({ status: 422 });
    for (const e of editors) e.stop();
  });
});

describe("sign-in with OpenID Connect", () => {
  it("is documented in the OpenAPI spec once its routes are mounted", async () => {
    const login = oidcLogin({ issuer: "http://idp.test", clientId: "c", redirectUri: "http://kvesto.test/auth/callback", sessionSecret: "session-secret-for-tests", role: () => "viewer" });
    const app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: login.authorize });
    app.route("/", login.routes);
    const spec = await (await app.request("http://kvesto.test/openapi.json")).json();
    expect(Object.keys(spec.paths["/auth/login"])).toEqual(["get"]);
    expect(Object.keys(spec.paths["/auth/callback"])).toEqual(["get"]);
    expect(Object.keys(spec.paths["/auth/me"])).toEqual(["get"]);
    expect(Object.keys(spec.paths["/auth/logout"])).toEqual(["post"]);
    expect(spec.paths["/auth/login"].get.responses).toHaveProperty("302");
    expect(spec.components.schemas).toHaveProperty("OidcSession");
    // Not on a server that does not mount them.
    expect((await (await send("GET", "/openapi.json")).json()).paths).not.toHaveProperty(["/auth/login"]);
  });
});

describe("question ids that are Object.prototype names (S26)", () => {
  const proto = {
    schemaVersion: 1,
    id: "proto",
    title: "Prototype ids",
    pages: [
      {
        id: "constructor",
        elements: [
          { id: "constructor", type: "text", title: "Name" },
          { id: "__proto__", type: "single-choice", title: "Pick", required: true, choices: [{ value: "toString", label: "To string" }, { value: "valueOf", label: "Value of" }] },
          { id: "toString", type: "text", title: "Why {__proto__}?", visibleIf: { question: "__proto__", op: "eq", value: "toString" } },
          { id: "hasOwnProperty", type: "matrix", title: "Rate", rows: [{ value: "__proto__", label: "Row P" }], columns: [{ value: "constructor", label: "C" }] },
        ],
      },
    ],
  };
  // Raw JSON: an object literal with a `__proto__` key would set the prototype instead.
  const post = (json: string) => app.request("/surveys/proto/responses", { method: "POST", body: json, headers: { "content-type": "application/json" } });

  it("validates, stores, lists, sums up and exports the answers", async () => {
    expect((await send("POST", "/surveys", proto)).status).toBe(201);
    const missing = await post('{"answers":{"constructor":"Ann"}}');
    expect(missing.status).toBe(400);
    expect((await missing.json()).issues.map((i: { path: string[] }) => i.path.join("."))).toEqual(["answers.__proto__"]);
    expect((await post('{"answers":{"__proto__":"nope"}}')).status).toBe(400);
    expect((await post('{"answers":{"__proto__":"valueOf"}}')).status).toBe(201);
    // The list is newest first: two responses of one millisecond would be ordered by their random ids.
    await new Promise((r) => setTimeout(r, 3));
    const full = await post('{"answers":{"__proto__":"toString","constructor":"Ann","toString":"why","hasOwnProperty":{"__proto__":"constructor"}}}');
    expect(full.status).toBe(201);

    const { items } = (await (await send("GET", "/surveys/proto/responses")).json()) as { items: SurveyResponse[] };
    expect(items.map((r) => JSON.stringify(r.answers))).toEqual([
      '{"constructor":"Ann","__proto__":"toString","toString":"why","hasOwnProperty":{"__proto__":"constructor"}}',
      '{"__proto__":"valueOf"}',
    ]);

    const body = await (await send("GET", "/surveys/proto/summary")).json();
    expect(body.total).toBe(2);
    const pick = body.questions.find((q: { question: { id: string } }) => q.question.id === "__proto__");
    expect(pick.counts.map((c: { count: number }) => c.count)).toEqual([1, 1]);
    expect(body.questions.find((q: { question: { id: string } }) => q.question.id === "constructor").answered).toBe(1);
    expect((await (await send("GET", "/surveys/proto/summary?answer=__proto__:valueOf")).json()).total).toBe(1);

    const csv = await (await send("GET", "/surveys/proto/responses.csv")).text();
    expect(csv.split("\r\n")[0]).toBe("id,submitted,status,Name,Pick,Why {__proto__}?,Rate: Row P");
    expect(csv).toContain(",Ann,To string,why,C");
    expect(csv).toContain(",,Value of,,");
    expect(csv).not.toMatch(/function|\[object/);
    expect(({} as Record<string, unknown>).toString).toBe(Object.prototype.toString);
  });

  it("mails the answers and counts quotas named like Object.prototype names", async () => {
    const mails: { text: string }[] = [];
    app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess, sendMail: (m) => void mails.push(m) });
    const quotas = [{ id: "toString", name: "T", when: { question: "__proto__", op: "eq", value: "toString" }, limit: 5, action: "end" }];
    expect((await send("POST", "/surveys", { ...proto, quotas, settings: { notify: { to: ["owner@example.com"] } } })).status).toBe(201);
    expect((await post('{"answers":{"__proto__":"valueOf"}}')).status).toBe(201);
    await vi.waitFor(() => expect(mails).toHaveLength(1));
    expect(mails[0]!.text).toContain("Pick: Value of");
    expect(mails[0]!.text).not.toMatch(/function|\[object/);
    const { items } = await (await send("GET", "/surveys/proto/quotas")).json();
    expect(items).toMatchObject([{ id: "toString", count: 0, full: false }]);
  });
});
