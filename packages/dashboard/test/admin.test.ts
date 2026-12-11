import { flushSync, mount, unmount } from "svelte";
import { describe, expect, it } from "vitest";
import { memoryStorage } from "@kvesto/core";
import { ApiTokens, AuditLog, Members, SurveyResults, mountDashboard } from "../src/lib/index.js";

const settle = async () => {
  for (let i = 0; i < 3; i++) {
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
  }
};

/** A fake Kvesto server: answers by "METHOD path" (without the query) and records every call. */
function fakeServer(routes: Record<string, (url: URL, body: unknown) => Response | unknown>) {
  const calls: { method: string; url: URL; body: unknown; headers: Record<string, string> }[] = [];
  const fetch = (async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body, headers: init.headers as Record<string, string> });
    const route = routes[`${method} ${url.pathname.replace(/^\/api/, "")}`];
    if (!route) return new Response(JSON.stringify({ error: "nope" }), { status: 404 });
    const out = route(url, body);
    return out instanceof Response ? out : new Response(JSON.stringify(out), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof globalThis.fetch;
  return { calls, api: { baseUrl: "http://kv.test/api/", fetch } };
}

const button = (root: Element, text: string) => [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === text)!;
const input = (root: Element, label: string) =>
  [...root.querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith(label))!.querySelector<HTMLInputElement>("input, select")!;
const enter = (el: HTMLInputElement, value: string, event = "input") => {
  el.value = value;
  el.dispatchEvent(new Event(event, { bubbles: true }));
  flushSync();
};
const submit = (root: Element) => root.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

describe("admin sections", () => {
  it("shows tokens and the audit log only with an API", async () => {
    const plain = document.createElement("div");
    const first = mountDashboard(plain, { storage: memoryStorage() });
    await settle();
    expect(plain.querySelector(".kv-dash-sections")).toBeNull();
    first.destroy();

    const { api } = fakeServer({ "GET /tokens": () => ({ items: [] }), "GET /audit": () => ({ items: [] }) });
    const target = document.createElement("div");
    const dash = mountDashboard(target, { storage: memoryStorage(), api });
    await settle();
    button(target, "API tokens").click();
    await settle();
    expect(target.querySelector("h1")?.textContent).toBe("API tokens");
    button(target, "Audit log").click();
    await settle();
    expect(target.querySelector("h1")?.textContent).toBe("Audit log");
    button(target, "Surveys").click();
    await settle();
    expect(target.querySelector("h1")?.textContent).toBe("Surveys");
    dash.destroy();
  });
});

describe("API tokens", () => {
  it("creates a token and shows it once, lists tokens and revokes one after a second press", async () => {
    const items = [
      { id: "t1", name: "CI", actions: ["survey:read"], surveyIds: null as string[] | null, expiresAt: null as string | null, createdAt: "2026-01-01T00:00:00Z", lastUsedAt: null, revokedAt: null as string | null },
    ];
    const server = fakeServer({
      "GET /tokens": () => ({ items }),
      "POST /tokens": (_u, body) => {
        const b = body as { name: string; surveyIds?: string[] };
        const t = { id: "t2", name: b.name, actions: ["response:read"], surveyIds: b.surveyIds ?? null, expiresAt: "2099-01-01T00:00:00Z", createdAt: "", lastUsedAt: null, revokedAt: null };
        items.unshift(t);
        return new Response(JSON.stringify({ ...t, token: "kv_secret" }), { status: 201 });
      },
      "DELETE /tokens/t1": () => {
        items.find((t) => t.id === "t1")!.revokedAt = "2026-02-01T00:00:00Z";
        return new Response(null, { status: 204 });
      },
    });
    const target = document.createElement("div");
    const view = mount(ApiTokens, { target, props: { api: server.api } });
    await settle();
    expect(target.querySelector("tbody")!.textContent).toContain("CI");

    enter(input(target, "Name"), "Reports");
    enter(input(target, "Role"), "analyst", "change");
    enter(input(target, "Surveys"), "a, b");
    enter(input(target, "Expires after"), "30");
    submit(target);
    await settle();
    expect(server.calls.find((c) => c.method === "POST")!.body).toEqual({ name: "Reports", role: "analyst", surveyIds: ["a", "b"], expiresInDays: 30 });
    expect(target.querySelector<HTMLInputElement>(".kv-dash-token-value")!.value).toBe("kv_secret");
    expect(target.querySelector("tbody")!.textContent).toContain("Reports");
    button(target, "Done").click();
    flushSync();
    expect(target.querySelector(".kv-dash-token-value")).toBeNull();

    const revoke = target.querySelector<HTMLButtonElement>('[aria-label="Revoke CI"]')!;
    revoke.click();
    flushSync();
    expect(server.calls.some((c) => c.method === "DELETE")).toBe(false);
    expect(revoke.textContent).toBe("Really revoke?");
    revoke.click();
    await settle();
    expect(server.calls.filter((c) => c.method === "DELETE").map((c) => c.url.pathname)).toEqual(["/api/tokens/t1"]);
    expect(target.querySelector('[aria-label="Revoke CI"]')).toBeNull();
    expect(target.querySelector("tbody")!.textContent).toContain("Revoked");
    unmount(view);
  });

  it("shows the server's refusal", async () => {
    const server = fakeServer({ "GET /tokens": () => new Response(JSON.stringify({ error: "Needs token:manage" }), { status: 403 }) });
    const target = document.createElement("div");
    const view = mount(ApiTokens, { target, props: { api: server.api } });
    await settle();
    expect(target.querySelector(".kv-dash-error")!.textContent).toBe("Not allowed (403): Needs token:manage.");
    unmount(view);
  });
});

