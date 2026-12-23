import { describe, expect, it, vi } from "vitest";
import { createApp, createSqliteDb, drizzleRepository, openAccess, tables, type Authorize, type Message } from "../src/index.js";

const survey = {
  schemaVersion: 1,
  id: "poll",
  title: "Staff poll",
  pages: [{ id: "p", elements: [{ id: "mood", type: "text", title: "How are you?" }] }],
};

const DAY = 86_400_000;

function setup(extra: Record<string, unknown> = {}, authorize: Authorize = openAccess) {
  const db = createSqliteDb(":memory:");
  const sent: Message[] = [];
  const sendMessage = vi.fn(async (m: Message) => void sent.push(m));
  const app = createApp({ repository: drizzleRepository(db), authorize, sendMessage, publicUrl: "https://kvesto.test", ...extra });
  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(`https://kvesto.test${path}`, { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), headers: { "content-type": "application/json", ...headers } });
  const list = async (contacts: object[] = [{ email: "ana@example.com", name: "Ana" }, { email: "ivo@example.com" }, { phone: "+359 88 123 4567" }]) => {
    const res = await send("POST", "/surveys/poll/contact-lists", { name: "Staff", contacts });
    return { res, body: await res.json() };
  };
  const invite = (message: Message) => (/#invite=(kvi_[\w-]+)/.exec(message.link) ?? [])[1]!;
  const ready = send("POST", "/surveys", survey);
  return { app, db, send, sent, sendMessage, list, invite, ready };
}

describe("contact lists", () => {
  it("creates a list, refuses an invalid address, and deletes it with its invitations", async () => {
    const { send, list, ready } = setup();
    await ready;
    const { res, body } = await list();
    expect(res.status).toBe(201);
    expect(body).toMatchObject({ name: "Staff", contacts: 3, invited: 0, completed: 0, rate: null });
    expect((await list([{ email: "not an address" }])).res.status).toBe(400);
    expect((await list([{}])).res.status).toBe(400);
    expect((await list([{ phone: "0888123456" }])).res.status).toBe(400);
    expect((await send("POST", "/surveys/nope/contact-lists", { name: "x", contacts: [{ email: "a@b.co" }] })).status).toBe(404);
    expect((await send("DELETE", `/surveys/poll/contact-lists/${body.id}`)).status).toBe(204);
    expect((await send("DELETE", `/surveys/poll/contact-lists/${body.id}`)).status).toBe(404);
    expect((await (await send("GET", "/surveys/poll/contact-lists")).json()).items).toEqual([]);
  });
});

