import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiKeyAuth, createApp, createSqliteDb, drizzleRepository, openAccess, type KvestoAction } from "../src/index.js";
import { unregisterQuestionType } from "@kvesto/core";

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

describe("documentation", () => {
  it("serves an OpenAPI 3.1 document covering every route", async () => {
    const res = await send("GET", "/openapi.json");
    expect(res.status).toBe(200);
    const doc = await res.json();
    expect(doc.openapi).toBe("3.1.0");
    expect(Object.keys(doc.paths).sort()).toEqual(
      [
        "/health",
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

  it("accepts a timed-out submission without required answers only when the survey has a time limit", async () => {
    await send("POST", "/surveys", quiz);
    const late = { answers: { q2: "yes" }, meta: { quiz: { timedOut: true } } };
    expect((await send("POST", "/surveys/quiz/responses", late)).status).toBe(400);
    await send("PUT", "/surveys/quiz", { ...quiz, settings: { quiz: { timeLimit: 60 } } });
    const ok = await send("POST", "/surveys/quiz/responses", late);
    expect(ok.status).toBe(201);
    expect((await ok.json()).meta.quiz).toMatchObject({ score: 1, timedOut: true, released: true });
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

describe("CSV export", () => {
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