describe("audit log", () => {
  const entry = (seq: number) => ({
    seq,
    at: `2026-03-0${seq}T10:00:00.000Z`,
    actor: "key:admin",
    action: "survey:write",
    method: "PUT",
    path: "/surveys/s",
    surveyId: "s",
    status: 200,
    ip: "1.2.3.4",
    requestId: `r${seq}`,
    hash: "h",
  });

  it("filters, pages with `after` and links the CSV with the same filters", async () => {
    const server = fakeServer({
      "GET /audit": (url) => (url.searchParams.get("after") ? { items: [entry(3)] } : { items: [entry(1), entry(2)], nextAfter: 2 }),
      "GET /audit.csv": () => new Response("seq,at\n1,x\n", { status: 200, headers: { "content-type": "text/csv" } }),
    });
    const api = { ...server.api, headers: { authorization: "Bearer k" } };
    const target = document.createElement("div");
    const view = mount(AuditLog, { target, props: { api, pageSize: 2 } });
    await settle();
    expect(target.querySelectorAll("tbody tr")).toHaveLength(2);

    enter(input(target, "Actor"), "key:admin");
    enter(input(target, "Survey"), "s");
    enter(input(target, "From"), "2026-03-01", "change");
    enter(input(target, "To"), "2026-03-31", "change");
    // Typing doesn't reload; searching does.
    expect(server.calls).toHaveLength(1);
    submit(target);
    await settle();
    const last = () => server.calls.at(-1)!;
    expect(Object.fromEntries(last().url.searchParams)).toEqual({ actor: "key:admin", surveyId: "s", from: "2026-03-01", to: "2026-03-31T23:59:59.999Z", limit: "2" });
    expect(last().headers.authorization).toBe("Bearer k");

    button(target, "Load more").click();
    await settle();
    expect(last().url.searchParams.get("after")).toBe("2");
    expect([...target.querySelectorAll("tbody tr td:first-child")].map((td) => td.textContent)).toEqual(["1", "2", "3"]);
    expect(button(target, "Load more")).toBeUndefined();

    const link = target.querySelector<HTMLAnchorElement>(".kv-dash-csv")!;
    expect(link.getAttribute("href")).toBe("http://kv.test/api/audit.csv?actor=key%3Aadmin&surveyId=s&from=2026-03-01&to=2026-03-31T23%3A59%3A59.999Z");
    // With a bearer key the link can't send it, so the file is fetched with the headers.
    const created: Blob[] = [];
    URL.createObjectURL = ((b: Blob) => (created.push(b), "blob:x")) as typeof URL.createObjectURL;
    URL.revokeObjectURL = () => {};
    link.click();
    await settle();
    expect(last().url.pathname).toBe("/api/audit.csv");
    expect(last().headers.authorization).toBe("Bearer k");
    expect(await created[0]!.text()).toContain("seq,at");
    unmount(view);
  });
});