describe("invitations", () => {
  it("sends each person a personal link and counts the response rate per list", async () => {
    const { send, sent, list, invite, ready } = setup();
    await ready;
    const { body } = await list();
    const res = await send("POST", `/surveys/poll/contact-lists/${body.id}/send`, { channel: "email", message: "Hello {name}, please answer: {link}" });
    expect(await res.json()).toEqual({ sent: 2, skipped: 1, failed: 0 });
    expect(sent.map((m) => m.to)).toEqual(["ana@example.com", "ivo@example.com"]);
    expect(sent[0]!.text).toContain("Hello Ana, please answer: https://kvesto.test/s/poll#invite=kvi_");
    expect(sent[0]!.text).toContain("Stop these messages: https://kvesto.test/s/poll#unsubscribe=kvi_");
    // Everyone was invited: a second send reaches nobody new.
    expect(await (await send("POST", `/surveys/poll/contact-lists/${body.id}/send`, { channel: "email", message: "Again" })).json()).toEqual({ sent: 0, skipped: 3, failed: 0 });

    const ok = await send("POST", "/surveys/poll/responses", { answers: { mood: "fine" } }, { "x-kvesto-invite": invite(sent[0]!) });
    expect(ok.status).toBe(201);
    const [one] = (await (await send("GET", "/surveys/poll/contact-lists")).json()).items;
    expect(one).toMatchObject({ invited: 2, completed: 1, started: 1, rate: 0.5 });
  });

  it("refuses a used link, a wrong link and a link for another survey", async () => {
    const { send, sent, list, invite, ready } = setup();
    await ready;
    const { body } = await list();
    await send("POST", `/surveys/poll/contact-lists/${body.id}/send`, { channel: "email", message: "{link}" });
    const token = invite(sent[0]!);
    const first = await send("POST", "/surveys/poll/responses", { answers: { mood: "fine" } }, { "x-kvesto-invite": token });
    expect(first.status).toBe(201);
    const again = await send("POST", "/surveys/poll/responses", { answers: { mood: "again" } }, { "x-kvesto-invite": token });
    expect(again.status).toBe(409);
    expect((await again.json()).reason).toBe("answered");
    const wrong = `${token.slice(0, -3)}abc`;
    expect((await send("POST", "/surveys/poll/responses", { answers: { mood: "x" } }, { "x-kvesto-invite": wrong })).status).toBe(403);
    expect((await send("POST", "/surveys/poll/responses", { answers: { mood: "x" } }, { "x-kvesto-invite": "garbage" })).status).toBe(403);
    await send("POST", "/surveys", { ...survey, id: "other" });
    expect((await send("POST", "/surveys/other/responses", { answers: { mood: "x" } }, { "x-kvesto-invite": invite(sent[1]!) })).status).toBe(403);
    expect((await (await send("GET", "/surveys/poll/responses")).json()).total).toBe(1);
  });

  it("lets a started response be finished with the same link, once", async () => {
    const { send, sent, list, invite, ready } = setup();
    await ready;
    const { body } = await list();
    await send("POST", `/surveys/poll/contact-lists/${body.id}/send`, { channel: "email", message: "{link}" });
    const headers = { "x-kvesto-invite": invite(sent[0]!) };
    const partial = await (await send("POST", "/surveys/poll/responses", { answers: {}, status: "partial" }, headers)).json();
    const [list1] = (await (await send("GET", "/surveys/poll/contact-lists")).json()).items;
    expect(list1).toMatchObject({ started: 1, completed: 0 });
    const done = await send("PATCH", `/surveys/poll/responses/${partial.id}`, { token: partial.resumeToken, answers: { mood: "ok" }, status: "complete" }, headers);
    expect(done.status).toBe(200);
    expect((await (await send("GET", "/surveys/poll/contact-lists")).json()).items[0]).toMatchObject({ completed: 1 });
    expect((await send("POST", "/surveys/poll/responses", { answers: { mood: "again" } }, headers)).status).toBe(409);
  });

  it("binds a draft started with the link, so finishing it without the header still uses the link up", async () => {
    const { send, sent, list, invite, ready } = setup();
    await ready;
    const { body } = await list();
    await send("POST", `/surveys/poll/contact-lists/${body.id}/send`, { channel: "email", message: "{link}" });
    const headers = { "x-kvesto-invite": invite(sent[0]!) };
    const partial = await (await send("POST", "/surveys/poll/responses", { answers: {}, status: "partial" }, headers)).json();
    const done = await send("PATCH", `/surveys/poll/responses/${partial.id}`, { token: partial.resumeToken, answers: { mood: "ok" }, status: "complete" });
    expect(done.status).toBe(200);
    const again = await send("POST", "/surveys/poll/responses", { answers: { mood: "again" } }, headers);
    expect(again.status).toBe(409);
    expect((await again.json()).reason).toBe("answered");
    // A second draft from the same link is refused too.
    expect((await send("POST", "/surveys/poll/responses", { answers: {}, status: "partial" }, headers)).status).toBe(409);
    expect((await (await send("GET", "/surveys/poll/responses?status=all")).json()).total).toBe(1);
  });

  it("marks the invitation completed when its draft is finished without the header, so no reminder follows", async () => {
    for (const anonymous of [false, true]) {
      const { app, send, sent, list, invite, ready, db } = setup();
      await ready;
      if (anonymous) await send("PUT", "/surveys/poll", { ...survey, settings: { anonymous: true } });
      const { body } = await list([{ email: "ana@example.com" }]);
      await send("POST", `/surveys/poll/contact-lists/${body.id}/send`, { channel: "email", message: "{link}", remind: { afterDays: 1, max: 3 } });
      const partial = await (await send("POST", "/surveys/poll/responses", { answers: {}, status: "partial" }, { "x-kvesto-invite": invite(sent[0]!) })).json();
      const done = await send("PATCH", `/surveys/poll/responses/${partial.id}`, { token: partial.resumeToken, answers: { mood: "ok" }, status: "complete" });
      expect(done.status).toBe(200);
      expect((await (await send("GET", "/surveys/poll/contact-lists")).json()).items[0]).toMatchObject({ started: 1, completed: 1 });
      expect(await app.invitations.remind({ now: new Date(Date.now() + 2 * DAY) })).toEqual({ sent: 0, failed: 0 });
      const [row] = await db.select().from(tables.surveyInvites).all();
      expect(row!.responseId).toBe(anonymous ? null : partial.id);
    }
  });

  it("keeps only hashes of the tokens, and none of the contact's id in an anonymous survey", async () => {
    const { send, sent, list, invite, db, ready } = setup();
    await ready;
    await send("PUT", "/surveys/poll", { ...survey, settings: { anonymous: true } });
    const { body } = await list();
    await send("POST", `/surveys/poll/contact-lists/${body.id}/send`, { channel: "email", message: "{link}" });
    const token = invite(sent[0]!);
    // The secret is base64url, so it can contain "_" itself: take everything after the 16-char id.
    const secret = /^kvi_[A-Za-z0-9]{16}_(.+)$/.exec(token)![1]!;
    expect(secret).toHaveLength(43);
    const stored = JSON.stringify(db.select().from(tables.surveyInvites).all());
    expect(stored).not.toContain(secret);
    expect(stored).toContain('"tokenHashes":["');
    await send("POST", "/surveys/poll/responses", { answers: { mood: "fine" } }, { "x-kvesto-invite": token });
    const [response] = (await (await send("GET", "/surveys/poll/responses")).json()).items;
    expect(response.respondentId).toBeUndefined();
  });

  it("says so when the server has no way to send, and counts a failed send without inviting", async () => {
    const none = setup({ sendMessage: undefined });
    await none.ready;
    const { body } = await none.list();
    expect((await none.send("POST", `/surveys/poll/contact-lists/${body.id}/send`, { channel: "email", message: "x" })).status).toBe(501);

    const failing = setup({ sendMessage: vi.fn(async () => Promise.reject(new Error("smtp down"))) });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await failing.ready;
    const l = await failing.list();
    expect(await (await failing.send("POST", `/surveys/poll/contact-lists/${l.body.id}/send`, { channel: "email", message: "x" })).json()).toEqual({ sent: 0, skipped: 1, failed: 2 });
    expect((await (await failing.send("GET", "/surveys/poll/contact-lists")).json()).items[0].invited).toBe(0);
  });

  it("sends email through sendMail when there is no sendMessage, and SMS to phone numbers", async () => {
    const sendMail = vi.fn();
    const mail = setup({ sendMessage: undefined, sendMail });
    await mail.ready;
    const { body } = await mail.list();
    await mail.send("POST", `/surveys/poll/contact-lists/${body.id}/send`, { channel: "email", subject: "Hi\r\nBcc: x@y.z", message: "{link}" });
    expect(sendMail).toHaveBeenCalledTimes(2);
    expect(sendMail.mock.calls[0]![0].subject).not.toMatch(/[\r\n]/);
    expect((await mail.send("POST", `/surveys/poll/contact-lists/${body.id}/send`, { channel: "sms", message: "x" })).status).toBe(501);

    const sms = setup();
    await sms.ready;
    const l = await sms.list();
    expect(await (await sms.send("POST", `/surveys/poll/contact-lists/${l.body.id}/send`, { channel: "sms", message: "Poll: {link}" })).json()).toEqual({ sent: 1, skipped: 2, failed: 0 });
    expect(sms.sent[0]).toMatchObject({ channel: "sms", to: "+359881234567" });
  });
});

