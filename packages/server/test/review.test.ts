import { createHmac } from "node:crypto";
import { purposeKey } from "../src/keys.js";
import { describe, expect, it, vi } from "vitest";
import { anyAuthorize, createApp, createSqliteDb, drizzleRepository, newToken, tokenAuth, userAuth, type Mail, type Role } from "../src/index.js";

const SECRET = "session-secret-for-tests";
const ADMIN = "admin-key-for-review-tests";

const survey = {
  schemaVersion: 1,
  id: "app",
  title: "Application",
  settings: {
    responseEdits: true,
    reviewStatuses: ["shortlisted"],
    workflow: [
      { name: "Team lead", approvers: ["lead@example.com"] },
      { name: "Finance", approvers: ["money@example.com"], when: { question: "amount", op: "gt", value: 1000 } },
    ],
  },
  pages: [
    {
      id: "p",
      elements: [
        { id: "name", type: "text", title: "Name", required: true },
        { id: "amount", type: "slider", min: 0, max: 100000, title: "Amount" },
        { id: "iban", type: "text", title: "IBAN", pii: true },
        { id: "mail", type: "text", inputType: "email", title: "Mail", pii: true },
      ],
    },
  ],
};

const cookieFor = (sub: string, email: string, role: Role) => {
  const body = Buffer.from(JSON.stringify({ sub, email, name: sub, role, exp: Math.floor(Date.now() / 1000) + 86_400 })).toString("base64url");
  return `kvesto_session=${body}.${createHmac("sha256", purposeKey(SECRET, "session")).update(body).digest("base64url")}`;
};

async function setup(extra: { survey?: unknown } = {}) {
  const repository = drizzleRepository(createSqliteDb(":memory:"));
  const mails: Mail[] = [];
  const events: string[] = [];
  const app = createApp({
    repository,
    publicUrl: "http://k.test",
    sendMail: (m) => void mails.push(m),
    onResponse: (event) => void events.push(event),
    authorize: anyAuthorize(userAuth({ store: repository, sessionSecret: SECRET }), tokenAuth({ store: repository, adminKeys: [ADMIN] })),
  });
  const send = (method: string, path: string, body?: unknown, who: { cookie?: string; token?: string } = { token: ADMIN }) =>
    app.request(`http://k.test${path}`, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      headers: { "content-type": "application/json", origin: "http://k.test", ...(who.cookie ? { cookie: who.cookie } : {}), ...(who.token ? { authorization: `Bearer ${who.token}` } : {}) },
    });
  expect((await send("POST", "/surveys", extra.survey ?? survey)).status).toBe(201);
  const answersOf = async (id: string) => ((await (await send("GET", "/surveys/app/responses?status=all&limit=100")).json()) as { items: { id: string; answers: Record<string, unknown>; meta?: unknown }[] }).items.find((r) => r.id === id)!;
  const respond = async (answers: Record<string, unknown>) => ((await (await send("POST", "/surveys/app/responses", { answers }, {})).json()) as { id: string }).id;
  return { repository, app, send, respond, answersOf, mails, events };
}