describe("response detail", () => {
  const survey = {
    schemaVersion: 1,
    id: "pii",
    title: "P",
    pages: [{ id: "p", elements: [{ id: "email", type: "text", title: "Email", pii: true }, { id: "ok", type: "text", title: "Comment" }] }],
  };
  const responses = [
    { id: "r1", surveyId: "pii", createdAt: "2026-01-05T10:00:00.000Z", answers: { email: "[redacted]", ok: "fine" } },
    { id: "r2", surveyId: "pii", createdAt: "2026-01-06T10:00:00.000Z", answers: { email: "[redacted]", ok: "good" } },
  ];
  const openTable = (target: Element) => {
    button(target, "Table").click();
    flushSync();
  };

  it("marks masked answers and deletes a response after a second press", async () => {
    const server = fakeServer({ "DELETE /surveys/pii/responses/r2": () => new Response(null, { status: 204 }) });
    const target = document.createElement("div");
    const view = mount(SurveyResults, { target, props: { survey: survey as never, responses: responses as never, api: server.api } });
    flushSync();
    openTable(target);
    expect(target.querySelectorAll(".kv-dash-table .kv-dash-redacted")).toHaveLength(2);
    expect(target.querySelector(".kv-dash-table tbody")!.textContent).not.toContain("[redacted]");

    target.querySelector<HTMLButtonElement>('[aria-label="Open response r2"]')!.click();
    flushSync();
    expect(target.querySelector(".kv-dash-detail dd .kv-dash-redacted")!.textContent).toBe("redacted");
    const del = target.querySelector<HTMLButtonElement>(".kv-dash-delete")!;
    del.click();
    flushSync();
    expect(server.calls).toHaveLength(0);
    expect(del.textContent).toBe("Really delete?");
    del.click();
    await settle();
    expect(server.calls.map((c) => `${c.method} ${c.url.pathname}`)).toEqual(["DELETE /api/surveys/pii/responses/r2"]);
    expect(target.querySelector(".kv-dash-detail")).toBeNull();
    expect(target.textContent).toContain("1 responses");
    unmount(view);
  });

  it("has a Review panel that changes the status, tags and notes and decides an approval step", async () => {
    let review = { status: "new", assignee: null as string | null, tags: [] as string[], notes: [] as unknown[], decisions: [] as unknown[], pendingStep: null as unknown };
    const server = fakeServer({
      "GET /surveys/pii/responses/r2/review": () => review,
      "PATCH /surveys/pii/responses/r2/review": (_u, body) => {
        const b = body as { status?: string; tags?: string[]; note?: string };
        review = { ...review, ...(b.status ? { status: b.status, pendingStep: b.status === "in-review" ? { name: "Lead", approvers: ["lead@x.io"] } : null } : {}), ...(b.tags ? { tags: b.tags } : {}) };
        if (b.note) review.notes = [{ id: "n1", at: "2026-01-06T10:00:00Z", by: "me", text: b.note }];
        return review;
      },
      "POST /surveys/pii/responses/r2/decisions": (_u, body) => {
        review = { ...review, status: "approved", pendingStep: null, decisions: [{ step: "Lead", by: "me", decision: (body as { decision: "approve" }).decision, at: "2026-01-07T10:00:00Z" }] };
        return review;
      },
    });
    const target = document.createElement("div");
    const view = mount(SurveyResults, { target, props: { survey: survey as never, responses: responses as never, api: server.api } });
    flushSync();
    openTable(target);
    target.querySelector<HTMLButtonElement>('[aria-label="Open response r2"]')!.click();
    flushSync();
    expect(server.calls).toHaveLength(0); // nothing is fetched until the panel is opened
    target.querySelector<HTMLButtonElement>(".kv-dash-review-toggle")!.click();
    await settle();
    const status = target.querySelector<HTMLSelectElement>(".kv-dash-review-status")!;
    expect(status.value).toBe("new");
    status.value = "in-review";
    status.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect(target.querySelector(".kv-dash-review-step")!.textContent).toContain("Waiting for: Lead");
    const tags = target.querySelector<HTMLInputElement>(".kv-dash-review-tags")!;
    tags.value = "vip, late";
    tags.dispatchEvent(new Event("input", { bubbles: true }));
    tags.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect(server.calls.at(-1)!.body).toEqual({ tags: ["vip", "late"] });
    const note = target.querySelector<HTMLInputElement>(".kv-dash-review-note")!;
    note.value = "call back";
    note.dispatchEvent(new Event("input", { bubbles: true }));
    target.querySelector<HTMLButtonElement>(".kv-dash-review-addnote-button")!.click();
    await settle();
    expect(target.querySelector(".kv-dash-review-notes")!.textContent).toContain("call back");
    target.querySelector<HTMLButtonElement>(".kv-dash-review-approve")!.click();
    await settle();
    expect(target.querySelector(".kv-dash-review-decisions")!.textContent).toContain("Lead: approved by me");
    expect(target.querySelector(".kv-dash-review-step")).toBeNull();
    unmount(view);
  });

  it("keeps the response and shows why when the server refuses", async () => {
    const server = fakeServer({ "DELETE /surveys/pii/responses/r2": () => new Response(JSON.stringify({ error: "Needs response:delete" }), { status: 403 }) });
    const target = document.createElement("div");
    const view = mount(SurveyResults, { target, props: { survey: survey as never, responses: responses as never, api: server.api } });
    flushSync();
    openTable(target);
    target.querySelector<HTMLButtonElement>('[aria-label="Open response r2"]')!.click();
    flushSync();
    target.querySelector<HTMLButtonElement>(".kv-dash-delete")!.click();
    flushSync();
    target.querySelector<HTMLButtonElement>(".kv-dash-delete")!.click();
    await settle();
    expect(target.querySelector(".kv-dash-detail .kv-dash-error")!.textContent).toBe("Could not delete: Not allowed (403): Needs response:delete.");
    expect(target.textContent).toContain("2 responses");
    unmount(view);
  });

  it("has no Delete button without an API", () => {
    const target = document.createElement("div");
    const view = mount(SurveyResults, { target, props: { survey: survey as never, responses: responses as never } });
    flushSync();
    openTable(target);
    target.querySelector<HTMLButtonElement>(".kv-dash-open")!.click();
    flushSync();
    expect(target.querySelector(".kv-dash-detail")).not.toBeNull();
    expect(target.querySelector(".kv-dash-delete")).toBeNull();
    unmount(view);
  });
});