describe("reminders", () => {
  it("remind people who have not finished, after the wait and up to the limit, never finished or unsubscribed people", async () => {
    const { app, send, sent, list, invite, ready } = setup();
    await ready;
    const { body } = await list([{ email: "ana@example.com" }, { email: "ivo@example.com" }, { email: "eli@example.com" }]);
    await send("POST", `/surveys/poll/contact-lists/${body.id}/send`, { channel: "email", message: "First: {link}", remind: { afterDays: 3, max: 2, subject: "Still open", message: "Reminder: {link}" } });
    expect(sent).toHaveLength(3);
    const start = Date.now();
    // Ana finishes; Ivo unsubscribes.
    await send("POST", "/surveys/poll/responses", { answers: { mood: "fine" } }, { "x-kvesto-invite": invite(sent[0]!) });
    const unsub = await send("POST", "/surveys/poll/unsubscribe", { token: invite(sent[1]!) });
    expect(unsub.status).toBe(204);

    expect(await app.invitations.remind({ now: new Date(start + 2 * DAY) })).toEqual({ sent: 0, failed: 0 });
    expect(await app.invitations.remind({ now: new Date(start + 3.5 * DAY) })).toEqual({ sent: 1, failed: 0 });
    const reminder = sent.at(-1)!;
    expect(reminder).toMatchObject({ to: "eli@example.com", subject: "Still open" });
    expect(reminder.text).toContain("Reminder: https://kvesto.test/s/poll#invite=kvi_");
    // Not again before the wait is over, then once more, then never (the limit is 2).
    expect(await app.invitations.remind({ now: new Date(start + 4 * DAY) })).toEqual({ sent: 0, failed: 0 });
    expect(await app.invitations.remind({ now: new Date(start + 7 * DAY) })).toEqual({ sent: 1, failed: 0 });
    expect(await app.invitations.remind({ now: new Date(start + 30 * DAY) })).toEqual({ sent: 0, failed: 0 });
    // The first link still works after the reminders issued new ones.
    expect((await send("POST", "/surveys/poll/responses", { answers: { mood: "ok" } }, { "x-kvesto-invite": invite(sent[2]!) })).status).toBe(201);
  });

  it("is available as a route, and not for a survey that has closed", async () => {
    const { send, list, ready, app } = setup();
    await ready;
    await send("PUT", "/surveys/poll", { ...survey, settings: { closesAt: new Date(Date.now() + 60_000).toISOString() } });
    const { body } = await list();
    await send("POST", `/surveys/poll/contact-lists/${body.id}/send`, { channel: "email", message: "{link}", remind: { afterDays: 1, max: 1 } });
    expect(await (await send("POST", "/surveys/poll/reminders")).json()).toEqual({ sent: 0, failed: 0 });
    expect(await app.invitations.remind({ now: new Date(Date.now() + 2 * DAY) })).toEqual({ sent: 0, failed: 0 });
    expect((await send("POST", "/surveys/nope/reminders")).status).toBe(404);
  });
});

