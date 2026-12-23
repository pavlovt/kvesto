/**
 * The repository's own behaviour, run on every database it supports: SQLite, Postgres in-process (PGlite) and, with
 * `KVESTO_TEST_POSTGRES_URL`, a Postgres server. Whatever a test here expects, each backend must do alike.
 */
import { describe, expect, it } from "vitest";
import type { Survey } from "@kvesto/schema";
import { createAuditLog } from "../src/audit.js";
import { createWebhookDispatcher } from "../src/webhooks.js";
import { memoryFileStore } from "../src/file-store.js";
import { QuotaFullError, ResponseCompleteError, SurveyFullError } from "../src/repository.js";
import { backends, rawOf } from "./backends.js";
import type { DrizzleRepository } from "../src/index.js";

const survey = (id: string, title = "Survey"): Survey =>
  ({ schemaVersion: 1, id, title, pages: [{ id: "p", elements: [{ id: "q", type: "text", title: "Q" }] }] }) as unknown as Survey;

describe.each(backends)("repository on $name", ({ make, pair, share }) => {
  it("keeps surveys, drafts and published versions", async () => {
    const repo = await make();
    await repo.createSurvey(survey("a", "First"));
    expect(await repo.surveyExists("a")).toBe(true);
    expect(await repo.surveyExists("b")).toBe(false);
    await repo.saveSurvey(survey("a", "Renamed"));
    expect((await repo.listSurveys()).map((s) => [s.id, s.title, s.responseCount])).toEqual([["a", "Renamed", 0]]);
    expect(await repo.publishSurvey!("nope")).toBeNull();
    // Never published: the listing says nothing of a version.
    expect(Object.keys((await repo.listSurveys())[0]!).sort()).toEqual(["id", "responseCount", "title", "updatedAt"]);
    const v1 = (await repo.publishSurvey!("a", "first publish"))!;
    expect(v1).toMatchObject({ version: 1, note: "first publish" });
    // The listing names the published version and when, so a draft saved after it shows as having changes.
    const listed = (await repo.listSurveys())[0]!;
    expect(listed).toMatchObject({ publishedVersion: 1, publishedAt: v1.createdAt });
    expect(listed.updatedAt! <= listed.publishedAt!).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 5)); // timestamps are in milliseconds
    await repo.saveSurvey(survey("a", "Draft after"));
    const changed = (await repo.listSurveys())[0]!;
    expect(changed.updatedAt! > changed.publishedAt!).toBe(true);
    expect((await repo.loadSurvey("a"))!.title).toBe("Renamed"); // respondents still see the published one
    expect((await repo.loadDraft!("a"))!.title).toBe("Draft after");
    expect((await repo.publishSurvey!("a"))!.version).toBe(2);
    expect((await repo.listVersions!("a")).map((v) => v.version)).toEqual([2, 1]);
    expect((await repo.loadVersion!("a", 1))!.title).toBe("Renamed");
    await repo.deleteSurvey("a");
    expect(await repo.loadSurvey("a")).toBeNull();
  });

  it("stores responses, pages through them and counts the complete ones", async () => {
    const repo = await make();
    await repo.createSurvey(survey("s"));
    for (let i = 0; i < 5; i++) await repo.saveResponse("s", { answers: { q: `a${i}` } });
    await repo.savePartialResponse("s", { answers: { q: "draft" }, status: "partial" }, "hash");
    expect(await repo.countResponses("s")).toBe(5);
    expect(await repo.countResponses("s", { status: "all" })).toBe(6);
    expect((await repo.listSurveys())[0]!.responseCount).toBe(5);
    const first = await repo.listResponsesPage("s", { limit: 2, offset: 0 });
    expect(first).toHaveLength(2);
    const next = await repo.listResponsesPage("s", { limit: 10, offset: 0, after: { createdAt: first[1]!.createdAt, id: first[1]!.id } });
    expect(next).toHaveLength(3);
    expect(new Set([...first, ...next].map((r) => r.id)).size).toBe(5); // no skips, no repeats
    expect((await repo.listResponses("s")).length).toBe(6);
  });

  it("filters responses on hidden fields, answers, test flag, dates, versions, quality flags and review state", async () => {
    const repo = await make();
    await repo.createSurvey(survey("s"));
    await repo.publishSurvey!("s");
    const a = await repo.saveResponse("s", { answers: { q: "x", n: 5, ok: true }, meta: { hidden: { src: "mail" }, quality: { flags: ["speeding"] } } });
    const b = await repo.saveResponse("s", { answers: { q: "y", n: 7 }, meta: { hidden: { src: "web" }, quality: { flags: [] } } });
    const t = await repo.saveResponse("s", { answers: { q: "z" }, meta: { test: true } });
    const c = await repo.saveResponse("s", { answers: { tags: ["red", "blue"] } });
    const ids = async (filter: Parameters<typeof repo.countResponses>[1]) => (await repo.listResponsesPage("s", { limit: 10, offset: 0, ...filter })).map((r) => r.id).sort();
    expect(await ids({ hidden: { src: "mail" } })).toEqual([a.id]);
    expect(await ids({ answers: { n: "7" } })).toEqual([b.id]);
    expect(await ids({ answers: { q: "x", n: "5" } })).toEqual([a.id]);
    expect(await ids({ answers: { ok: "true" } })).toEqual([a.id]);
    expect(await ids({ answers: { ok: "false" } })).toEqual([]);
    expect(await ids({ answers: { tags: "red" } })).toEqual([c.id]); // a list answer matches when it contains the value
    expect(await ids({ answers: { tags: "blue" } })).toEqual([c.id]);
    expect(await ids({ answers: { tags: "green" } })).toEqual([]);
    expect(await ids({})).toEqual([a.id, b.id, c.id].sort()); // tests are left out
    expect(await ids({ test: "only" })).toEqual([t.id]);
    expect(await ids({ test: "include" })).toEqual([a.id, b.id, c.id, t.id].sort());
    expect(await ids({ surveyVersion: 1 })).toEqual([a.id, b.id, c.id].sort());
    expect(await ids({ surveyVersion: 2 })).toEqual([]);
    expect(await ids({ from: "2999-01-01T00:00:00.000Z" })).toEqual([]);
    expect(await ids({ to: "2999-01-01T00:00:00.000Z" })).toEqual([a.id, b.id, c.id].sort());
    expect(await ids({ flag: "speeding" })).toEqual([a.id]);
    expect(await ids({ unflagged: true })).toEqual([b.id, c.id].sort());
    await repo.saveReview("s", { responseId: a.id, status: "approved", assignee: "ann", tags: ["vip", "late"], notes: [], decisions: [], updatedAt: "2026-01-01T00:00:00.000Z" });
    expect(await ids({ reviewStatus: "approved" })).toEqual([a.id]);
    expect(await ids({ reviewStatus: "new" })).toEqual([b.id, c.id].sort());
    expect(await ids({ assignee: "ann" })).toEqual([a.id]);
    expect(await ids({ tag: "vip" })).toEqual([a.id]);
    expect(await ids({ tag: "other" })).toEqual([]);
  });

  it("updates, completes once, and deletes responses", async () => {
    const repo = await make();
    await repo.createSurvey(survey("s"));
    const draft = await repo.savePartialResponse("s", { answers: { q: "1" }, status: "partial" }, "tok", { id: "r1", key: "k1" });
    expect(await repo.hasRespondent("s", "k1")).toBe(true);
    expect((await repo.loadResponse("s", draft.id))!.tokenHash).toBe("tok");
    const done = await repo.updateResponse("s", draft.id, { answers: { q: "2" }, status: "complete" }, { onlyIfPartial: true });
    expect(done).toMatchObject({ status: "complete", answers: { q: "2" } });
    await expect(repo.updateResponse("s", draft.id, { answers: { q: "3" } }, { onlyIfPartial: true })).rejects.toBeInstanceOf(ResponseCompleteError);
    await repo.setResponseMeta("s", draft.id, { note: "kept" });
    expect((await repo.loadResponse("s", draft.id))!.response).toMatchObject({ meta: { note: "kept" }, answers: { q: "2" } });
    expect((await repo.deleteResponse("s", draft.id))!.id).toBe(draft.id);
    expect(await repo.deleteResponse("s", draft.id)).toBeNull();
    const old = await repo.saveResponse("s", { answers: { q: "old" } });
    expect((await repo.deleteResponsesBefore("s", "2999-01-01T00:00:00.000Z")).map((r) => r.id)).toEqual([old.id]);
    await repo.saveResponse("s", { answers: { q: "t" }, meta: { test: true } });
    expect(await repo.deleteTestResponses("s")).toBe(1);
  });

  it("finds a retried submission by its key, and takes each respondent key once", async () => {
    const repo = await make();
    await repo.createSurvey(survey("s"));
    const first = await repo.saveResponse("s", { answers: { q: "1" } }, { idempotencyKey: "k-1", respondent: { key: "me" } });
    expect((await repo.findResponseByKey("s", "k-1"))!.id).toBe(first.id);
    expect(await repo.findResponseByKey("s", "k-2")).toBeNull();
    await expect(repo.saveResponse("s", { answers: { q: "2" } }, { respondent: { key: "me" } })).rejects.toThrow();
    await expect(repo.saveResponse("s", { answers: { q: "2" } }, { idempotencyKey: "k-1" })).rejects.toThrow();
  });

  it("stops at the response limit and at a full quota, and counts quotas", async () => {
    const repo = await make();
    await repo.createSurvey(survey("s"));
    await repo.saveResponse("s", { answers: {} }, { maxResponses: 2 });
    await repo.saveResponse("s", { answers: {} }, { maxResponses: 2 });
    await expect(repo.saveResponse("s", { answers: {} }, { maxResponses: 2 })).rejects.toBeInstanceOf(SurveyFullError);
    expect(await repo.countResponses("s")).toBe(2);
    await repo.createSurvey(survey("q"));
    const quotas = [{ id: "eu", limit: 1 }];
    const kept = await repo.saveResponse("q", { answers: {} }, { quotas });
    await expect(repo.saveResponse("q", { answers: {} }, { quotas })).rejects.toBeInstanceOf(QuotaFullError);
    expect(await repo.quotaCounts("q")).toEqual({ eu: 1 });
    // Editing a response works out its place again; deleting it frees the place.
    await repo.updateResponse("q", kept.id, { answers: { x: 1 } }, { quotas });
    expect(await repo.quotaCounts("q")).toEqual({ eu: 1 });
    await repo.deleteResponse("q", kept.id);
    expect(await repo.quotaCounts("q")).toEqual({});
  });

  it("lets only one of several simultaneous responses take the last place", async () => {
    const repo = await make();
    await repo.createSurvey(survey("s"));
    const results = await Promise.allSettled(Array.from({ length: 4 }, () => repo.saveResponse("s", { answers: {} }, { maxResponses: 1, quotas: [{ id: "one", limit: 1 }] })));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await repo.countResponses("s")).toBe(1);
  });

  it("keeps webhooks and their deliveries", async () => {
    const repo = await make();
    await repo.createSurvey(survey("s"));
    const hook = await repo.createWebhook({ surveyId: "s", url: "https://x.test/h", events: ["response.completed"], secret: "sec" });
    expect((await repo.listWebhooks("s")).map((w) => w.id)).toEqual([hook.id]);
    const d = await repo.createDelivery({ webhookId: hook.id, event: "response.completed", payload: "{}" });
    expect((await repo.dueDeliveries("2999-01-01T00:00:00.000Z", 10))[0]).toMatchObject({ id: d.id, url: "https://x.test/h", secret: "sec" });
    await repo.updateDelivery(d.id, { status: "succeeded", attempts: 1, lastStatusCode: 200, nextAttemptAt: null });
    expect(await repo.dueDeliveries("2999-01-01T00:00:00.000Z", 10)).toEqual([]);
    expect((await repo.listDeliveries(hook.id, 5))[0]).toMatchObject({ status: "succeeded", attempts: 1, lastStatusCode: 200 });
    expect(await repo.deleteWebhook("s", hook.id)).toBe(true);
    expect(await repo.deleteWebhook("s", hook.id)).toBe(false);
  });

  it("keeps files, finds the ones nothing refers to, and counts bytes", async () => {
    const repo = await make();
    await repo.createSurvey(survey("s"));
    const bytes = new Uint8Array([1, 2, 3, 4, 5]);
    const kept = await repo.saveFile({ surveyId: "s", questionId: "f", name: "a.png", type: "image/png", size: 5 }, bytes);
    const lost = await repo.saveFile({ surveyId: "s", questionId: "f", name: "b.png", type: "image/png", size: 5 }, bytes);
    expect([...(await repo.loadFile("s", kept.id))!.data]).toEqual([1, 2, 3, 4, 5]);
    expect(await repo.fileBytes("s")).toBe(10);
    expect(await repo.fileSizes("s", [kept.id, "missing"])).toEqual({ [kept.id]: 5 });
    await repo.saveResponse("s", { answers: { f: `/surveys/s/files/${kept.id}` } });
    expect(await repo.deleteOrphanFiles("2999-01-01T00:00:00.000Z")).toBe(1);
    expect(await repo.loadFile("s", lost.id)).toBeNull();
    expect(await repo.deleteFiles("s", [kept.id])).toBe(1);
    expect(await repo.loadFile("s", kept.id)).toBeNull();
  });

  it("deletes the files of a survey that no response of the survey mentions (M93)", async () => {
    const store = memoryFileStore();
    const repo = await make({ fileStore: store });
    await repo.createSurvey(survey("s"));
    await repo.createSurvey(survey("t"));
    const put = (surveyId: string) => repo.saveFile({ surveyId, questionId: "f", name: "a.png", type: "image/png", size: 3 }, new Uint8Array([1, 2, 3]));
    const free = await put("s");
    const kept = await put("s");
    const other = await put("t");
    const alsoFree = await put("s");
    expect(await repo.deleteUnreferencedFiles("s", [])).toBe(0);
    // A response of the same survey keeps its file, one of another survey that holds the id keeps nothing.
    await repo.saveResponse("s", { answers: { f: [{ url: `/surveys/s/files/${kept.id}` }] } });
    await repo.saveResponse("t", { answers: { f: [{ url: `/surveys/s/files/${free.id}` }] } });
    // The ids of another survey are not touched, and neither are files that are not named.
    expect(await repo.deleteUnreferencedFiles("s", [free.id, kept.id, other.id, "missing"])).toBe(1);
    expect(await repo.loadFile("s", free.id)).toBeNull();
    expect(await repo.loadFile("s", kept.id)).not.toBeNull();
    expect(await repo.loadFile("t", other.id)).not.toBeNull();
    expect(await repo.loadFile("s", alsoFree.id)).not.toBeNull();
    // With a file store the object goes only with the deleted file.
    expect([...store.objects.keys()].sort()).toEqual([`s/${alsoFree.id}`, `s/${kept.id}`, `t/${other.id}`].sort());
    // Once the last response that names a file is gone, the file can go.
    const [mine] = await repo.listResponses("s");
    await repo.deleteResponse("s", mine!.id);
    expect(await repo.deleteUnreferencedFiles("s", [kept.id])).toBe(1);
    expect([...store.objects.keys()]).not.toContain(`s/${kept.id}`);
  });

  it("gives a file to the first response that claims it, and deletes a response's own files (M93)", async () => {
    const store = memoryFileStore();
    const repo = await make({ fileStore: store });
    await repo.createSurvey(survey("s"));
    await repo.createSurvey(survey("t"));
    const put = (surveyId: string) => repo.saveFile({ surveyId, questionId: "f", name: "a.png", type: "image/png", size: 3 }, new Uint8Array([1, 2, 3]));
    const mine = await put("s");
    const theirs = await put("s");
    const unclaimed = await put("s");
    const elsewhere = await put("t");
    await repo.claimFiles("s", "r1", [mine.id, elsewhere.id]);
    await repo.claimFiles("s", "r2", [mine.id, theirs.id]);
    await repo.claimFiles("s", "r1", []);
    // The owner is not part of what a file is read as.
    expect((await repo.loadFile("s", mine.id))!.file).not.toHaveProperty("responseId");
    expect(await repo.deleteOwnedFiles("t", "r1")).toBe(0);
    expect(await repo.deleteOwnedFiles("s", "r1")).toBe(1);
    expect(await repo.loadFile("s", mine.id)).toBeNull();
    for (const f of [theirs, unclaimed]) expect(await repo.loadFile("s", f.id)).not.toBeNull();
    expect(await repo.loadFile("t", elsewhere.id)).not.toBeNull();
    expect([...store.objects.keys()].sort()).toEqual([`s/${theirs.id}`, `s/${unclaimed.id}`, `t/${elsewhere.id}`].sort());
  });

  it("keeps tokens, an audit chain, library items and reports", async () => {
    const repo = await make();
    await repo.createSurvey(survey("s"));
    await repo.createToken({ id: "t1", name: "CI", hash: "h", actions: ["survey:read"], surveyIds: ["s"], expiresAt: null, createdAt: "2026-01-01T00:00:00.000Z", lastUsedAt: null, revokedAt: null });
    expect(await repo.findToken("t1")).toMatchObject({ name: "CI", surveyIds: ["s"], hash: "h" });
    await repo.touchToken("t1", "2026-02-01T00:00:00.000Z");
    expect((await repo.listTokens())[0]).toMatchObject({ id: "t1", lastUsedAt: "2026-02-01T00:00:00.000Z" });
    expect(await repo.revokeToken("t1", "2026-03-01T00:00:00.000Z")).toBe(true);
    expect(await repo.revokeToken("nope", "2026-03-01T00:00:00.000Z")).toBe(false);

    expect(await repo.auditTail()).toEqual({ hash: null, seq: 1 });
    const entry = (seq: number, hash: string) => ({ seq, at: `2026-01-0${seq}T00:00:00.000Z`, actor: "api-key", action: "survey:read", method: "GET", path: "/surveys", surveyId: null, status: 200, ip: "::1", requestId: `r${seq}`, hash });
    await repo.appendAudit(entry(1, "aa"));
    await repo.appendAudit(entry(2, "bb"));
    expect(await repo.auditTail()).toEqual({ hash: "bb", seq: 3 });
    expect((await repo.listAudit({ after: 1, limit: 10 })).map((e) => e.seq)).toEqual([2]);

    const item = await repo.addLibraryItem({ name: "Email", element: { type: "text" } }, null, null);
    expect((await repo.listLibraryItems(null)).map((i) => i.id)).toEqual([item.id]);
    expect(await repo.removeLibraryItem(item.id, null)).toBe(true);
    expect(await repo.removeLibraryItem(item.id, null)).toBe(false);

    await repo.createReport({ id: "r1", surveyId: "s", name: "R", config: { a: 1 }, minimum: 5, hash: "rh", expiresAt: null, createdBy: null, createdAt: "2026-01-01T00:00:00.000Z", revokedAt: null });
    expect((await repo.findReport("r1"))!.hash).toBe("rh");
    expect((await repo.listReports("s"))[0]).toMatchObject({ name: "R", minimum: 5, config: { a: 1 } });
    expect(await repo.revokeReport("s", "r1", "2026-02-01T00:00:00.000Z")).toBe(true);
    expect(await repo.revokeReport("s", "r1", "2026-02-01T00:00:00.000Z")).toBe(false);
  });

  it("keeps one audit chain when two servers on the database append at once", async () => {
    // Each server has its own audit log (and in-process queue); only the database can order their entries.
    const logs = (await pair()).map((repo) => createAuditLog(repo));
    const input = (i: number) => ({ at: "2026-01-01T00:00:00.000Z", actor: "api-key", action: "survey:read", method: "GET", path: "/surveys", surveyId: null, status: 200, ip: "::1", requestId: `r${i}` });
    const written = await Promise.allSettled(Array.from({ length: 20 }, (_, i) => logs[i % 2]!.write(input(i))));
    expect(written.filter((w) => w.status === "rejected")).toEqual([]);
    expect(await logs[0]!.verify()).toEqual({ ok: true });
    expect(await logs[1]!.verify()).toEqual({ ok: true });
    const seqs = written.map((w) => (w as PromiseFulfilledResult<{ seq: number }>).value.seq).sort((a, b) => a - b);
    expect(seqs).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });

  it("keeps reviews, and the revisions of edited answers", async () => {
    const repo = await make();
    await repo.createSurvey(survey("s"));
    const r = await repo.saveResponse("s", { answers: { q: "before" } });
    expect(await repo.getReview("s", r.id)).toBeNull();
    const review = { responseId: r.id, status: "approved", assignee: null, tags: ["a"], notes: [{ id: "n1", at: "t", by: "u", text: "ok" }], decisions: [], updatedAt: "2026-01-01T00:00:00.000Z" };
    await repo.saveReview("s", review);
    await repo.saveReview("s", { ...review, status: "rejected" });
    expect(await repo.getReview("s", r.id)).toMatchObject({ status: "rejected", tags: ["a"], notes: [{ text: "ok" }] });
    expect(await repo.listReviews("s")).toHaveLength(1);
    const revision = (await repo.editAnswers("s", r.id, { q: "after" }, "ann", "typo"))!;
    expect(revision).toMatchObject({ before: { q: "before" }, after: { q: "after" }, by: "ann" });
    expect((await repo.loadResponse("s", r.id))!.response.answers).toEqual({ q: "after" });
    expect((await repo.listRevisions("s", r.id)).map((x) => x.reason)).toEqual(["typo"]);
    expect((await repo.originalAnswers("s")).get(r.id)).toEqual({ q: "before" });
    // A second and third edit, and a response edited once: each response shows the answers of its first revision only.
    await repo.editAnswers("s", r.id, { q: "third" }, "ann", "again");
    const other = await repo.saveResponse("s", { answers: { q: "other" } });
    await repo.editAnswers("s", other.id, { q: "other2" }, "ann", null);
    const originals = await repo.originalAnswers("s");
    expect(originals.size).toBe(2);
    expect(originals.get(r.id)).toEqual({ q: "before" });
    expect(originals.get(other.id)).toEqual({ q: "other" });
    // Asked for a page of responses: only those, and nothing for none.
    expect([...(await repo.originalAnswers("s", [other.id, "missing"]))]).toEqual([[other.id, { q: "other" }]]);
    expect((await repo.originalAnswers("s", [])).size).toBe(0);
    expect(await repo.editAnswers("s", "missing", {}, "ann", null)).toBeNull();
    await repo.deleteResponse("s", r.id);
    expect(await repo.getReview("s", r.id)).toBeNull(); // goes with the response
    expect(await repo.listRevisions("s", r.id)).toEqual([]);
  });

  it("changes a response's meta from what is stored", async () => {
    const repo = await make();
    await repo.createSurvey(survey("s"));
    const r = await repo.saveResponse("s", { answers: { q: "a" }, meta: { durationMs: 5 } });
    await repo.changeResponseMeta!("s", r.id, (meta) => ({ ...meta, quality: { flags: ["speeder"] } }));
    await repo.changeResponseMeta!("s", "missing", () => ({}));
    expect((await repo.loadResponse("s", r.id))!.response.meta).toEqual({ durationMs: 5, quality: { flags: ["speeder"] } });
  });

  it("knows the email addresses a response was invited at", async () => {
    const repo = await make();
    await repo.createSurvey(survey("s"));
    const at = "2026-01-01T00:00:00.000Z";
    await repo.createList("s", { id: "l1", name: "L", createdAt: at }, [{ email: "a@x.test" }]);
    const [person] = await repo.invitable("s", "l1", "email");
    await repo.addInvite({ id: "i1", surveyId: "s", listId: "l1", contactId: person!.id, tokenHashes: ["h"], channel: "email", remindAfterDays: null, maxReminders: null, reminderSubject: null, reminderMessage: null, sentAt: at, remindedAt: null, reminders: 0, startedAt: null, completedAt: null, responseId: null });
    expect(await repo.responseContactEmails!("s", "resp")).toEqual([]);
    await repo.markCompleted("i1", "resp", at);
    expect(await repo.responseContactEmails!("s", "resp")).toEqual(["a@x.test"]);
    expect(await repo.responseContactEmails!("other", "resp")).toEqual([]);
  });

  it("hands each due webhook delivery to one server only, and again once that server's lease runs out", async () => {
    const [a, b] = await pair();
    await a.createSurvey(survey("s"));
    const hook = await a.createWebhook({ surveyId: "s", url: "https://x.test/h", events: ["response.completed"], secret: "sec" });
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) ids.push((await a.createDelivery({ webhookId: hook.id, event: "response.completed", payload: `{"n":${i}}` })).id);
    const now = Date.now() + 1000;
    const at = (ms: number) => new Date(now + ms).toISOString();
    const [x, y] = await Promise.all([a.dueDeliveries(at(0), 8, at(60_000)), b.dueDeliveries(at(0), 8, at(60_000))]);
    // What neither took (MySQL may lock more rows than it returns) is still there to take; nothing is taken twice.
    const rest = await a.dueDeliveries(at(0), 20, at(60_000));
    expect([...x, ...y, ...rest].map((d) => d.id).sort()).toEqual([...ids].sort());
    expect([...x, ...y][0]).toMatchObject({ url: "https://x.test/h", secret: "sec" });
    expect(await b.dueDeliveries(at(30_000), 20, at(90_000))).toEqual([]);
    // The server holding them stopped: once the lease is over, another one gets them.
    expect((await b.dueDeliveries(at(61_000), 20, at(120_000))).length).toBe(12);
  });

  it("sends each webhook delivery once when two servers deliver at the same time", async () => {
    const [a, b] = await pair();
    await a.createSurvey(survey("s"));
    const hook = await a.createWebhook({ surveyId: "s", url: "https://x.test/h", events: ["response.completed"], secret: "sec" });
    for (let i = 0; i < 30; i++) await a.createDelivery({ webhookId: hook.id, event: "response.completed", payload: `{"n":${i}}` });
    const sent: string[] = [];
    const fetch = (async (_url: string, init: RequestInit) => {
      await new Promise((r) => setTimeout(r, 5));
      sent.push(new Headers(init.headers).get("kvesto-delivery")!);
      return new Response("ok");
    }) as unknown as typeof globalThis.fetch;
    const options = { fetch, outbound: { resolve: async () => ["93.184.216.34"] } };
    const workers = [createWebhookDispatcher(a, options), createWebhookDispatcher(b, options)];
    await Promise.all(workers.map((w) => w.flush()));
    workers.forEach((w) => w.stop());
    expect(sent).toHaveLength(30);
    expect(new Set(sent).size).toBe(30);
  });

  it("changes a review and edits answers one at a time, even from two servers at once", async () => {
    const [a, b] = await pair();
    await a.createSurvey(survey("s"));
    const r = await a.saveResponse("s", { answers: { k0: "0" } });
    const empty = { responseId: r.id, status: "new", assignee: null, tags: [], notes: [], decisions: [], updatedAt: "" };
    // Each change starts from what the one before it stored.
    const decide = (i: number) =>
      (i % 2 ? b : a).changeReview("s", r.id, (before) => {
        const base = before ?? empty;
        return { ...base, decisions: [...base.decisions, { step: `s${i}`, by: "u", decision: "approve" as const, at: "t" }], updatedAt: "2026-01-01T00:00:00.000Z" };
      });
    const saved = await Promise.all(Array.from({ length: 6 }, (_, i) => decide(i)));
    expect(saved.every((x) => x !== null)).toBe(true);
    expect((await a.getReview("s", r.id))!.decisions).toHaveLength(6);
    // A change that gives nothing back stores nothing.
    expect(await b.changeReview("s", r.id, () => null)).toBeNull();
    expect((await a.getReview("s", r.id))!.decisions).toHaveLength(6);

    await Promise.all(Array.from({ length: 6 }, (_, i) => (i % 2 ? b : a).editAnswers("s", r.id, (now) => ({ ...now, [`k${i + 1}`]: String(i + 1) }), "u", null)));
    expect(Object.keys((await a.loadResponse("s", r.id))!.response.answers).sort()).toEqual(["k0", "k1", "k2", "k3", "k4", "k5", "k6"]);
    expect(await a.listRevisions("s", r.id)).toHaveLength(6);
  });

  it("makes a first-time user and a workspace once when two servers race", async () => {
    const [a, b] = await pair();
    const at = "2026-01-01T00:00:00.000Z";
    const [one, two] = await Promise.all([a.signIn({ subject: "s|ann", email: "ann@x.test" }, at), b.signIn({ subject: "s|ann", email: "ann@x.test" }, at)]);
    expect(one.id).toBe(two.id);
    // Only the sign-in that made the user says so.
    expect([one.created, two.created].filter(Boolean)).toHaveLength(1);
    expect(await a.listUsers()).toHaveLength(1);
    const made = await Promise.all([a.createWorkspace({ name: "Team", slug: "team" }, one.id, at), b.createWorkspace({ name: "Team", slug: "team" }, one.id, at)]);
    expect(made.filter(Boolean)).toHaveLength(1);
    expect(await a.listWorkspaces(one.id)).toHaveLength(1);
  });

  it("keeps comments and replies, resolves them, and deletes them with their replies and with the survey", async () => {
    const repo = await make();
    await repo.createSurvey(survey("s"));
    await repo.createSurvey(survey("other"));
    const tick = () => new Promise((r) => setTimeout(r, 2));
    const first = await repo.addComment("s", { elementId: "q", text: "Shorter title?" }, { id: "u1", name: "Ann" });
    expect(first).toMatchObject({ surveyId: "s", elementId: "q", parentId: null, text: "Shorter title?", authorId: "u1", authorName: "Ann", resolvedAt: null });
    await tick();
    const reply = await repo.addComment("s", { elementId: "q", parentId: first.id, text: "Agreed" });
    expect(reply).toMatchObject({ parentId: first.id, authorId: null, authorName: null });
    await tick();
    const replyToReply = await repo.addComment("s", { parentId: reply.id, text: "Done" });
    await tick();
    const general = await repo.addComment("s", { text: "On the survey" });
    await repo.addComment("other", { text: "Elsewhere" });
    expect((await repo.listComments("s")).map((c) => c.text)).toEqual(["Shorter title?", "Agreed", "Done", "On the survey"]);
    expect(await repo.getComment("s", first.id)).toEqual(first);
    expect(await repo.getComment("other", first.id)).toBeNull();

    const resolved = await repo.updateComment("s", first.id, { resolved: true });
    expect(resolved.resolvedAt).toEqual(expect.any(String));
    expect(await repo.updateComment("s", first.id, { text: "Shorter title, please" })).toMatchObject({ text: "Shorter title, please", resolvedAt: resolved.resolvedAt });
    expect(await repo.getComment("s", first.id)).toMatchObject({ text: "Shorter title, please", resolvedAt: resolved.resolvedAt });
    expect((await repo.updateComment("s", first.id, { resolved: false })).resolvedAt).toBeNull();
    expect((await repo.getComment("s", first.id))!.resolvedAt).toBeNull();
    await expect(repo.updateComment("other", first.id, { text: "x" })).rejects.toThrow();

    await repo.removeComment("s", first.id);
    expect((await repo.listComments("s")).map((c) => c.id)).toEqual([general.id]);
    expect(await repo.getComment("s", replyToReply.id)).toBeNull();
    await repo.removeComment("s", "missing");
    await repo.deleteSurvey("s");
    expect(await repo.listComments("s")).toEqual([]);
    expect(await repo.listComments("other")).toHaveLength(1);
  });

  it("deletes a survey's contact lists, contacts and invitations with it", async () => {
    const repo = await make();
    const at = "2026-01-01T00:00:00.000Z";
    await repo.createSurvey(survey("s"));
    await repo.createSurvey(survey("other"));
    for (const id of ["s", "other"]) {
      await repo.createList(id, { id: `list-${id}`, name: "People", createdAt: at }, [{ email: "ann@x.test" }]);
      const [contact] = await repo.invitable(id, `list-${id}`, "email");
      await repo.addInvite({
        id: `invite-${id}`,
        surveyId: id,
        listId: `list-${id}`,
        contactId: contact!.id,
        tokenHashes: ["h"],
        channel: "email",
        remindAfterDays: null,
        maxReminders: null,
        reminderSubject: null,
        reminderMessage: null,
        sentAt: at,
        remindedAt: null,
        reminders: 0,
        startedAt: null,
        completedAt: null,
        responseId: null,
      });
    }
    await repo.deleteSurvey("s");
    expect(await repo.listLists("s")).toEqual([]);
    expect(await repo.getList("s", "list-s")).toBeNull();
    expect(await repo.findInvite("s", "invite-s")).toBeNull();
    expect(await repo.unsubscribe("s", "invite-s", at)).toBe(false);
    expect(await repo.listLists("other")).toHaveLength(1);
    expect(await repo.findInvite("other", "invite-other")).not.toBeNull();
  });

  it("keeps users, workspaces, members, shares and invitations", async () => {
    const repo = await make();
    const at = "2026-01-01T00:00:00.000Z";
    const ann = await repo.signIn({ subject: "s|ann", email: "ann@x.test", name: "Ann" }, at);
    expect(ann.created).toBe(true);
    expect(await repo.signIn({ subject: "s|ann", name: "Ann B" }, "2026-01-02T00:00:00.000Z")).toMatchObject({ id: ann.id, name: "Ann B", created: false });
    const bob = await repo.signIn({ subject: "s|bob", email: "bob@x.test" }, at);
    expect((await repo.listUsers()).map((u) => u.id).sort()).toEqual([ann.id, bob.id].sort());
    const ws = (await repo.createWorkspace({ name: "Team", slug: "team" }, ann.id, at))!;
    expect(await repo.createWorkspace({ name: "Again", slug: "team" }, bob.id, at)).toBeNull();
    expect(await repo.roleIn(ann.id, ws.id)).toBe("owner");
    // The last owner can't leave or be demoted.
    expect(await repo.setMember(ws.id, ann.id, "editor", at)).toBe(false);
    expect(await repo.removeMember(ws.id, ann.id, at)).toBe(false);
    expect(await repo.setMember(ws.id, bob.id, "viewer", at)).toBe(true);
    expect((await repo.listMembers(ws.id)).map((m) => m.role).sort()).toEqual(["owner", "viewer"]);
    expect(await repo.setMember(ws.id, bob.id, "owner", at)).toBe(true);
    expect(await repo.setMember(ws.id, ann.id, "editor", at)).toBe(true);
    expect((await repo.listWorkspaces(bob.id)).map((w) => w.workspace.slug)).toEqual(["team"]);
    expect(await repo.removeMember(ws.id, "nobody", at)).toBe(false);
    expect(await repo.removeMember(ws.id, ann.id, at)).toBe(true);
    // Disabling a user.
    expect(await repo.setDisabled(bob.id, true, at)).toBe(true);
    expect((await repo.getUser(bob.id))!.disabled).toBe(true);
    expect(await repo.setDisabled("nobody", true, at)).toBe(false);

    await repo.createSurvey(survey("s"));
    await repo.assignSurvey("s", ws.id, ann.id);
    expect(await repo.surveyOwner("s")).toEqual({ workspaceId: ws.id, createdBy: ann.id });
    await repo.shareSurvey("s", bob.id, "viewer");
    expect(await repo.shareRole("s", bob.id)).toBe("viewer");
    // Removing a member takes their shares of that workspace's surveys, and only those.
    await repo.createSurvey(survey("apart"));
    await repo.setMember(ws.id, ann.id, "viewer", at);
    await repo.shareSurvey("s", ann.id, "viewer");
    await repo.shareSurvey("apart", ann.id, "viewer");
    expect(await repo.removeMember(ws.id, ann.id, at)).toBe(true);
    expect(await repo.shareRole("s", ann.id)).toBeNull();
    expect(await repo.shareRole("apart", ann.id)).toBe("viewer");
    expect(await repo.shareRole("s", bob.id)).toBe("viewer");
    await repo.shareSurvey("apart", ann.id, null);
    await repo.shareSurvey("s", bob.id, null);
    expect(await repo.shareRole("s", bob.id)).toBeNull();
    // Deleting a survey drops its shares: one created later under the same id starts without them.
    await repo.shareSurvey("s", bob.id, "owner");
    await repo.deleteSurvey("s");
    await repo.createSurvey(survey("s"));
    expect(await repo.shareRole("s", bob.id)).toBeNull();
    await repo.assignSurvey("s", ws.id, ann.id);
    expect((await repo.listSurveysScoped({ workspaceIds: [ws.id], includeUnassigned: false })).map((s) => s.id)).toEqual(["s"]);
    expect(await repo.listSurveysScoped({ workspaceIds: [], includeUnassigned: false })).toEqual([]);

    const { invitation, token } = await repo.createInvitation({ workspaceId: ws.id, email: "cy@x.test", role: "editor", createdBy: bob.id }, at);
    expect((await repo.listInvitations(ws.id)).map((i) => i.id)).toEqual([invitation.id]);
    const cy = await repo.signIn({ subject: "s|cy", email: "cy@x.test" }, at);
    expect(await repo.acceptInvitation(token, { ...cy, email: "other@x.test" }, at)).toEqual({ ok: false, reason: "email" });
    expect(await repo.acceptInvitation(token, cy, at)).toMatchObject({ ok: true, role: "editor" });
    expect(await repo.acceptInvitation(token, cy, at)).toEqual({ ok: false, reason: "used" });
    const second = await repo.createInvitation({ workspaceId: ws.id, email: "di@x.test", role: "viewer", createdBy: null }, at);
    expect(await repo.revokeInvitation(ws.id, second.invitation.id, at)).toBe(true);
    expect(await repo.revokeInvitation(ws.id, second.invitation.id, at)).toBe(false);
    expect(await repo.acceptInvitation(second.token, cy, at)).toEqual({ ok: false, reason: "revoked" });
  });

  it("keeps local accounts: a first owner once, invitations and password resets", async () => {
    const repo = await make();
    const at = "2026-01-01T00:00:00.000Z";
    expect(await repo.countUsers()).toBe(0);
    const owner = (await repo.createFirstOwner({ email: " Boss@X.test ", name: "Boss", passwordHash: "h1" }, at))!;
    expect(owner).toMatchObject({ email: "boss@x.test", local: true, siteRole: "owner" });
    expect(await repo.createFirstOwner({ email: "two@x.test", name: null, passwordHash: "h" }, at)).toBeNull();
    expect((await repo.localCredentials("boss@x.test"))!.passwordHash).toBe("h1");
    expect(await repo.localCredentials("nobody@x.test")).toBeNull();
    await repo.setPassword(owner.id, "h2", null);
    expect((await repo.localCredentials("boss@x.test"))!.passwordHash).toBe("h2");

    const ws = (await repo.createWorkspace({ name: "Team", slug: "team" }, owner.id, at))!;
    const { token } = await repo.createInvitation({ workspaceId: ws.id, email: "new@x.test", role: "editor", createdBy: owner.id }, at);
    expect(await repo.registerFromInvitation(token, { name: "New", passwordHash: "p", refusedEmail: "new@x.test" }, at)).toEqual({ ok: false, reason: "weak" });
    const made = await repo.registerFromInvitation(token, { name: "New", passwordHash: "p" }, at);
    expect(made).toMatchObject({ ok: true, role: "editor", user: { email: "new@x.test", local: true } });
    expect(await repo.registerFromInvitation(token, { name: "New", passwordHash: "p" }, at)).toEqual({ ok: false, reason: "used" });
    expect(await repo.roleIn((made as { user: { id: string } }).user.id, ws.id)).toBe("editor");

    expect(await repo.createPasswordReset("nobody", at)).toBeNull();
    const reset = (await repo.createPasswordReset(owner.id, at))!;
    expect(await repo.usePasswordReset(`${owner.id}.wrong`, "h3", at)).toEqual({ ok: false, reason: "invalid" });
    expect(await repo.usePasswordReset(reset.token, "h3", "2026-01-05T00:00:00.000Z")).toEqual({ ok: false, reason: "gone" });
    const used = await repo.usePasswordReset(reset.token, "h3", at);
    expect(used).toMatchObject({ ok: true, user: { sessionsValidAfter: Date.parse(at) } });
    expect(await repo.usePasswordReset(reset.token, "h4", at)).toEqual({ ok: false, reason: "gone" }); // single use
    expect((await repo.localCredentials("boss@x.test"))!.passwordHash).toBe("h3");
  });

  it("ends the API tokens of a person when their password changes or is reset, and their other sessions when the second step turns on", async () => {
    const repo = await make();
    const at = "2026-01-01T00:00:00.000Z";
    const owner = (await repo.createFirstOwner({ email: "boss@x.test", name: "Boss", passwordHash: "h1" }, at))!;
    const other = (await repo.createFirstOwner({ email: "x@x.test", name: null, passwordHash: "h" }, at)) ?? (await repo.signIn({ subject: "idp|2", email: "o@x.test" }, at));
    const token = (id: string, userId: string | null) => repo.createToken({ id, name: id, hash: id, actions: ["survey:read"], surveyIds: [], expiresAt: null, createdAt: at, lastUsedAt: null, revokedAt: null, userId } as never);
    const revoked = async (id: string) => (await repo.findToken(id))!.revokedAt;
    await token("mine1", owner.id);
    await token("mine2", owner.id);
    await token("theirs", other.id);
    await token("site", null);
    // A password set without ending sessions (a re-hash) touches no token.
    await repo.setPassword(owner.id, "h2", null);
    expect(await revoked("mine1")).toBeNull();
    await repo.setPassword(owner.id, "h3", "2026-02-01T00:00:00.000Z");
    expect(await revoked("mine1")).toBe("2026-02-01T00:00:00.000Z");
    expect(await revoked("mine2")).toBe("2026-02-01T00:00:00.000Z");
    expect(await revoked("theirs")).toBeNull();
    expect(await revoked("site")).toBeNull();
    // A reset does the same.
    await token("mine3", owner.id);
    const reset = (await repo.createPasswordReset(owner.id, at))!;
    expect(await repo.usePasswordReset(reset.token, "h4", at)).toMatchObject({ ok: true });
    expect(await revoked("mine3")).toBe(at);
    expect(await revoked("theirs")).toBeNull();
    // A refused reset ends nothing.
    await token("mine4", owner.id);
    const again = (await repo.createPasswordReset(owner.id, at))!;
    expect(await repo.usePasswordReset(again.token, "h5", at, () => ({ error: "weak" }))).toMatchObject({ ok: false, reason: "refused" });
    expect(await revoked("mine4")).toBeNull();
    // Turning the second step on ends earlier sessions, not tokens.
    const factor = { secret: "ABCDEFGHIJKLMNOP", step: 5, recovery: [] };
    await repo.setTwoFactor(owner.id, factor, "2026-03-01T00:00:00.000Z");
    expect((await repo.getUser(owner.id))!.sessionsValidAfter).toBe(Date.parse("2026-03-01T00:00:00.000Z"));
    expect(await revoked("mine4")).toBeNull();
  });

  it("keeps a second factor, and lets a code or recovery code be used once", async () => {
    const repo = await make();
    const at = "2026-01-01T00:00:00.000Z";
    const owner = (await repo.createFirstOwner({ email: "boss@x.test", name: "Boss", passwordHash: "h1" }, at))!;
    expect(owner.twoFactor).toBe(false);
    expect((await repo.localCredentials("boss@x.test"))!.twoFactor).toBeNull();
    const factor = { secret: "ABCDEFGHIJKLMNOP", step: 5, recovery: ["h-a", "h-b"] };
    await repo.setTwoFactor(owner.id, factor);
    expect((await repo.localCredentials("boss@x.test"))!).toMatchObject({ twoFactor: factor, user: { twoFactor: true } });
    expect((await repo.getUser(owner.id))!.twoFactor).toBe(true);
    expect(JSON.stringify(await repo.listUsers())).not.toContain("ABCDEFGHIJKLMNOP");
    // Swapping works from what is stored, once: the second of two requests with the same code loses.
    const [first, second] = await Promise.all([repo.swapTwoFactor(owner.id, factor, { ...factor, step: 6 }), repo.swapTwoFactor(owner.id, factor, { ...factor, step: 6 })]);
    expect([first, second].sort()).toEqual([false, true]);
    expect((await repo.localCredentials("boss@x.test"))!.twoFactor).toEqual({ ...factor, step: 6 });
    expect(await repo.swapTwoFactor(owner.id, factor, { ...factor, recovery: [] })).toBe(false);
    await repo.setTwoFactor(owner.id, null);
    expect((await repo.localCredentials("boss@x.test"))!.twoFactor).toBeNull();
    expect((await repo.getUser(owner.id))!.twoFactor).toBe(false);
  });

  it("keeps contact lists, invitations to take a survey and reminders", async () => {
    const repo = await make();
    await repo.createSurvey(survey("s"));
    const at = "2026-01-01T00:00:00.000Z";
    await repo.createList("s", { id: "l1", name: "Customers", createdAt: at }, [{ email: "A@x.test", name: "A" }, { phone: "+359 88 123 4567" }, { email: "b@x.test" }]);
    expect((await repo.listLists("s"))[0]).toMatchObject({ id: "l1", contacts: 3, invited: 0, rate: null });
    expect(await repo.getList("s", "l1")).toEqual({ id: "l1", name: "Customers" });
    const people = await repo.invitable("s", "l1", "email");
    expect(people.map((p) => p.email).sort()).toEqual(["a@x.test", "b@x.test"]);
    const invite = (contactId: string, id: string) => ({ id, surveyId: "s", listId: "l1", contactId, tokenHashes: ["h"], channel: "email" as const, remindAfterDays: 1, maxReminders: 2, reminderSubject: null, reminderMessage: null, sentAt: at, remindedAt: null, reminders: 0, startedAt: null, completedAt: null, responseId: null });
    expect(await repo.addInvite(invite(people[0]!.id, "i1"))).toBe(true);
    await repo.addInvite(invite(people[1]!.id, "i2"));
    // An invitation taken back leaves the person to be invited.
    await repo.removeInvite("i2");
    expect((await repo.invitable("s", "l1", "email")).length).toBe(1);
    await repo.addInvite(invite(people[1]!.id, "i2"));
    expect((await repo.invitable("s", "l1", "email")).length).toBe(0);
    await repo.markStarted("i1", at);
    await repo.markCompleted("i1", "resp", "2026-01-01T01:00:00.000Z");
    expect((await repo.listLists("s"))[0]).toMatchObject({ invited: 2, started: 1, completed: 1, rate: 0.5 });
    expect((await repo.findInvite("s", "i1"))!.invite).toMatchObject({ completedAt: "2026-01-01T01:00:00.000Z", responseId: "resp" });
    const due = await repo.dueReminders("2026-01-03T00:00:00.000Z");
    expect(due.map((d) => d.invite.id)).toEqual(["i2"]); // i1 finished
    // A second invitation for the same person is not stored.
    expect(await repo.addInvite(invite(people[1]!.id, "i3"))).toBe(false);
    expect(await repo.findInvite("s", "i3")).toBeNull();
    // A reminder is claimed once from what was read, and can be taken back when it is not sent.
    const read = due[0]!.invite;
    expect(await repo.claimReminder(read, "h2", "2026-01-03T00:00:00.000Z")).toBe(true);
    expect(await repo.claimReminder(read, "h3", "2026-01-03T00:00:00.000Z")).toBe(false);
    await repo.releaseReminder(read, "2026-01-03T00:00:00.000Z");
    expect((await repo.findInvite("s", "i2"))!.invite).toMatchObject({ reminders: 0, remindedAt: null, tokenHashes: ["h"] });
    expect(await repo.claimReminder(read, "h2", "2026-01-03T00:00:00.000Z")).toBe(true);
    expect((await repo.findInvite("s", "i2"))!.invite).toMatchObject({ reminders: 1, tokenHashes: ["h", "h2"] });
    expect(await repo.unsubscribe("s", "i2", at)).toBe(true);
    expect(await repo.dueReminders("2026-02-01T00:00:00.000Z")).toEqual([]);
    expect(await repo.unsubscribe("s", "nope", at)).toBe(false);
    // Someone who unsubscribed stays unsubscribed on a new list.
    await repo.createList("s", { id: "l2", name: "Again", createdAt: at }, [{ email: people[1]!.email }]);
    expect(await repo.invitable("s", "l2", "email")).toEqual([]);
    expect(await repo.deleteList("s", "l1")).toBe(true);
    expect(await repo.deleteList("s", "l1")).toBe(false);
  });

  it("finds the unfinished invitation a draft was started with", async () => {
    const repo = await make();
    await repo.createSurvey(survey("s"));
    const at = "2026-01-01T00:00:00.000Z";
    await repo.createList("s", { id: "l1", name: "Customers", createdAt: at }, [{ email: "a@x.test" }, { email: "b@x.test" }]);
    const people = await repo.invitable("s", "l1", "email");
    const invite = (contactId: string, id: string) => ({ id, surveyId: "s", listId: "l1", contactId, tokenHashes: ["h"], channel: "email" as const, remindAfterDays: null, maxReminders: null, reminderSubject: null, reminderMessage: null, sentAt: at, remindedAt: null, reminders: 0, startedAt: null, completedAt: null, responseId: null });
    await repo.addInvite(invite(people[0]!.id, "i1"));
    await repo.addInvite(invite(people[1]!.id, "i2"));
    await repo.markStarted("i1", at, "draft-1");
    await repo.markStarted("i2", at);
    expect((await repo.findInviteByResponse!("s", "draft-1"))?.id).toBe("i1");
    expect(await repo.findInviteByResponse!("other", "draft-1")).toBeNull();
    expect(await repo.findInviteByResponse!("s", "draft-2")).toBeNull();
    // Started again (say after the draft was deleted): the new draft is the one that counts.
    await repo.markStarted("i1", "2026-01-02T00:00:00.000Z", "draft-2");
    expect((await repo.findInvite("s", "i1"))!.invite).toMatchObject({ startedAt: at, responseId: "draft-2" });
    // A finished invitation is no longer found, and an anonymous survey's keeps no response id.
    await repo.markCompleted("i1", null, "2026-01-03T00:00:00.000Z");
    expect(await repo.findInviteByResponse!("s", "draft-2")).toBeNull();
    expect((await repo.findInvite("s", "i1"))!.invite.responseId).toBeNull();
  });

  it("encrypts personal answers at rest, and reads them back", async () => {
    const key = Buffer.alloc(32, 7).toString("base64");
    const repo = await make({ encryption: { keys: { k1: key }, current: "k1" } });
    await repo.createSurvey({ schemaVersion: 1, id: "s", title: "S", pages: [{ id: "p", elements: [{ id: "name", type: "text", title: "Name", pii: true }, { id: "city", type: "text", title: "City" }] }] } as unknown as Survey);
    const saved = await repo.saveResponse("s", { answers: { name: "Ann", city: "Sofia" } });
    const [read] = await repo.listResponses("s");
    expect(read).toMatchObject({ id: saved.id, answers: { name: "Ann", city: "Sofia" } });
    expect(await repo.reencrypt()).toEqual({ responses: 0, files: 0, webhooks: 0, contacts: 0, users: 0 });
  });

  it("encrypts webhook secrets and contacts at rest, and reads them back", async () => {
    const key = Buffer.alloc(32, 7).toString("base64");
    // The second repository has no key: it sees what the database holds.
    const [repo, raw] = (await share([{ encryption: { keys: { k1: key }, current: "k1" } }, {}])) as [DrizzleRepository, DrizzleRepository];
    await repo.createSurvey(survey("s"));
    const hook = await repo.createWebhook({ surveyId: "s", url: "https://x.test/h", events: ["response.completed"], secret: "sec" });
    expect(hook.secret).toBe("sec");
    expect((await repo.listWebhooks("s"))[0]!.secret).toBe("sec");
    expect((await raw.listWebhooks("s"))[0]!.secret).toMatch(/^kv:enc:2:k1:/);
    await repo.createDelivery({ webhookId: hook.id, event: "response.completed", payload: "{}" });
    expect((await repo.dueDeliveries("2999-01-01T00:00:00.000Z", 10))[0]!.secret).toBe("sec");
    expect((await raw.dueDeliveries("2999-01-01T00:00:00.000Z", 10))[0]!.secret).toMatch(/^kv:enc:2:k1:/);
    expect((await repo.dueDeliveries("2999-01-01T00:00:00.000Z", 10, "2999-01-02T00:00:00.000Z"))[0]!.secret).toBe("sec");

    const at = "2026-01-01T00:00:00.000Z";
    await repo.createList("s", { id: "l1", name: "Customers", createdAt: at }, [{ email: "A@x.test", name: "Ann", phone: "+359 88 123 4567" }, { email: "b@x.test" }]);
    // The same person on a second list, before unsubscribing.
    await repo.createList("s", { id: "l2", name: "Again", createdAt: at }, [{ email: "b@x.test" }, { email: "c@x.test" }]);
    const people = await repo.invitable("s", "l1", "email");
    expect(people.map((p) => [p.email, p.phone, p.name]).sort()).toEqual([["a@x.test", "+359881234567", "Ann"], ["b@x.test", null, null]]);
    const stored = await raw.invitable("s", "l1", "email");
    for (const p of stored) expect(p.email).toMatch(/^kv:enc:2:k1:/);
    expect(stored.find((p) => p.phone)!.phone).toMatch(/^kv:enc:2:k1:/);
    expect(stored.find((p) => p.name)!.name).toMatch(/^kv:enc:2:k1:/);
    expect(await repo.invitable("s", "l1", "sms")).toEqual([expect.objectContaining({ phone: "+359881234567" })]);

    const b = people.find((p) => p.email === "b@x.test")!;
    await repo.addInvite({ id: "i1", surveyId: "s", listId: "l1", contactId: b.id, tokenHashes: ["h"], channel: "email", remindAfterDays: 1, maxReminders: 1, reminderSubject: null, reminderMessage: null, sentAt: at, remindedAt: null, reminders: 0, startedAt: null, completedAt: null, responseId: null });
    expect((await repo.findInvite("s", "i1"))!.contact).toMatchObject({ email: "b@x.test" });
    expect((await repo.dueReminders("2026-01-03T00:00:00.000Z")).map((d) => d.contact.email)).toEqual(["b@x.test"]);
    // Unsubscribing finds the person on every list by their address, sealed as it is.
    expect(await repo.unsubscribe("s", "i1", at)).toBe(true);
    expect((await repo.invitable("s", "l2", "email")).map((p) => p.email)).toEqual(["c@x.test"]);
    await repo.createList("s", { id: "l3", name: "Later", createdAt: at }, [{ email: "B@x.test" }]);
    expect(await repo.invitable("s", "l3", "email")).toEqual([]);
    expect(await repo.reencrypt()).toEqual({ responses: 0, files: 0, webhooks: 0, contacts: 0, users: 0 });
  });

  it("keeps a setting: the first value given stays", async () => {
    const repo = await make();
    expect(await repo.setting("secret", "first")).toBe("first");
    expect(await repo.setting("secret", "second")).toBe("first");
    expect(await repo.setting("other", "x")).toBe("x");
    expect(new Set(await Promise.all([1, 2, 3, 4].map((n) => repo.setting("raced", `v${n}`)))).size).toBe(1);
  });

  it("keeps payments: one response can claim one that is paid, once", async () => {
    const repo = await make();
    const payment = { id: "cs_1", surveyId: "s", questionId: "pay", amount: 1500, currency: "eur", status: "pending" as const, claimed: false, createdAt: "2026-12-18T10:00:00.000Z" };
    await repo.payments.create(payment);
    expect(await repo.payments.get("cs_1")).toEqual(payment);
    expect(await repo.payments.get("nope")).toBeUndefined();
    expect(await repo.payments.claim("cs_1")).toBe(false); // not paid yet
    await repo.payments.setStatus("cs_1", "paid");
    expect((await Promise.all([1, 2, 3, 4].map(() => repo.payments.claim("cs_1")))).filter(Boolean)).toHaveLength(1);
    expect(await repo.payments.get("cs_1")).toMatchObject({ status: "paid", claimed: true });
    await repo.payments.release("cs_1");
    await repo.payments.setStatus("cs_1", "refunded");
    expect(await repo.payments.claim("cs_1")).toBe(false);
    expect(await repo.payments.claim("nope")).toBe(false);
  });

  it("keeps a payment's payment intent, and finds the payment by it (M93)", async () => {
    const repo = await make();
    const payment = { id: "cs_2", surveyId: "s", questionId: "pay", amount: 1500, currency: "eur", status: "pending" as const, claimed: false, createdAt: "2026-12-18T10:00:00.000Z" };
    await repo.payments.create(payment);
    expect(await repo.payments.getByPaymentIntent("pi_2")).toBeUndefined();
    await repo.payments.setStatus("cs_2", "paid", "pi_2");
    expect(await repo.payments.get("cs_2")).toEqual({ ...payment, status: "paid", paymentIntent: "pi_2" });
    expect(await repo.payments.getByPaymentIntent("pi_2")).toEqual({ ...payment, status: "paid", paymentIntent: "pi_2" });
    // A later status without one keeps it, so a refund can still be traced.
    await repo.payments.setStatus("cs_2", "refunded");
    expect(await repo.payments.getByPaymentIntent("pi_2")).toMatchObject({ id: "cs_2", status: "refunded", paymentIntent: "pi_2" });
    expect(await repo.payments.getByPaymentIntent("pi_none")).toBeUndefined();
  });

  it("keeps bookings: each belongs to the first response that claims it, in any survey (M93)", async () => {
    const repo = await make();
    expect((await Promise.all([1, 2, 3, 4].map(() => repo.bookings.claim("s", "b1")))).filter(Boolean)).toHaveLength(1);
    expect(await repo.bookings.claim("s", "b2")).toBe(true);
    // Used in one survey, a booking is used for every other one too.
    expect(await repo.bookings.claim("other", "b1")).toBe(false);
    expect((await Promise.all(["x", "y", "z"].map((s) => repo.bookings.claim(s, "b3")))).filter(Boolean)).toHaveLength(1);
    // Only the survey that took it gives it back.
    await repo.bookings.release("other", "b1");
    expect(await repo.bookings.claim("other", "b1")).toBe(false);
    await repo.bookings.release("s", "b1");
    expect(await repo.bookings.claim("other", "b1")).toBe(true);
    expect(await repo.bookings.claim("s", "b1")).toBe(false);
  });

  describe("key rotation", () => {
    const k1 = Buffer.alloc(32, 1).toString("base64");
    const k2 = Buffer.alloc(32, 2).toString("base64");
    const piiSurvey = { schemaVersion: 1, id: "s", title: "S", pages: [{ id: "p", elements: [{ id: "name", type: "text", title: "Name", pii: true }] }] } as unknown as Survey;
    /** A server with the old key, one that has both, and one that has only the new key, on one database. */
    const servers = () => share([{ encryption: { keys: { k1 }, current: "k1" } }, { encryption: { keys: { k1, k2 }, current: "k2" } }, { encryption: { keys: { k2 }, current: "k2" } }]);

    it("re-keys the revisions of edited answers with the responses, so the old key can go", async () => {
      const [old, both, onlyNew] = (await servers()) as [DrizzleRepository, DrizzleRepository, DrizzleRepository];
      await old.createSurvey(piiSurvey);
      const r = await old.saveResponse("s", { answers: { name: "Ann" } });
      await old.editAnswers("s", r.id, { name: "Anna" }, "u", "typo");
      // Before the move the new-key-only server can read neither the response nor its revision.
      await expect(onlyNew.listRevisions("s", r.id)).rejects.toThrow('No encryption key "k1"');
      expect((await both.reencrypt()).responses).toBe(1);
      const [revision] = await onlyNew.listRevisions("s", r.id);
      expect(revision).toMatchObject({ before: { name: "Ann" }, after: { name: "Anna" }, reason: "typo" });
      expect((await onlyNew.originalAnswers("s")).get(r.id)).toEqual({ name: "Ann" });
      expect((await onlyNew.loadResponse("s", r.id))!.response.answers).toEqual({ name: "Anna" });
      expect(await both.reencrypt()).toEqual({ responses: 0, files: 0, webhooks: 0, contacts: 0, users: 0 });
    });

    it("seals webhook secrets and contacts stored before encryption, and re-keys them", async () => {
      // Without a key (as before encryption was on, and to see what the database holds), the old key, both, the new one.
      const [plain, old, both, onlyNew] = (await share([{}, { encryption: { keys: { k1 }, current: "k1" } }, { encryption: { keys: { k1, k2 }, current: "k2" } }, { encryption: { keys: { k2 }, current: "k2" } }])) as [DrizzleRepository, DrizzleRepository, DrizzleRepository, DrizzleRepository];
      const at = "2026-01-01T00:00:00.000Z";
      await plain.createSurvey(survey("s"));
      await plain.createWebhook({ surveyId: "s", url: "https://x.test/1", events: ["response.completed"], secret: "sec1" });
      await plain.createList("s", { id: "l1", name: "Before", createdAt: at }, [{ email: "a@x.test", name: "Ann" }]);
      // Values stored before encryption was on are read as they are.
      expect((await old.listWebhooks("s"))[0]!.secret).toBe("sec1");
      expect((await old.invitable("s", "l1", "email"))[0]).toMatchObject({ email: "a@x.test", name: "Ann" });
      await old.createWebhook({ surveyId: "s", url: "https://x.test/2", events: ["response.completed"], secret: "sec2" });
      await old.createList("s", { id: "l2", name: "Old key", createdAt: at }, [{ phone: "+359881234567" }]);
      await expect(onlyNew.listWebhooks("s")).rejects.toThrow('No encryption key "k1"');
      await expect(onlyNew.invitable("s", "l2", "sms")).rejects.toThrow('No encryption key "k1"');

      expect(await both.reencrypt()).toEqual({ responses: 0, files: 0, webhooks: 2, contacts: 2, users: 0 });
      expect((await onlyNew.listWebhooks("s")).map((w) => w.secret).sort()).toEqual(["sec1", "sec2"]);
      expect((await onlyNew.invitable("s", "l1", "email"))[0]).toMatchObject({ email: "a@x.test", name: "Ann" });
      expect((await onlyNew.invitable("s", "l2", "sms"))[0]).toMatchObject({ phone: "+359881234567" });
      for (const w of await plain.listWebhooks("s")) expect(w.secret).toMatch(/^kv:enc:2:k2:/);
      expect((await plain.invitable("s", "l1", "email"))[0]!.email).toMatch(/^kv:enc:2:k2:/);
      expect(await both.reencrypt()).toEqual({ responses: 0, files: 0, webhooks: 0, contacts: 0, users: 0 });
    });

    it("seals a second factor stored before encryption, re-keys it, and swaps a sealed one once (M93)", async () => {
      // Without a key (as before encryption was on), the old key, both, the new one.
      const [plain, old, both, onlyNew] = (await share([{}, { encryption: { keys: { k1 }, current: "k1" } }, { encryption: { keys: { k1, k2 }, current: "k2" } }, { encryption: { keys: { k2 }, current: "k2" } }])) as [DrizzleRepository, DrizzleRepository, DrizzleRepository, DrizzleRepository];
      const owner = (await plain.createFirstOwner({ email: "boss@x.test", name: "Boss", passwordHash: "h1" }, "2026-01-01T00:00:00.000Z"))!;
      const factor = { secret: "ABCDEFGHIJKLMNOP", step: 5, recovery: ["h-a"] };
      await plain.setTwoFactor(owner.id, factor);
      // A value stored before encryption was on is read and swapped as it is.
      expect((await old.localCredentials("boss@x.test"))!.twoFactor).toEqual(factor);
      expect(await both.reencrypt()).toEqual({ responses: 0, files: 0, webhooks: 0, contacts: 0, users: 1 });
      // Now sealed: a server without the key refuses to read it rather than skip the second step.
      await expect(plain.localCredentials("boss@x.test")).rejects.toThrow("encryption key");
      expect((await onlyNew.localCredentials("boss@x.test"))!.twoFactor).toEqual(factor);
      expect((await plain.getUser(owner.id))!.twoFactor).toBe(true);
      // One stored with the old key moves to the new one.
      await old.setTwoFactor(owner.id, { ...factor, step: 6 });
      await expect(onlyNew.localCredentials("boss@x.test")).rejects.toThrow('No encryption key "k1"');
      expect(await both.reencrypt()).toEqual({ responses: 0, files: 0, webhooks: 0, contacts: 0, users: 1 });
      expect(await both.reencrypt()).toEqual({ responses: 0, files: 0, webhooks: 0, contacts: 0, users: 0 });
      const stored = (await onlyNew.localCredentials("boss@x.test"))!.twoFactor!;
      expect(stored).toEqual({ ...factor, step: 6 });
      // A sealed value is swapped from what is stored, once, by two requests at once.
      const results = await Promise.all([onlyNew.swapTwoFactor(owner.id, stored, { ...stored, step: 7 }), onlyNew.swapTwoFactor(owner.id, stored, { ...stored, step: 7 })]);
      expect(results.sort()).toEqual([false, true]);
      expect(await onlyNew.swapTwoFactor(owner.id, stored, { ...stored, recovery: [] })).toBe(false);
      expect((await onlyNew.localCredentials("boss@x.test"))!.twoFactor).toEqual({ ...factor, step: 7 });
      await onlyNew.setTwoFactor(owner.id, null);
      expect((await plain.localCredentials("boss@x.test"))!.twoFactor).toBeNull();
    });

    it("re-keys every row when there are more than one page of them", async () => {
      const [old, both, onlyNew] = (await servers()) as [DrizzleRepository, DrizzleRepository, DrizzleRepository];
      await old.createSurvey(piiSurvey);
      const ids: string[] = [];
      for (let i = 0; i < 520; i++) ids.push((await old.saveResponse("s", { answers: { name: `n${i}` } })).id);
      for (const id of ids.slice(0, 3)) await old.editAnswers("s", id, { name: "edited" }, "u", null);
      expect((await both.reencrypt()).responses).toBe(520);
      expect((await onlyNew.listResponses("s")).filter((r) => /^n\d+$/.test(String(r.answers.name))).length).toBe(517);
      expect((await onlyNew.listRevisions("s", ids[2]!))).toHaveLength(1);
    }, 60_000);
  });

  describe("the second sealed format: a value opens only in its place (M93)", () => {
    const k1 = Buffer.alloc(32, 1).toString("base64");
    const keys = { keys: { k1 }, current: "k1" };
    const zeros = { responses: 0, files: 0, webhooks: 0, contacts: 0, users: 0 };
    const at = "2026-01-01T00:00:00.000Z";
    const piiSurvey = { schemaVersion: 1, id: "s", title: "S", pages: [{ id: "p", elements: [{ id: "name", type: "text", title: "Name", pii: true }] }] } as unknown as Survey;
    /** `update t set c = (the c of row `from`) where id = `to``, written so MySQL takes it too. */
    const copy = (table: string, column: string, from: string, to: string) =>
      `update ${table} set ${column} = (select ${column} from (select ${column} from ${table} where id = '${from}') x) where id = '${to}'`;

    it("does not open a sealed answer, contact or webhook secret copied to another row", async () => {
      const repo = await make({ encryption: keys });
      await repo.createSurvey(piiSurvey);
      const a = await repo.saveResponse("s", { answers: { name: "Ann" } });
      const b = await repo.saveResponse("s", { answers: { name: "Bob" } });
      const draft = await repo.savePartialResponse("s", { answers: { name: "Cy" }, status: "partial" }, "h");
      expect((await repo.loadResponse("s", draft.id))!.response.answers).toEqual({ name: "Cy" });
      expect((await repo.updateResponse("s", draft.id, { answers: { name: "Cyd" } })).answers).toEqual({ name: "Cyd" });
      await rawOf(repo).exec(copy("responses", "answers", a.id, b.id));
      expect((await repo.loadResponse("s", a.id))!.response.answers).toEqual({ name: "Ann" });
      await expect(repo.loadResponse("s", b.id)).rejects.toThrow();
      await expect(repo.listResponses("s")).rejects.toThrow();

      const one = await repo.createWebhook({ surveyId: "s", url: "https://x.test/1", events: ["response.completed"], secret: "sec1" });
      const two = await repo.createWebhook({ surveyId: "s", url: "https://x.test/2", events: ["response.completed"], secret: "sec2" });
      await repo.createDelivery({ webhookId: two.id, event: "response.completed", payload: "{}" });
      expect((await repo.dueDeliveries("2999-01-01T00:00:00.000Z", 10))[0]!.secret).toBe("sec2");
      await rawOf(repo).exec(copy("webhooks", "secret", one.id, two.id));
      await expect(repo.listWebhooks("s")).rejects.toThrow();
      await expect(repo.dueDeliveries("2999-01-01T00:00:00.000Z", 10)).rejects.toThrow();

      await repo.createList("s", { id: "l1", name: "L", createdAt: at }, [{ email: "a@x.test", name: "Ann" }, { email: "b@x.test" }]);
      const people = await repo.invitable("s", "l1", "email");
      expect(people.map((p) => p.email).sort()).toEqual(["a@x.test", "b@x.test"]);
      await rawOf(repo).exec(copy("contacts", "email", people[0]!.id, people[1]!.id));
      await expect(repo.invitable("s", "l1", "email")).rejects.toThrow();
    });

    it("moves everything from the first format to the second with `reencrypt`, and back with `format: 1`", async () => {
      // Without a key (to see what the database holds), as 0.6 wrote, and as this release writes.
      const [plain, first, second, strict] = (await share([{}, { encryption: { ...keys, format: 1 } }, { encryption: keys }, { encryption: { ...keys, readV1: false } }])) as [DrizzleRepository, DrizzleRepository, DrizzleRepository, DrizzleRepository];
      await first.createSurvey(piiSurvey);
      const r = await first.saveResponse("s", { answers: { name: "Ann" } });
      await first.editAnswers("s", r.id, { name: "Anna" }, "u", "typo");
      await first.createWebhook({ surveyId: "s", url: "https://x.test/h", events: ["response.completed"], secret: "sec" });
      await first.createList("s", { id: "l1", name: "L", createdAt: at }, [{ email: "a@x.test", name: "Ann", phone: "+359881234567" }]);
      const owner = (await first.createFirstOwner({ email: "boss@x.test", name: "Boss", passwordHash: "h1" }, at))!;
      const factor = { secret: "ABCDEFGHIJKLMNOP", step: 5, recovery: ["h-a"] };
      await first.setTwoFactor(owner.id, factor);
      const stored = async () => JSON.stringify([await plain.listResponses("s"), await plain.listRevisions("s", r.id), await plain.listWebhooks("s"), await plain.invitable("s", "l1", "email")]);
      const read = async (repo: DrizzleRepository) => ({
        answers: (await repo.loadResponse("s", r.id))!.response.answers,
        revisions: (await repo.listRevisions("s", r.id)).map((v) => [v.before, v.after]),
        original: (await repo.originalAnswers("s")).get(r.id),
        webhook: (await repo.listWebhooks("s"))[0]!.secret,
        contact: (await repo.invitable("s", "l1", "email")).map((p) => [p.email, p.phone, p.name]),
        factor: (await repo.localCredentials("boss@x.test"))!.twoFactor,
      });
      const expected = { answers: { name: "Anna" }, revisions: [[{ name: "Ann" }, { name: "Anna" }]], original: { name: "Ann" }, webhook: "sec", contact: [["a@x.test", "+359881234567", "Ann"]], factor };
      expect(await stored()).toContain("kv:enc:1:k1:");
      expect(await stored()).not.toContain("kv:enc:2:");
      // The new release reads the first format, and a server that refuses it says what to run.
      expect(await read(second)).toEqual(expected);
      await expect(strict.loadResponse("s", r.id)).rejects.toThrow("reencrypt");
      await expect(strict.listWebhooks("s")).rejects.toThrow("reencrypt");

      expect(await second.reencrypt()).toEqual({ responses: 1, files: 0, webhooks: 1, contacts: 1, users: 1 });
      expect(await stored()).toContain("kv:enc:2:k1:");
      expect(await stored()).not.toContain("kv:enc:1:");
      expect(await second.reencrypt()).toEqual(zeros);
      expect(await read(second)).toEqual(expected);
      expect(await read(strict)).toEqual(expected);

      expect(await first.reencrypt()).toEqual({ responses: 1, files: 0, webhooks: 1, contacts: 1, users: 1 });
      expect(await stored()).toContain("kv:enc:1:k1:");
      expect(await stored()).not.toContain("kv:enc:2:");
      expect(await first.reencrypt()).toEqual(zeros);
      expect(await read(first)).toEqual(expected);
    });

    it("keeps a second factor in the clear with `format: 1`, as 0.6 reads it, and seals it again after (M93)", async () => {
      const [first, second] = (await share([{ encryption: { ...keys, format: 1 } }, { encryption: keys }])) as [DrizzleRepository, DrizzleRepository];
      const owner = (await second.createFirstOwner({ email: "boss@x.test", name: "Boss", passwordHash: "h1" }, at))!;
      const factor = { secret: "ABCDEFGHIJKLMNOP", step: 5, recovery: ["h-a"] };
      const stored = async () => (await rawOf(first).cell("users", "totp", owner.id))!;
      const factorOf = async (repo: DrizzleRepository) => (await repo.localCredentials("boss@x.test"))!.twoFactor;
      await second.setTwoFactor(owner.id, factor);
      expect(await stored()).toMatch(/^kv:enc:2:/);
      expect(await factorOf(first)).toEqual(factor);
      expect(await first.reencrypt()).toEqual({ ...zeros, users: 1 });
      expect(JSON.parse(await stored())).toEqual(factor);
      expect(await first.reencrypt()).toEqual(zeros);
      // Written by a server in that mode: a new one, and one whose code was used.
      await first.setTwoFactor(owner.id, factor);
      expect(await first.swapTwoFactor(owner.id, factor, { ...factor, step: 6 })).toBe(true);
      expect(JSON.parse(await stored())).toEqual({ ...factor, step: 6 });
      expect(await factorOf(second)).toEqual({ ...factor, step: 6 });
      expect(await second.reencrypt()).toEqual({ ...zeros, users: 1 });
      expect(await stored()).toMatch(/^kv:enc:2:/);
      // A sealed one swapped by a server in that mode comes out in the clear too.
      expect(await first.swapTwoFactor(owner.id, { ...factor, step: 6 }, { ...factor, step: 7 })).toBe(true);
      expect(JSON.parse(await stored())).toEqual({ ...factor, step: 7 });
    });
    it("moves files too, in the database and in a file store", async () => {
      for (const store of [undefined, memoryFileStore()]) {
        const options = (encryption: Record<string, unknown>) => ({ encryption, ...(store ? { fileStore: store } : {}) }) as never;
        const [first, second] = (await share([options({ ...keys, format: 1 }), options(keys)])) as [DrizzleRepository, DrizzleRepository];
        await first.createSurvey(survey("s"));
        const bytes = new Uint8Array([1, 2, 3, 4, 5]);
        const old = await first.saveFile({ surveyId: "s", questionId: "q", name: "a.bin", type: "application/octet-stream", size: 5 }, bytes);
        const fresh = await second.saveFile({ surveyId: "s", questionId: "q", name: "b.bin", type: "application/octet-stream", size: 5 }, bytes);
        expect([...(await second.loadFile("s", old.id))!.data]).toEqual([...bytes]);
        expect(await second.reencrypt()).toEqual({ ...zeros, files: 1 });
        expect(await second.reencrypt()).toEqual(zeros);
        for (const f of [old, fresh]) expect([...(await second.loadFile("s", f.id))!.data]).toEqual([...bytes]);
        if (store) for (const f of [old, fresh]) expect(Buffer.from(store.objects.get(`s/${f.id}`)!.subarray(0, 4)).toString()).toBe("KVE2");
        expect(await first.reencrypt()).toEqual({ ...zeros, files: 2 });
        for (const f of [old, fresh]) expect([...(await first.loadFile("s", f.id))!.data]).toEqual([...bytes]);
        if (store) for (const f of [old, fresh]) expect(Buffer.from(store.objects.get(`s/${f.id}`)!.subarray(0, 4)).toString()).toBe("KVE1");
      }
    });

    it("leaves a response alone that was written while `reencrypt` had it read: the newer answers stay", async () => {
      const [first, second] = (await share([{ encryption: { ...keys, format: 1 } }, { encryption: keys }])) as [DrizzleRepository, DrizzleRepository];
      await first.createSurvey(piiSurvey);
      const changed = await first.saveResponse("s", { answers: { name: "Ann" } });
      const still = await first.saveResponse("s", { answers: { name: "Bob" } });
      await new Promise((done) => setTimeout(done, 5));
      // `reencrypt` loads a row's survey between reading the row and writing it back: a respondent's edit lands there.
      const loadSurvey = second.loadSurvey.bind(second);
      let raced = false;
      second.loadSurvey = async (id) => {
        if (!raced) {
          raced = true;
          await second.updateResponse("s", changed.id, { answers: { name: "Anna" } });
        }
        return loadSurvey(id);
      };
      expect(await second.reencrypt()).toEqual({ ...zeros, responses: 1, skippedResponses: 1 });
      second.loadSurvey = loadSurvey;
      expect((await second.loadResponse("s", changed.id))!.response.answers).toEqual({ name: "Anna" });
      expect((await second.loadResponse("s", still.id))!.response.answers).toEqual({ name: "Bob" });
      // The write that won was in the configured format already, so the next run finds nothing.
      expect(await second.reencrypt()).toEqual(zeros);
    });
  });
});