describe("quota progress (M46)", () => {
  const quotaSurvey = {
    schemaVersion: 1,
    id: "panel",
    title: "Panel",
    pages: [{ id: "p", elements: [{ id: "age", type: "single-choice", title: "Age", choices: [{ value: "y", label: "Young" }] }] }],
    quotas: [{ id: "young", name: "Young", when: { question: "age", op: "eq", value: "y" }, limit: 2, action: "end" }],
  };

  it("shows how full each quota is, and only for a survey that has quotas", async () => {
    const server = fakeServer({ "GET /surveys/panel/quotas": () => ({ items: [{ id: "young", name: "Young", limit: 2, count: 2, full: true, action: "end" }] }) });
    const target = document.createElement("div");
    const view = mount(SurveyResults, { target, props: { survey: quotaSurvey as never, responses: [] as never, api: server.api } });
    await settle();
    expect(target.querySelector(".kv-dash-quota-name")!.textContent).toBe("Young: 2 of 2 (full)");
    expect(target.querySelector<HTMLProgressElement>(".kv-dash-quota-bar")!.value).toBe(2);
    unmount(view);

    const plain = fakeServer({});
    const other = document.createElement("div");
    const v2 = mount(SurveyResults, { target: other, props: { survey: { ...quotaSurvey, quotas: undefined } as never, responses: [] as never, api: plain.api } });
    await settle();
    expect(other.querySelector(".kv-dash-quotas")).toBeNull();
    expect(plain.calls).toHaveLength(0);
    unmount(v2);
  });
});