describe("unsubscribing", () => {
  it("leaves the person out of every list of the survey, and refuses a wrong token", async () => {
    const { send, sent, list, invite, ready } = setup();
    await ready;
    const first = (await list([{ email: "ana@example.com" }])).body;
    await send("POST", `/surveys/poll/contact-lists/${first.id}/send`, { channel: "email", message: "{link}" });
    expect((await send("POST", "/surveys/poll/unsubscribe", { token: "kvi_aaaaaaaaaaaaaaaa_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" })).status).toBe(403);
    expect((await send("POST", "/surveys/poll/unsubscribe", { token: "nonsense" })).status).toBe(403);
    expect((await send("POST", "/surveys/poll/unsubscribe", { token: invite(sent[0]!) })).status).toBe(204);
    // The same address on a new list is skipped.
    const second = (await list([{ email: "ana@example.com" }, { email: "eli@example.com" }])).body;
    expect(await (await send("POST", `/surveys/poll/contact-lists/${second.id}/send`, { channel: "email", message: "{link}" })).json()).toEqual({ sent: 1, skipped: 1, failed: 0 });
    expect((await (await send("GET", "/surveys/poll/contact-lists")).json()).items.map((l: { unsubscribed: number }) => l.unsubscribed)).toEqual([1, 1]);
  });
});