describe.each(backends)("the personal answers a response remembers, on $name", ({ make }) => {
  const q = (id: string, pii = false) => ({ id, type: "text", title: id, ...(pii ? { pii: true } : {}) });
  const kids = (...elements: unknown[]) => ({ id: "kids", type: "panel", repeat: {}, elements });
  const def = (id: string, ...elements: unknown[]) => ({ schemaVersion: 1, id, title: "S", pages: [{ id: "p", elements }] }) as unknown as Survey;
  const listed = async (repo: DrizzleRepository, surveyId: string, filter: Parameters<DrizzleRepository["countResponses"]>[1] = {}) =>
    (await repo.listResponsesPage(surveyId, { limit: 20, offset: 0, ...filter })).map((r) => r.id).sort();
  const sorted = (...rs: { id: string }[]) => rs.map((r) => r.id).sort();

  it("writes the record when a response is stored and reads it back, and ignores one a client sends", async () => {
    const repo = await make();
    await repo.createSurvey(def("s", q("name", true), kids(q("kidName", true), q("toy"))));
    const full = await repo.saveResponse("s", { answers: { name: "Ana", kids: [{ kidName: "Mia", toy: "car" }] }, piiKeys: ["forged"] } as never, { idempotencyKey: "k" });
    const record = ["kids/kidName", "name"];
    expect(full.piiKeys).toEqual(record);
    const partial = await repo.savePartialResponse("s", { answers: { name: "Bo" }, status: "partial" }, "hash");
    expect(partial.piiKeys).toEqual(record);
    expect((await repo.loadResponse("s", full.id))!.response.piiKeys).toEqual(record);
    expect((await repo.findResponseByKey("s", "k"))!.piiKeys).toEqual(record);
    expect((await repo.listResponsesPage("s", { limit: 10, offset: 0, status: "all" })).map((r) => r.piiKeys)).toEqual([record, record]);
    expect(await rawOf(repo).piiKeys(full.id)).toEqual(record);
    // A survey with nothing personal: an empty record is stored, and left out of the response.
    await repo.createSurvey(def("t", q("a")));
    const plain = await repo.saveResponse("t", { answers: { a: "x" } });
    expect("piiKeys" in plain).toBe(false);
    expect(await rawOf(repo).piiKeys(plain.id)).toEqual([]);
    expect("piiKeys" in (await repo.loadResponse("t", plain.id))!.response).toBe(false);
  });

  it("only grows: updateResponse and editAnswers add the live survey's paths and keep what was recorded", async () => {
    const repo = await make();
    await repo.createSurvey(def("s", q("name", true), q("email")));
    const r = await repo.saveResponse("s", { answers: { name: "Ana", email: "a@b.test" } });
    expect(r.piiKeys).toEqual(["name"]);
    await repo.saveSurvey(def("s", q("name"), q("email", true)));
    const updated = await repo.updateResponse("s", r.id, { answers: { name: "Ana B", email: "a@b.test" } });
    expect(updated.piiKeys).toEqual(["email", "name"]);
    await repo.saveSurvey(def("s", q("name"), q("email"), q("phone", true)));
    expect(await repo.editAnswers("s", r.id, { name: "C", email: "x", phone: "1" }, "u", null)).not.toBeNull();
    expect((await repo.loadResponse("s", r.id))!.response.piiKeys).toEqual(["email", "name", "phone"]);
    expect(await rawOf(repo).piiKeys(r.id)).toEqual(["email", "name", "phone"]);
    // Only the answers change the record: the meta does not.
    await repo.setResponseMeta("s", r.id, { note: "x" });
    expect(await rawOf(repo).piiKeys(r.id)).toEqual(["email", "name", "phone"]);
  });

  it("gives a row with no record the personal paths of every version of its survey, the draft until it is published", async () => {
    const repo = await make();
    await repo.createSurvey(def("s", q("name", true)));
    await repo.publishSurvey!("s");
    const r = await repo.saveResponse("s", { answers: { name: "Ana" } });
    await repo.saveSurvey(def("s", q("name"), q("email", true)));
    await repo.publishSurvey!("s");
    await rawOf(repo).exec("update responses set pii_keys = null");
    expect(await rawOf(repo).piiKeys(r.id)).toBeNull();
    expect((await repo.loadResponse("s", r.id))!.response.piiKeys).toEqual(["email", "name"]);
    expect((await repo.listResponsesPage("s", { limit: 10, offset: 0 }))[0]!.piiKeys).toEqual(["email", "name"]);
    expect(await rawOf(repo).piiKeys(r.id)).toBeNull(); // reading writes nothing
    // A later publish is seen at once (the union is kept per survey, by the published version).
    await repo.saveSurvey(def("s", q("name"), q("email"), q("phone", true)));
    await repo.publishSurvey!("s");
    expect((await repo.loadResponse("s", r.id))!.response.piiKeys).toEqual(["email", "name", "phone"]);
    // The next write turns it into a record that keeps all of that.
    const updated = await repo.updateResponse("s", r.id, { answers: { name: "Ana" } });
    expect(updated.piiKeys).toEqual(["email", "name", "phone"]);
    expect(await rawOf(repo).piiKeys(r.id)).toEqual(["email", "name", "phone"]);
    // Before the first publish the draft is all there is.
    await repo.createSurvey(def("d", q("a", true)));
    const d = await repo.saveResponse("d", { answers: { a: "1" } });
    await rawOf(repo).exec(`update responses set pii_keys = null where id = '${d.id}'`);
    expect((await repo.loadResponse("d", d.id))!.response.piiKeys).toEqual(["a"]);
  });

  it("stamps the rows with no record when a never-published survey drops a mark, and only then", async () => {
    const repo = await make();
    await repo.createSurvey(def("s", q("name", true)));
    const a = await repo.saveResponse("s", { answers: { name: "Ana" } });
    const b = await repo.saveResponse("s", { answers: { name: "Bo" } });
    await rawOf(repo).exec("update responses set pii_keys = null");
    await rawOf(repo).exec(`update responses set pii_keys = '[]' where id = '${b.id}'`);
    await repo.saveSurvey({ ...def("s", q("name", true)), title: "Renamed" } as Survey);
    await repo.saveSurvey(def("s", q("name", true), q("email", true)));
    expect(await rawOf(repo).piiKeys(a.id)).toBeNull(); // a save that drops nothing stamps nothing
    await repo.saveSurvey(def("s", q("name"), q("email", true)));
    expect(await rawOf(repo).piiKeys(a.id)).toEqual(["email", "name"]);
    expect(await rawOf(repo).piiKeys(b.id)).toEqual([]); // it had a record already
    expect((await repo.loadResponse("s", a.id))!.response.piiKeys).toEqual(["email", "name"]);
    // A published survey keeps its history in the versions: nothing is stamped.
    await repo.createSurvey(def("p", q("name")));
    await repo.publishSurvey!("p");
    const c = await repo.saveResponse("p", { answers: { name: "C" } });
    await rawOf(repo).exec(`update responses set pii_keys = null where id = '${c.id}'`);
    await repo.saveSurvey(def("p", q("name", true)));
    await repo.saveSurvey(def("p", q("name")));
    expect(await rawOf(repo).piiKeys(c.id)).toBeNull();
    expect((await repo.loadResponse("p", c.id))!.response.piiKeys).toBeUndefined();
  });

  it("piiHidden: an answer filter never matches a response in which that answer was personal", async () => {
    const repo = await make();
    await repo.createSurvey(def("s", q("name", true), q("city")));
    await repo.publishSurvey!("s");
    const old = await repo.saveResponse("s", { answers: { name: "Ana", city: "Sofia" } });
    const none = await repo.saveResponse("s", { answers: { name: "Ana", city: "Sofia" } });
    await rawOf(repo).exec(`update responses set pii_keys = null where id = '${none.id}'`);
    await repo.saveSurvey(def("s", q("name"), q("city")));
    await repo.publishSurvey!("s");
    const fresh = await repo.saveResponse("s", { answers: { name: "Ana", city: "Sofia" } });
    const all = sorted(old, none, fresh);
    expect(await listed(repo, "s", { answers: { name: "Ana" } })).toEqual(all);
    expect(await repo.countResponses("s", { answers: { name: "Ana" } })).toBe(3);
    // The old row (its record holds `name`) and the one with no record (a version had it) are left out.
    expect(await listed(repo, "s", { answers: { name: "Ana" }, piiHidden: true })).toEqual([fresh.id]);
    expect(await repo.countResponses("s", { answers: { name: "Ana" }, piiHidden: true })).toBe(1);
    expect(await listed(repo, "s", { answers: { name: "Ana", city: "Sofia" }, piiHidden: true })).toEqual([fresh.id]);
    // Another answer, or no answer filter, is not touched.
    expect(await listed(repo, "s", { answers: { city: "Sofia" }, piiHidden: true })).toEqual(all);
    expect(await listed(repo, "s", { piiHidden: true })).toEqual(all);
    expect(await repo.countResponses("s", { piiHidden: true })).toBe(3);
    // A row with no record in a survey where the answer was never personal still matches.
    await repo.createSurvey(def("t", q("a")));
    const n = await repo.saveResponse("t", { answers: { a: "x" } });
    await rawOf(repo).exec(`update responses set pii_keys = null where id = '${n.id}'`);
    expect(await listed(repo, "t", { answers: { a: "x" }, piiHidden: true })).toEqual([n.id]);
  });
});