describe("response review (M78)", () => {
  it("starts as new and keeps status, assignee, tags and notes next to the answers", async () => {
    const { send, respond, events, answersOf } = await setup();
    const id = await respond({ name: "Ann", amount: 50, iban: "BG80" });
    const path = `/surveys/app/responses/${id}/review`;
    expect(await (await send("GET", path)).json()).toMatchObject({ status: "new", assignee: null, tags: [], notes: [], pendingStep: null, updatedAt: null });
    const changed = await (await send("PATCH", path, { status: "shortlisted", assignee: "kim@example.com", tags: ["vip", "vip", "late"], note: "call back" })).json();
    expect(changed).toMatchObject({ status: "shortlisted", assignee: "kim@example.com", tags: ["vip", "late"] });
    expect(changed.notes).toHaveLength(1);
    expect(changed.notes[0]).toMatchObject({ text: "call back", by: "admin-key" });
    // The response itself is as it was.
    const stored = await answersOf(id);
    expect(stored.answers).toEqual({ name: "Ann", amount: 50, iban: "BG80" });
    expect(stored.meta).toBeUndefined();
    expect((await send("PATCH", path, { status: "bogus" })).status).toBe(400);
    expect(events).toContain("response.reviewed");
  });

  it("filters the list and the export by review status, assignee and tag", async () => {
    const { send, respond } = await setup({ survey: { ...survey, settings: { reviewStatuses: ["shortlisted"] } } });
    const [a, b, c] = [await respond({ name: "A" }), await respond({ name: "B" }), await respond({ name: "C" })];
    await send("PATCH", `/surveys/app/responses/${a}/review`, { status: "shortlisted", tags: ["x"], assignee: "kim" });
    await send("PATCH", `/surveys/app/responses/${b}/review`, { status: "rejected" });
    const ids = async (q: string) => ((await (await send("GET", `/surveys/app/responses?${q}`)).json()) as { items: { id: string }[] }).items.map((r) => r.id).sort();
    expect(await ids("review=shortlisted")).toEqual([a]);
    expect(await ids("review=rejected")).toEqual([b]);
    expect(await ids("review=new")).toEqual([c]);
    expect(await ids("assignee=kim")).toEqual([a]);
    expect(await ids("tag=x")).toEqual([a]);
    expect(await ids("tag=nope")).toEqual([]);
    expect((await (await send("GET", "/surveys/app/responses.csv?review=rejected")).text()).split("\r\n").filter(Boolean)).toHaveLength(2);
  });

  it("refuses without the review action", async () => {
    const { send, respond, repository } = await setup();
    const id = await respond({ name: "Ann" });
    const { token, record } = newToken({ name: "reader", role: "viewer" });
    await repository.createToken(record);
    expect((await send("GET", `/surveys/app/responses/${id}/review`, undefined, { token })).status).toBe(200);
    expect([401, 403]).toContain((await send("PATCH", `/surveys/app/responses/${id}/review`, { status: "in-review" }, { token })).status);
    expect([401, 403]).toContain((await send("POST", `/surveys/app/responses/${id}/decisions`, { decision: "approve" }, { token })).status);
    expect([401, 403]).toContain((await send("PUT", `/surveys/app/responses/${id}/answers`, { answers: { name: "X" } }, { token })).status);
    expect((await send("PATCH", `/surveys/app/responses/${id}/review`, { status: "in-review" }, {})).status).toBe(401);
  });

  it("runs a two-step approval, skipping the step whose condition does not hold, and tells the right people", async () => {
    const { send, respond, mails, events, app } = await setup();
    const id = await respond({ name: "Ann", amount: 2500, mail: "ann@example.com" });
    const review = `/surveys/app/responses/${id}/review`;
    const decide = (who: { cookie?: string; token?: string }, body: object) => send("POST", `/surveys/app/responses/${id}/decisions`, body, who);
    // Nothing to decide until it is in review.
    const first = await (await send("PATCH", review, { status: "in-review" })).json();
    expect(first.pendingStep).toEqual({ name: "Team lead", approvers: ["lead@example.com"] });
    await app.audit.flush();
    expect(mails.map((m) => m.to)).toEqual(["lead@example.com"]);
    // The approved/rejected statuses come only from decisions.
    expect((await send("PATCH", review, { status: "approved" })).status).toBe(400);
    // Someone who is not an approver cannot decide.
    const stranger = { cookie: cookieFor("s", "stranger@example.com", "editor") };
    expect((await decide(stranger, { decision: "approve" })).status).toBe(403);
    const lead = { cookie: cookieFor("l", "lead@example.com", "editor") };
    const second = await (await decide(lead, { decision: "approve", comment: "ok" })).json();
    expect(second).toMatchObject({ status: "in-review", pendingStep: { name: "Finance" } });
    expect(mails.map((m) => m.to)).toEqual(["lead@example.com", "money@example.com"]);
    const done = await (await decide({ cookie: cookieFor("m", "money@example.com", "editor") }, { decision: "approve", reply: { to: "ann@example.com", message: "Approved, thanks." } })).json();
    expect(done).toMatchObject({ status: "approved", pendingStep: null });
    expect(done.decisions.map((d: { step: string; decision: string; by: string }) => [d.step, d.decision, d.by])).toEqual([["Team lead", "approve", "lead@example.com"], ["Finance", "approve", "money@example.com"]]);
    expect(mails.at(-1)).toMatchObject({ to: "ann@example.com", text: "Approved, thanks." });
    expect((await decide(lead, { decision: "approve" })).status).toBe(400);
    expect(events.filter((e) => e === "response.reviewed").length).toBeGreaterThanOrEqual(3);

    // A small amount skips the finance step; a rejection ends it at once.
    const small = await respond({ name: "Bo", amount: 10 });
    await send("PATCH", `/surveys/app/responses/${small}/review`, { status: "in-review" });
    const viaKey = await (await send("POST", `/surveys/app/responses/${small}/decisions`, { decision: "approve" })).json();
    expect(viaKey).toMatchObject({ status: "approved" });
    const rejected = await respond({ name: "Cy", amount: 5000 });
    await send("PATCH", `/surveys/app/responses/${rejected}/review`, { status: "in-review" });
    expect(await (await send("POST", `/surveys/app/responses/${rejected}/decisions`, { decision: "reject", comment: "no" })).json()).toMatchObject({ status: "rejected", pendingStep: null });
    // Going back to review starts again.
    expect((await (await send("PATCH", `/surveys/app/responses/${rejected}/review`, { status: "in-review" })).json()).decisions).toEqual([]);
  });

  it("keeps a revision for every correction, validates it, and exports the original on request", async () => {
    const { send, respond, repository, answersOf } = await setup();
    const id = await respond({ name: "Ann", amount: 50, iban: "BG80" });
    const answers = `/surveys/app/responses/${id}/answers`;
    expect((await send("PUT", answers, { answers: { name: "" } })).status).toBe(400); // required
    expect((await send("PUT", answers, { answers: { name: "Anna", iban: 5 } })).status).toBe(400);
    const edit = await send("PUT", answers, { answers: { name: "Anna" }, reason: "typo" });
    expect(edit.status).toBe(200);
    expect(await edit.json()).toMatchObject({ by: "admin-key", reason: "typo", before: { name: "Ann", amount: 50, iban: "BG80" }, after: { name: "Anna", amount: 50, iban: "BG80" } });
    await send("PUT", answers, { answers: { name: "Annabel" } });
    const revisions = (await (await send("GET", `/surveys/app/responses/${id}/revisions`)).json()) as { items: { before: { name: string }; after: { name: string } }[] };
    expect(revisions.items.map((r) => [r.before.name, r.after.name])).toEqual([["Ann", "Anna"], ["Anna", "Annabel"]]);
    expect((await answersOf(id)).answers.name).toBe("Annabel");
    expect((await (await send("GET", "/surveys/app/responses.csv")).text())).toContain("Annabel");
    const original = await (await send("GET", "/surveys/app/responses.csv?answers_as=original")).text();
    expect(original).toContain("Ann,");
    expect(original).not.toContain("Annabel");
    expect(await repository.originalAnswers("app")).toEqual(new Map([[id, { name: "Ann", amount: 50, iban: "BG80" }]]));
    // Someone who may not read personal data sees them masked in the history too.
    const { token, record } = newToken({ name: "editor", actions: ["response:read", "survey:read"] });
    await repository.createToken(record);
    const masked = JSON.stringify(await (await send("GET", `/surveys/app/responses/${id}/revisions`, undefined, { token })).json());
    expect(masked).not.toContain("BG80");
  });

  it("loses no correction and no decision when two arrive at once", async () => {
    const { send, respond, answersOf } = await setup();
    const id = await respond({ name: "Ann", amount: 5000, iban: "BG80" });
    const answers = `/surveys/app/responses/${id}/answers`;
    const edits = await Promise.all([send("PUT", answers, { answers: { name: "Anna" } }), send("PUT", answers, { answers: { amount: 6000 } })]);
    expect(edits.map((r) => r.status)).toEqual([200, 200]);
    expect((await answersOf(id)).answers).toMatchObject({ name: "Anna", amount: 6000 });
    await send("PATCH", `/surveys/app/responses/${id}/review`, { status: "in-review" });
    const decide = () => send("POST", `/surveys/app/responses/${id}/decisions`, { decision: "approve" });
    const decided = await Promise.all([decide(), decide()]);
    expect(decided.map((r) => r.status)).toEqual([200, 200]);
    const review = await (await send("GET", `/surveys/app/responses/${id}/review`)).json();
    expect(review.decisions.map((d: { step: string }) => d.step)).toEqual(["Team lead", "Finance"]);
    expect(review.status).toBe("approved");
  });

  it("keeps a decision made while a review change is being saved", async () => {
    const repository = drizzleRepository(createSqliteDb(":memory:"));
    let race = false;
    const decide = async (surveyId: string, responseId: string) => {
      race = false;
      const at = new Date().toISOString();
      await repository.changeReview(surveyId, responseId, (r) => ({ ...r!, decisions: [...r!.decisions, { step: "Team lead", by: "lead", decision: "approve", at }], updatedAt: at }));
    };
    // A decision lands between a read of the review and the write that follows it, as one from another request can.
    const getReview: typeof repository.getReview = async (surveyId, responseId) => {
      const read = await repository.getReview(surveyId, responseId);
      if (race) await decide(surveyId, responseId);
      return read;
    };
    const app = createApp({ repository: { ...repository, getReview }, authorize: tokenAuth({ store: repository, adminKeys: [ADMIN] }) });
    const send = (method: string, path: string, body?: unknown) =>
      app.request(path, { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN}` } });
    await send("POST", "/surveys", survey);
    const { id } = (await (await send("POST", "/surveys/app/responses", { answers: { name: "Ann", amount: 5000 } })).json()) as { id: string };
    const review = `/surveys/app/responses/${id}/review`;
    await send("PATCH", review, { status: "in-review" });
    race = true;
    expect((await send("PATCH", review, { note: "checked the papers" })).status).toBe(200);
    if (race) await decide("app", id); // the change read nothing outside its lock: the decision comes after it
    const stored = await repository.getReview("app", id);
    expect(stored!.notes.map((n) => n.text)).toEqual(["checked the papers"]);
    expect(stored!.decisions.map((d) => d.step)).toEqual(["Team lead"]);
  });

  it("scores a quiz response again after its answers are corrected", async () => {
    const quiz = {
      schemaVersion: 1,
      id: "app",
      title: "Quiz",
      settings: { responseEdits: true, quiz: { passMark: 0.5, releaseScores: "manual" } },
      pages: [
        {
          id: "p",
          elements: [
            { id: "q1", type: "single-choice", title: "Q1", choices: [{ value: "a", label: "A" }, { value: "b", label: "B" }], correctAnswer: "b" },
            { id: "q2", type: "text", title: "Q2", correctAnswer: "yes" },
          ],
        },
      ],
    };
    const { send, respond, answersOf } = await setup({ survey: quiz });
    const id = await respond({ q1: "a", q2: "no" });
    const scoreOf = async () => ((await answersOf(id)).meta as { quiz: Record<string, unknown> }).quiz;
    expect(await scoreOf()).toEqual({ score: 0, max: 2, passed: false, released: false });

    // Correcting one answer scores it again; it is still waiting for release.
    expect((await send("PUT", `/surveys/app/responses/${id}/answers`, { answers: { q1: "b" } })).status).toBe(200);
    expect(await scoreOf()).toEqual({ score: 1, max: 2, passed: true, released: false });
    expect((await answersOf(id)).answers).toEqual({ q1: "b", q2: "no" });

    // After release, another correction changes the score and the response stays released.
    expect((await send("POST", `/surveys/app/responses/${id}/release`)).status).toBe(200);
    expect((await send("PUT", `/surveys/app/responses/${id}/answers`, { answers: { q2: "yes" } })).status).toBe(200);
    expect(await scoreOf()).toEqual({ score: 2, max: 2, passed: true, released: true });
  });

  it("leaves the meta of a response in a survey without a quiz alone", async () => {
    const { send, respond, answersOf } = await setup();
    const id = await respond({ name: "Ann" });
    await send("PUT", `/surveys/app/responses/${id}/answers`, { answers: { name: "Anna" } });
    expect((await answersOf(id)).meta).toBeUndefined();
  });

  it("does not allow edits unless the survey turns them on, and removes the history with the response", async () => {
    const off = await setup({ survey: { ...survey, settings: {} } });
    const id = await off.respond({ name: "Ann" });
    expect((await off.send("PUT", `/surveys/app/responses/${id}/answers`, { answers: { name: "X" } })).status).toBe(400);

    const on = await setup();
    const rid = await on.respond({ name: "Ann" });
    await on.send("PUT", `/surveys/app/responses/${rid}/answers`, { answers: { name: "Anna" } });
    await on.send("PATCH", `/surveys/app/responses/${rid}/review`, { tags: ["x"] });
    expect((await on.send("DELETE", `/surveys/app/responses/${rid}`)).status).toBe(204);
    expect(await on.repository.getReview("app", rid)).toBeNull();
    expect(await on.repository.listRevisions("app", rid)).toEqual([]);
  });

  it("writes an audit entry for every change", async () => {
    const onAudit = vi.fn();
    const repository = drizzleRepository(createSqliteDb(":memory:"));
    const app = createApp({ repository, authorize: tokenAuth({ store: repository, adminKeys: [ADMIN] }), audit: { onAudit } });
    const call = (method: string, path: string, body?: unknown) =>
      app.request(`http://k.test${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}), headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN}` } });
    await call("POST", "/surveys", survey);
    const made = await app.request("http://k.test/surveys/app/responses", { method: "POST", body: JSON.stringify({ answers: { name: "A" } }), headers: { "content-type": "application/json" } });
    const id = ((await made.json()) as { id: string }).id;
    await call("PATCH", `/surveys/app/responses/${id}/review`, { status: "in-review" });
    await call("POST", `/surveys/app/responses/${id}/decisions`, { decision: "approve" });
    await call("PUT", `/surveys/app/responses/${id}/answers`, { answers: { name: "B" } });
    await app.audit.flush();
    const actions = (await repository.listAudit({ limit: 50 })).map((e) => `${e.method} ${e.action}`);
    expect(actions).toEqual(expect.arrayContaining(["PATCH response:review", "POST response:review", "PUT response:edit"]));
  });
});

describe("an answer edit and the approval steps", () => {
  const approve = async (send: Awaited<ReturnType<typeof setup>>["send"], id: string) => (await send("POST", `/surveys/app/responses/${id}/decisions`, { decision: "approve" })).json();
  const review = async (send: Awaited<ReturnType<typeof setup>>["send"], id: string) => (await send("GET", `/surveys/app/responses/${id}/review`)).json();
  const edit = (send: Awaited<ReturnType<typeof setup>>["send"], id: string, amount: number) => send("PUT", `/surveys/app/responses/${id}/answers`, { answers: { amount } });

  it("reopens an approved response when a step now applies that has not approved it", async () => {
    const { send, respond, mails } = await setup();
    const id = await respond({ name: "Ann", amount: 500 });
    await send("PATCH", `/surveys/app/responses/${id}/review`, { status: "in-review" });
    expect(await approve(send, id)).toMatchObject({ status: "approved" });
    expect((await edit(send, id, 600)).status).toBe(200);
    expect(await review(send, id)).toMatchObject({ status: "approved" });
    expect((await edit(send, id, 5000)).status).toBe(200);
    expect(await review(send, id)).toMatchObject({ status: "in-review", pendingStep: { name: "Finance" } });
    expect(mails.at(-1)?.to).toBe("money@example.com");
    expect(await approve(send, id)).toMatchObject({ status: "approved" });
    // Finance has approved: the step need not decide again when it applies again.
    await edit(send, id, 500);
    await edit(send, id, 7000);
    expect(await review(send, id)).toMatchObject({ status: "approved" });
  });

  it("never counts an approval for another step, also one that appears before or shares a name", async () => {
    const steps = [
      { name: "Check", approvers: ["money@example.com"], when: { question: "amount", op: "gt", value: 1000 } },
      { name: "Check", approvers: ["lead@example.com"] },
    ];
    const { send, respond } = await setup({ survey: { ...survey, settings: { responseEdits: true, workflow: steps } } });
    const id = await respond({ name: "Ann", amount: 500 });
    await send("PATCH", `/surveys/app/responses/${id}/review`, { status: "in-review" });
    expect(await approve(send, id)).toMatchObject({ status: "approved", decisions: [{ step: "Check", nth: 1 }] });
    await edit(send, id, 5000);
    expect(await review(send, id)).toMatchObject({ status: "in-review", pendingStep: { approvers: ["money@example.com"] } });
  });
});

describe("a quality recompute", () => {
  it("writes only the quality, keeping meta changed while it ran", async () => {
    const { send, respond, repository } = await setup({ survey: { ...survey, settings: { quality: {} } } });
    const id = await respond({ name: "Ann", amount: 1 });
    const page = repository.listResponsesPage.bind(repository);
    vi.spyOn(repository, "listResponsesPage").mockImplementation(async (surveyId, options) => {
      const rows = await page(surveyId, options);
      // Written after the recount has read the response.
      if (rows.length) await repository.setResponseMeta("app", id, { note: "newer" });
      return rows;
    });
    expect((await send("POST", "/surveys/app/quality/recompute")).status).toBe(200);
    expect((await repository.loadResponse("app", id))!.response.meta).toEqual({ note: "newer", quality: { flags: [] } });
  });
});

describe("a decision's reply", () => {
  it("goes only to an address of the response, and says nothing of the others", async () => {
    const { send, respond, mails } = await setup();
    const id = await respond({ name: "Ann", amount: 500, mail: "Ann@Example.com" });
    await send("PATCH", `/surveys/app/responses/${id}/review`, { status: "in-review" });
    const decide = (to: string) => send("POST", `/surveys/app/responses/${id}/decisions`, { decision: "approve", reply: { to, message: "Hi" } });
    const refused = await decide("someone@example.org");
    expect(refused.status).toBe(400);
    expect((await refused.text()).toLowerCase()).not.toContain("ann@example.com");
    expect((await (await send("GET", `/surveys/app/responses/${id}/review`)).json()).decisions).toEqual([]);
    expect((await decide("ann@example.com")).status).toBe(200);
    await vi.waitFor(() => expect(mails.at(-1)).toMatchObject({ to: "Ann@Example.com", text: "Hi" }));
  });

  it("may go to the contact whose invitation the response answered", async () => {
    const { send, respond, repository } = await setup();
    const id = await respond({ name: "Bo", amount: 1 });
    const at = new Date().toISOString();
    await repository.createList("app", { id: "l1", name: "L", createdAt: at }, [{ email: "bo@example.com" }]);
    const [contact] = await repository.invitable("app", "l1", "email");
    await repository.addInvite({ id: "i1", surveyId: "app", listId: "l1", contactId: contact!.id, tokenHashes: ["h"], channel: "email", remindAfterDays: null, maxReminders: null, reminderSubject: null, reminderMessage: null, sentAt: at, remindedAt: null, reminders: 0, startedAt: null, completedAt: null, responseId: null });
    await repository.markCompleted("i1", id, at);
    await send("PATCH", `/surveys/app/responses/${id}/review`, { status: "in-review" });
    expect((await send("POST", `/surveys/app/responses/${id}/decisions`, { decision: "approve", reply: { to: "bo@example.com", message: "Hi" } })).status).toBe(200);
  });
});

describe("a respondent's edit and the approval steps", () => {
  const review = async (send: Awaited<ReturnType<typeof setup>>["send"], id: string) => (await send("GET", `/surveys/app/responses/${id}/review`)).json();
  const approve = (send: Awaited<ReturnType<typeof setup>>["send"], id: string) => send("POST", `/surveys/app/responses/${id}/decisions`, { decision: "approve" });
  const start = async (send: Awaited<ReturnType<typeof setup>>["send"], answers: Record<string, unknown>, status?: "partial") => {
    const saved = (await (await send("POST", "/surveys/app/responses", { answers, ...(status ? { status } : {}) }, {})).json()) as { id: string; resumeToken: string };
    await send("PATCH", `/surveys/app/responses/${saved.id}/review`, { status: "in-review" });
    expect((await approve(send, saved.id)).status).toBe(200);
    expect(await review(send, saved.id)).toMatchObject({ status: "approved" });
    return saved;
  };
  const update = (send: Awaited<ReturnType<typeof setup>>["send"], saved: { id: string; resumeToken: string }, answers: Record<string, unknown>) =>
    send("PATCH", `/surveys/app/responses/${saved.id}`, { token: saved.resumeToken, answers }, {});

  it("reopens an approval when a submitted response is changed with its token", async () => {
    const { send, mails } = await setup({ survey: { ...survey, settings: { ...survey.settings, allowEdit: true } } });
    const saved = await start(send, { name: "Ann", amount: 500 });
    expect((await update(send, saved, { name: "Ann", amount: 5000 })).status).toBe(200);
    expect(await review(send, saved.id)).toMatchObject({ status: "in-review", pendingStep: { name: "Finance" } });
    expect(mails.at(-1)).toMatchObject({ to: "money@example.com" });
    expect(mails.at(-1)!.text).toContain("http://k.test/surveys/app/responses/");
  });

  it("reopens an approval given to a draft that is then completed with other answers", async () => {
    const { send } = await setup();
    const saved = await start(send, { name: "Ann", amount: 500 }, "partial");
    expect((await update(send, saved, { name: "Ann", amount: 5000 })).status).toBe(200);
    expect(await review(send, saved.id)).toMatchObject({ status: "in-review", pendingStep: { name: "Finance" } });
  });
});

describe("personal answers and what an editor controls", () => {
  const editor = () => ({ cookie: cookieFor("e", "money@example.com", "editor") });
  const elements = survey.pages[0]!.elements;

  it("takes a decision with an unknown reply address from someone who may not read personal answers, and sends nothing to it", async () => {
    const { send, respond, mails } = await setup();
    const outcome = async (to: string) => {
      const id = await respond({ name: "Ann", amount: 500, mail: "ann@example.com" });
      await send("PATCH", `/surveys/app/responses/${id}/review`, { status: "in-review" });
      await send("POST", `/surveys/app/responses/${id}/decisions`, { decision: "approve" });
      await send("PUT", `/surveys/app/responses/${id}/answers`, { answers: { amount: 5000 } });
      const res = await send("POST", `/surveys/app/responses/${id}/decisions`, { decision: "approve", reply: { to, message: `to ${to}` } }, editor());
      const body = (await res.json()) as { status: string };
      return [res.status, body.status];
    };
    expect(await outcome("guess@example.org")).toEqual([200, "approved"]);
    expect(await outcome("ann@example.com")).toEqual([200, "approved"]);
    await vi.waitFor(() => expect(mails.some((m) => m.text === "to ann@example.com")).toBe(true));
    expect(mails.some((m) => m.to === "guess@example.org")).toBe(false);
  });

  it("applies a step whose condition reads a personal answer to every response", async () => {
    const workflow = [{ name: "Bank", approvers: ["money@example.com"], when: { question: "iban", op: "contains", value: "GUESS" } }];
    const { send, respond } = await setup({ survey: { ...survey, settings: { workflow } } });
    const id = await respond({ name: "Ann", iban: "BG00" });
    await send("PATCH", `/surveys/app/responses/${id}/review`, { status: "in-review" });
    expect(await (await send("GET", `/surveys/app/responses/${id}/review`, undefined, editor())).json()).toMatchObject({ pendingStep: { name: "Bank" } });
  });

  it("refuses an editor's correction that a condition on a personal answer would drop", async () => {
    const probe = { id: "probe", type: "text", title: "Probe", visibleIf: { question: "iban", op: "notEmpty" } };
    const { send, respond, answersOf } = await setup({ survey: { ...survey, pages: [{ id: "p", elements: [...elements, probe] }] } });
    const id = await respond({ name: "Ann", iban: "BG00", probe: "old" });
    const res = await send("PUT", `/surveys/app/responses/${id}/answers`, { answers: { probe: "new" } }, editor());
    expect(res.status).toBe(400);
    expect((await answersOf(id)).answers.probe).toBe("old");
    expect((await send("PUT", `/surveys/app/responses/${id}/answers`, { answers: { probe: "new" } })).status).toBe(200);
    expect((await answersOf(id)).answers.probe).toBe("new");
  });

  it("counts two approvals without nth for two steps of one name", async () => {
    const workflow = [{ name: "Check", approvers: ["lead@example.com"] }, { name: "Check", approvers: ["money@example.com"] }];
    const { send, respond, repository } = await setup({ survey: { ...survey, settings: { responseEdits: true, workflow } } });
    const id = await respond({ name: "Ann", amount: 500 });
    const at = new Date().toISOString();
    const decision = { step: "Check", by: "lead", decision: "approve" as const, at };
    await repository.changeReview("app", id, () => ({ responseId: id, status: "approved", assignee: null, tags: [], notes: [], decisions: [decision, decision], updatedAt: at }));
    await send("PUT", `/surveys/app/responses/${id}/answers`, { answers: { amount: 600 } });
    expect(await (await send("GET", `/surveys/app/responses/${id}/review`)).json()).toMatchObject({ status: "approved" });
  });

  it("does not take a reply address from an invitation in an anonymous survey", async () => {
    const { send, respond, repository } = await setup({ survey: { ...survey, settings: { anonymous: true, workflow: survey.settings.workflow } } });
    const id = await respond({ name: "Ann", amount: 500 });
    repository.responseContactEmails = async () => ["contact@example.com"];
    await send("PATCH", `/surveys/app/responses/${id}/review`, { status: "in-review" });
    const res = await send("POST", `/surveys/app/responses/${id}/decisions`, { decision: "approve", reply: { to: "contact@example.com", message: "hi" } });
    expect(res.status).toBe(400);
  });

  it("does not check an editor's change against conditions on personal answers", async () => {
    const probe = { id: "probe", type: "text", title: "Probe", validators: [{ type: "expression", expr: "{iban} != 'BG00'" }] };
    const { send, respond } = await setup({ survey: { ...survey, pages: [{ id: "p", elements: [...elements, probe] }] } });
    const statuses = [];
    for (const iban of ["BG00", "BG11"]) {
      const id = await respond({ name: "Ann", iban });
      statuses.push((await send("PUT", `/surveys/app/responses/${id}/answers`, { answers: { probe: "x" } }, editor())).status);
      expect((await (await send("GET", "/surveys/app/responses?limit=100")).json() as { items: { id: string; answers: { iban: string } }[] }).items.find((r) => r.id === id)!.answers.iban).toBe(iban);
    }
    expect(statuses).toEqual([200, 200]);
    // The rule is in force for someone who may read the answers.
    const id = await respond({ name: "Ann", iban: "BG00" });
    expect((await send("PUT", `/surveys/app/responses/${id}/answers`, { answers: { probe: "x" } })).status).toBe(400);
  });

  it("does not score a quiz again on a personal answer for an editor", async () => {
    const scored = elements.map((el) => (el.id === "iban" ? { ...el, correctAnswer: "BG00" } : el));
    const { send, respond, repository } = await setup({ survey: { ...survey, settings: { responseEdits: true, quiz: {} }, pages: [{ id: "p", elements: scored }] } });
    const id = await respond({ name: "Ann", iban: "BG11" });
    const quiz = async () => (await repository.loadResponse("app", id))!.response.meta!.quiz;
    const before = await quiz();
    // The editor's guess at the answer, in the survey.
    await send("PUT", "/surveys/app", { ...survey, settings: { responseEdits: true, quiz: {} }, pages: [{ id: "p", elements: elements.map((el) => (el.id === "iban" ? { ...el, correctAnswer: "BG11" } : el)) }] });
    expect((await send("PUT", `/surveys/app/responses/${id}/answers`, { answers: { name: "Anne" } }, editor())).status).toBe(200);
    expect(await quiz()).toEqual(before);
    expect((await send("PUT", `/surveys/app/responses/${id}/answers`, { answers: { name: "Ann" } })).status).toBe(200);
    expect(await quiz()).toMatchObject({ score: 1 });
  });

  it("flags nothing for an attention check on a personal answer, also once the mark is gone", async () => {
    const { send, respond, repository } = await setup({ survey: { ...survey, settings: { quality: {} } } });
    const id = await respond({ name: "Ann", iban: "BG00" });
    const checked = elements.map((el) => (el.id === "iban" ? { ...el, attentionCheck: { expected: "GUESS" } } : el));
    const unmarked = checked.map(({ pii, ...el }: Record<string, unknown>) => (el.id === "iban" ? el : { ...el, ...(pii ? { pii } : {}) }));
    for (const next of [checked, unmarked]) {
      expect((await send("PUT", "/surveys/app", { ...survey, settings: { quality: {} }, pages: [{ id: "p", elements: next }] })).status).toBe(200);
      expect(await (await send("POST", "/surveys/app/quality/recompute", undefined, editor())).json()).toEqual({ checked: 1, flagged: 0 });
      expect((await repository.loadResponse("app", id))!.response.meta!.quality).toMatchObject({ flags: [] });
    }
  });
});

describe("a quiz rescore", () => {
  it("writes only meta.quiz, keeping what was written since the response was read", async () => {
    const quiz = { ...survey, settings: { responseEdits: true, quiz: { releaseScores: "manual" } } };
    const { send, respond, repository } = await setup({ survey: quiz });
    const id = await respond({ name: "Ann", amount: 1 });
    const edit = repository.editAnswers.bind(repository);
    vi.spyOn(repository, "editAnswers").mockImplementation(async (...args) => {
      const revision = await edit(...args);
      // Written after the route read the response: a quality recompute and a released score.
      await repository.setResponseMeta("app", id, { quality: { flags: [] }, quiz: { score: 0, max: 0, released: true } });
      return revision;
    });
    expect((await send("PUT", `/surveys/app/responses/${id}/answers`, { answers: { amount: 2 } })).status).toBe(200);
    expect((await repository.loadResponse("app", id))!.response.meta).toMatchObject({ quality: { flags: [] }, quiz: { released: true } });
  });
});