describe("invitations", () => {
  const poll = { schemaVersion: 1, id: "poll", title: "Poll", pages: [{ id: "p", elements: [{ id: "q", type: "text", title: "Q" }] }] };

  it("creates a list from pasted lines, sends invitations and reminders, and shows the response rate", async () => {
    let lists = [] as { id: string; name: string; contacts: number; invited: number; started: number; completed: number; unsubscribed: number; rate: number | null }[];
    const server = fakeServer({
      "GET /surveys/poll/contact-lists": () => ({ items: lists }),
      "POST /surveys/poll/contact-lists": (_u, body) => {
        const b = body as { name: string; contacts: unknown[] };
        lists = [{ id: "l1", name: b.name, contacts: b.contacts.length, invited: 0, started: 0, completed: 0, unsubscribed: 0, rate: null }];
        return lists[0];
      },
      "POST /surveys/poll/contact-lists/l1/send": () => {
        lists = [{ ...lists[0]!, invited: 2, completed: 1, rate: 0.5 }];
        return { sent: 2, skipped: 0, failed: 0 };
      },
      "POST /surveys/poll/reminders": () => ({ sent: 1, failed: 0 }),
    });
    const target = document.createElement("div");
    const view = mount(SurveyResults, { target, props: { survey: poll as never, responses: [], api: server.api } });
    flushSync();
    expect(server.calls).toHaveLength(0); // nothing is fetched until the card is opened
    target.querySelector<HTMLButtonElement>(".kv-dash-invitations-open")!.click();
    await settle();

    const text = (sel: string, value: string) => {
      const el = target.querySelector<HTMLInputElement | HTMLTextAreaElement>(sel)!;
      el.value = value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      flushSync();
    };
    text('[aria-label="List name"]', "Staff");
    text('[aria-label="People"]', "ana@example.com, Ana\n+359881234567\n");
    target.querySelector<HTMLButtonElement>(".kv-dash-list-create")!.click();
    await settle();
    expect(server.calls.find((c) => c.method === "POST" && c.url.pathname.endsWith("/contact-lists"))!.body).toEqual({
      name: "Staff",
      contacts: [{ email: "ana@example.com", name: "Ana" }, { phone: "+359881234567" }],
    });
    expect(target.querySelector(".kv-dash-list")!.textContent).toContain("Staff");

    target.querySelector<HTMLButtonElement>(".kv-dash-list-send")!.click();
    await settle();
    const sent = server.calls.find((c) => c.url.pathname.endsWith("/send"))!.body as { channel: string; remind: unknown };
    expect(sent).toMatchObject({ channel: "email", remind: { afterDays: 3, max: 2 } });
    expect(target.querySelector(".kv-dash-notice")!.textContent).toBe("Staff: 2 sent, 0 skipped, 0 failed.");
    expect(target.querySelector(".kv-dash-list-rate")!.textContent).toBe("50%");

    target.querySelector<HTMLButtonElement>(".kv-dash-remind")!.click();
    await settle();
    expect(target.querySelector(".kv-dash-notice")!.textContent).toBe("Reminders: 1 sent, 0 failed.");
    unmount(view);
  });

  it("shows why when the server can't send", async () => {
    const server = fakeServer({
      "GET /surveys/poll/contact-lists": () => ({ items: [{ id: "l1", name: "Staff", contacts: 1, invited: 0, started: 0, completed: 0, unsubscribed: 0, rate: null }] }),
      "POST /surveys/poll/contact-lists/l1/send": () => new Response(JSON.stringify({ error: "This server can't send messages" }), { status: 501 }),
    });
    const target = document.createElement("div");
    const view = mount(SurveyResults, { target, props: { survey: poll as never, responses: [], api: server.api } });
    flushSync();
    target.querySelector<HTMLButtonElement>(".kv-dash-invitations-open")!.click();
    await settle();
    target.querySelector<HTMLButtonElement>(".kv-dash-list-send")!.click();
    await settle();
    expect(target.querySelector(".kv-dash-error")!.textContent).toContain("This server can't send messages");
    unmount(view);
  });
});