describe("access", () => {
  it("asks for survey:write to manage lists, send and remind, response:read for the rates and response:create to unsubscribe", async () => {
    const asked: string[] = [];
    const { send, ready } = setup({}, (_c, r) => (asked.push(r.action), true));
    await ready;
    const used = async (run: () => Promise<unknown>) => {
      asked.length = 0;
      await run();
      return asked.slice();
    };
    const body = { name: "x", contacts: [{ email: "a@b.co" }] };
    expect(await used(() => send("POST", "/surveys/poll/contact-lists", body))).toEqual(["survey:write"]);
    expect(await used(() => send("GET", "/surveys/poll/contact-lists"))).toEqual(["response:read"]);
    expect(await used(() => send("DELETE", "/surveys/poll/contact-lists/l1"))).toEqual(["survey:write"]);
    expect(await used(() => send("POST", "/surveys/poll/contact-lists/l1/send", { channel: "email", message: "x" }))).toEqual(["survey:write"]);
    expect(await used(() => send("POST", "/surveys/poll/reminders"))).toEqual(["survey:write"]);
    expect(await used(() => send("POST", "/surveys/poll/unsubscribe", { token: "x" }))).toEqual(["response:create"]);
  });

  it("refuses a caller who may not", async () => {
    const readOnly = setup({}, (_c, r) => r.action === "response:read");
    expect((await readOnly.send("POST", "/surveys/poll/contact-lists", { name: "x", contacts: [{ email: "a@b.co" }] })).status).toBe(403);
    expect((await readOnly.send("POST", "/surveys/poll/reminders")).status).toBe(403);
    expect((await readOnly.send("POST", "/surveys/poll/unsubscribe", { token: "x" })).status).toBe(403);
    expect((await readOnly.send("GET", "/surveys/poll/contact-lists")).status).not.toBe(403);
  });

  it("does not store response_id on survey_invites when the survey is anonymous", async () => {
    const { send, sent, list, invite, ready, db } = setup();
    await ready;
    await send("PUT", "/surveys/poll", { ...survey, settings: { anonymous: true } });
    const { body } = await list([{ email: "anon@example.com" }]);
    await send("POST", `/surveys/poll/contact-lists/${body.id}/send`, { channel: "email", message: "{link}" });
    const res = await send("POST", "/surveys/poll/responses", { answers: { mood: "ok" } }, { "x-kvesto-invite": invite(sent[0]!) });
    expect(res.status).toBe(201);
    const rows = await db.select().from(tables.surveyInvites).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.completedAt).not.toBeNull();
    expect(rows[0]!.responseId).toBeNull();
  });
});

describe("sends and reminders at the same time", () => {
  const people = [{ email: "ana@example.com" }, { email: "ivo@example.com" }];
  /** A mail service that takes a moment, and fails while `down`. */
  const slow = () => {
    const state = { down: false, sent: [] as string[] };
    const sendMessage = async (m: Message) => {
      await new Promise((r) => setTimeout(r, 10));
      if (state.down) throw new Error("mail is down");
      state.sent.push(m.to);
    };
    return { state, sendMessage };
  };
  const path = (listId: string) => `/surveys/poll/contact-lists/${listId}/send`;

  it("mails each person once when a list is sent twice at once, and again only after a failure", async () => {
    const { state, sendMessage } = slow();
    const { send, list, ready } = setup({ sendMessage });
    await ready;
    const { body } = await list(people);
    const post = () => send("POST", path(body.id), { channel: "email", message: "{link}" });
    state.down = true;
    const failed = await Promise.all([post(), post()]);
    expect(failed.map((r) => r.status)).toEqual([200, 200]);
    expect(state.sent).toEqual([]);
    state.down = false;
    const both = await Promise.all([post(), post()]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    const results = (await Promise.all(both.map((r) => r.json()))) as { sent: number; skipped: number; failed: number }[];
    expect(results.reduce((n, r) => n + r.sent, 0)).toBe(2);
    for (const r of results) expect(r.sent + r.skipped + r.failed).toBe(2);
    expect([...state.sent].sort()).toEqual(["ana@example.com", "ivo@example.com"]);
  });

  it("holds maxReminders when reminders run at once, and does not count one that failed", async () => {
    const { state, sendMessage } = slow();
    const { app, send, list, ready } = setup({ sendMessage });
    await ready;
    const { body } = await list(people);
    await send("POST", path(body.id), { channel: "email", message: "{link}", remind: { afterDays: 1, max: 1 } });
    state.sent.length = 0;
    const now = new Date(Date.now() + 2 * DAY);
    state.down = true;
    expect(await app.invitations.remind({ now })).toEqual({ sent: 0, failed: 2 });
    state.down = false;
    const runs = await Promise.all([app.invitations.remind({ now }), app.invitations.remind({ now })]);
    expect(runs[0]!.sent + runs[1]!.sent).toBe(2);
    expect([...state.sent].sort()).toEqual(["ana@example.com", "ivo@example.com"]);
    expect(await app.invitations.remind({ now: new Date(Date.now() + 9 * DAY) })).toEqual({ sent: 0, failed: 0 });
  });
});