describe("workspaces (M85)", () => {
  const select = (el: HTMLSelectElement, value: string) => {
    el.value = value;
    el.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
  };
  const team = [
    { id: "w1", name: "Research", slug: "research", createdAt: "2026-01-01T00:00:00Z", role: "owner" },
    { id: "w2", name: "Sales", slug: "sales", createdAt: "2026-01-02T00:00:00Z", role: "viewer" },
  ];

  it("lists a chosen workspace's surveys and shows Members to its owner only", async () => {
    const chosen: string[] = [];
    const server = fakeServer({
      "GET /me": () => ({ workspaces: team }),
      "GET /surveys": () => ({ items: [{ id: "s1", title: "Team survey", responseCount: 2 }] }),
    });
    const target = document.createElement("div");
    const dash = mountDashboard(target, { storage: memoryStorage(), api: server.api, onworkspace: (id: string) => chosen.push(id) });
    await settle();
    const workspace = target.querySelector<HTMLSelectElement>(".kv-dash-workspace")!;
    expect([...workspace.options].map((o) => o.textContent)).toEqual(["All my surveys", "Research", "Sales"]);
    expect(button(target, "Members")).toBeUndefined();

    select(workspace, "w1");
    await settle();
    expect(target.querySelector(".kv-dash-list")!.textContent).toContain("Team survey");
    expect(server.calls.find((c) => c.url.pathname === "/api/surveys")!.headers["x-kvesto-workspace"]).toBe("w1");
    expect(button(target, "Members")).toBeDefined();

    select(target.querySelector<HTMLSelectElement>(".kv-dash-workspace")!, "w2");
    await settle();
    expect(button(target, "Members")).toBeUndefined();
    expect(chosen).toEqual(["w1", "w2"]);
    dash.destroy();
  });

  it("creates a workspace and switches to it", async () => {
    const mine = [] as typeof team;
    const server = fakeServer({
      "GET /me": () => ({ workspaces: [...mine] }),
      "GET /workspaces": () => ({ items: [...mine] }),
      "POST /workspaces": (_u, body) => {
        mine.push({ ...team[0]!, name: (body as { name: string }).name });
        return new Response(JSON.stringify(mine[0]), { status: 201 });
      },
    });
    const target = document.createElement("div");
    const dash = mountDashboard(target, { storage: memoryStorage(), api: server.api, section: "workspaces" });
    await settle();
    expect(target.querySelector("tbody")!.textContent).toBe("No workspaces yet.");
    enter(input(target, "Name"), "Research");
    submit(target);
    await settle();
    expect(server.calls.find((c) => c.method === "POST")!.body).toEqual({ name: "Research" });
    expect(target.querySelector<HTMLSelectElement>(".kv-dash-workspace")!.value).toBe("w1");
    expect(target.querySelector("tbody")!.textContent).toContain("Current");
    dash.destroy();
  });

  it("changes roles, removes members after a second press, invites and revokes", async () => {
    let members = [
      { user: { id: "u1", email: "ana@example.com", name: "Ana", disabled: false }, role: "owner" },
      { user: { id: "u2", email: "bo@example.com", name: null, disabled: false }, role: "viewer" },
    ];
    const invitations = [] as { id: string; email: string; role: string; expiresAt: string; usedAt: null; revokedAt: string | null }[];
    const server = fakeServer({
      "GET /workspaces/w1/members": () => ({ items: members }),
      "GET /workspaces/w1/invitations": () => ({ items: invitations }),
      "PUT /workspaces/w1/members/u1": () => new Response(JSON.stringify({ error: "A workspace needs at least one owner" }), { status: 409 }),
      "DELETE /workspaces/w1/members/u2": () => {
        members = members.slice(0, 1);
        return new Response(null, { status: 204 });
      },
      "POST /workspaces/w1/invitations": (_u, body) => {
        const b = body as { email: string; role: string };
        invitations.push({ id: "i1", ...b, expiresAt: "2099-01-01T00:00:00Z", usedAt: null, revokedAt: null });
        return new Response(JSON.stringify({ invitation: invitations[0], token: "i1.s", link: "http://kv.test/accept-invitation#token=i1.s" }), { status: 201 });
      },
      "DELETE /workspaces/w1/invitations/i1": () => {
        invitations[0]!.revokedAt = "2026-01-01T00:00:00Z";
        return new Response(null, { status: 204 });
      },
    });
    const target = document.createElement("div");
    const view = mount(Members, { target, props: { api: server.api, workspaceId: "w1" } });
    await settle();

    // A refused change shows why and puts the old role back.
    const anaRole = target.querySelector<HTMLSelectElement>('[aria-label="Role of Ana"]')!;
    select(anaRole, "viewer");
    await settle();
    expect(server.calls.find((c) => c.method === "PUT")!.body).toEqual({ role: "viewer" });
    expect(target.querySelector(".kv-dash-error")!.textContent).toBe("A workspace needs at least one owner (409).");
    expect(anaRole.value).toBe("owner");

    const remove = target.querySelector<HTMLButtonElement>('[aria-label="Remove bo@example.com"]')!;
    remove.click();
    flushSync();
    expect(server.calls.some((c) => c.method === "DELETE")).toBe(false);
    remove.click();
    await settle();
    expect(target.querySelector('[aria-label="Remove bo@example.com"]')).toBeNull();

    enter(input(target, "Email"), "cy@example.com");
    enter(input(target, "Role"), "analyst", "change");
    submit(target);
    await settle();
    expect(server.calls.find((c) => c.method === "POST")!.body).toEqual({ email: "cy@example.com", role: "analyst" });
    expect(target.querySelector<HTMLInputElement>(".kv-dash-invite-link")!.value).toBe("http://kv.test/accept-invitation#token=i1.s");

    const revoke = target.querySelector<HTMLButtonElement>('[aria-label="Revoke the invitation for cy@example.com"]')!;
    revoke.click();
    flushSync();
    revoke.click();
    await settle();
    expect(target.querySelector(".kv-dash-invitation-list tbody")!.textContent).toContain("Revoked");
    unmount(view);
  });
});
