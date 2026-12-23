/**
 * Every statement the MySQL repository sends, recorded without a server: a fake client answers each one with nothing
 * (`empty`) or with one row of nulls (`one`), and the statements, their parameters and the results are compared with
 * `__snapshots__/mysql-sql.txt`. There is no in-process MySQL, so this is what guards the MySQL queries locally: a
 * deliberate change of one needs `vitest -u` and a reviewed diff of the snapshot.
 */
import { readdirSync, readFileSync } from "node:fs";
import { drizzle } from "drizzle-orm/mysql2";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Survey } from "@kvesto/schema";
import { answersPlace, createEncryption, mysqlRepository, placeAt, type DrizzleRepository } from "../src/index.js";
import * as mysqlTables from "../src/mysql/schema.js";

// Ids and ciphertexts come out the same on every run.
const ids = vi.hoisted(() => ({ n: 0 }));
vi.mock("node:crypto", async (orig) => ({
  ...(await orig<typeof import("node:crypto")>()),
  randomUUID: () => `uuid-${++ids.n}`,
  randomBytes: (size: number) => Buffer.alloc(size, 7),
}));

const survey = { schemaVersion: 1, id: "s1", title: "Survey", pages: [{ id: "p", elements: [{ id: "q", type: "text", title: "Q" }] }] } as unknown as Survey;
const at = "2026-01-01T00:00:00.000Z";
const never = (v: unknown) => v as never;
const answers = { q: "a", n: 5 };
const review = { responseId: "r1", status: "approved", assignee: "u1", tags: ["red"], notes: [], decisions: [], updatedAt: at };
const audit = { seq: 1, at, actor: "user:u1", action: "survey.update", method: "PUT", path: "/surveys/s1", surveyId: "s1", status: 200, ip: "1.2.3.4", requestId: "req", hash: "h" };
const token = { id: "t1", name: "CI", actions: ["surveys:read"], surveyIds: ["s1"], expiresAt: null, createdAt: at, lastUsedAt: null, revokedAt: null, userId: "u1", workspaceId: "w1", hash: "h" };
const user = { id: "u1", subject: "sub", email: "ann@example.com", name: "Ann", createdAt: at, lastSeenAt: at, disabled: false, local: false, siteRole: null, sessionsValidAfter: null };
const invite = { id: "i1", surveyId: "s1", listId: "l1", contactId: "c1", tokenHashes: ["h"], channel: "email", sentAt: at, startedAt: null, completedAt: null, responseId: null, remindAfterDays: 3, maxReminders: 2, reminders: 0, remindedAt: null };
const filter = { status: "all", hidden: { src: "mail" }, answers: { n: "5" }, test: "only", from: at, to: at, surveyVersion: 2, reviewStatus: "approved", assignee: "u1", tag: "red", flag: "speeding" } as const;

const calls: Record<string, (r: DrizzleRepository) => Promise<unknown>> = {
  listLibraryItems: async (r) => (await r.listLibraryItems("w1"), r.listLibraryItems(null)),
  addLibraryItem: (r) => r.addLibraryItem({ name: "n", element: { id: "q", type: "text" } }, "w1", "u1"),
  removeLibraryItem: async (r) => (await r.removeLibraryItem("i1", "w1"), r.removeLibraryItem("i1", null)),
  getReview: (r) => r.getReview("s1", "r1"),
  saveReview: (r) => r.saveReview("s1", review),
  listReviews: (r) => r.listReviews("s1"),
  changeReview: (r) => r.changeReview("s1", "r1", (current) => current ?? review),
  editAnswers: async (r) => (await r.editAnswers("s1", "r1", answers, "u1", "typo"), r.editAnswers("s1", "r1", (a) => ({ ...a, q: "b" }), "u1", null)),
  listRevisions: (r) => r.listRevisions("s1", "r1"),
  responseContactEmails: (r) => r.responseContactEmails!("s1", "r1"),
  originalAnswers: async (r) => (await r.originalAnswers("s1"), r.originalAnswers("s1", ["r1", "r2"])),
  createReport: (r) => r.createReport({ id: "rp1", surveyId: "s1", name: "R", config: {}, minimum: null, expiresAt: null, createdBy: "u1", createdAt: at, revokedAt: null, hash: "h" }),
  findReport: (r) => r.findReport("rp1"),
  listReports: (r) => r.listReports("s1"),
  revokeReport: (r) => r.revokeReport("s1", "rp1", at),
  listComments: (r) => r.listComments("s1"),
  getComment: (r) => r.getComment("s1", "c1"),
  addComment: (r) => r.addComment("s1", { text: "hi", elementId: "q" }, { id: "u1", name: "Ann" }),
  updateComment: (r) => r.updateComment("s1", "c1", { text: "x", resolved: true }),
  removeComment: (r) => r.removeComment("s1", "c1"),
  listSurveysScoped: async (r) => (await r.listSurveysScoped({ workspaceIds: ["w1"], includeUnassigned: true }), r.listSurveysScoped({ workspaceIds: [], includeUnassigned: false })),
  auditTail: (r) => r.auditTail(),
  appendAudit: (r) => r.appendAudit(audit),
  appendNextAudit: (r) => r.appendNextAudit!((tail) => ({ ...audit, seq: tail.seq, hash: "h2" })),
  listAudit: (r) => r.listAudit({ actor: "user:u1", action: "survey.update", surveyId: "s1", from: at, to: at, after: 3, limit: 10 }),
  createToken: (r) => r.createToken(never(token)),
  findToken: (r) => r.findToken("t1"),
  listTokens: async (r) => (await r.listTokens("w1"), r.listTokens()),
  revokeToken: async (r) => (await r.revokeToken("t1", at, "w1"), r.revokeToken("t1", at)),
  touchToken: (r) => r.touchToken("t1", at),
  reencrypt: (r) => r.reencrypt(),
  surveyExists: (r) => r.surveyExists("s1"),
  loadSurvey: (r) => r.loadSurvey("s1"),
  loadDraft: (r) => r.loadDraft!("s1"),
  publishSurvey: (r) => r.publishSurvey!("s1", "note"),
  listVersions: (r) => r.listVersions!("s1"),
  loadVersion: (r) => r.loadVersion!("s1", 1),
  createSurvey: (r) => r.createSurvey(survey),
  saveSurvey: (r) => r.saveSurvey(survey),
  deleteSurvey: (r) => r.deleteSurvey("s1"),
  listSurveys: (r) => r.listSurveys(),
  quotaCounts: (r) => r.quotaCounts("s1"),
  saveResponse: async (r) => (
    await r.saveResponse("s1", { answers }),
    await r.saveResponse("s1", { answers, meta: { test: true } }, { respondent: { id: "p1", key: "k" }, tokenHash: "h", idempotencyKey: "idem" }),
    r.saveResponse("s1", { answers }, { quotas: [{ id: "qt", limit: 2 }], maxResponses: 5 })
  ),
  findResponseByKey: (r) => r.findResponseByKey("s1", "idem"),
  savePartialResponse: (r) => r.savePartialResponse("s1", { answers, status: "partial" }, "h", { id: "p1", key: "k" }, "idem"),
  loadResponse: (r) => r.loadResponse("s1", "r1"),
  setResponseMeta: (r) => r.setResponseMeta("s1", "r1", { quality: { flags: ["speeding"] } }),
  changeResponseMeta: (r) => r.changeResponseMeta!("s1", "r1", (meta) => ({ ...meta, quality: { flags: ["speeding"] } })),
  updateResponse: async (r) => (
    await r.updateResponse("s1", "r1", { answers }),
    r.updateResponse("s1", "r1", { answers }, { quotas: [{ id: "qt", limit: 2 }], onlyIfPartial: true, maxResponses: 5 })
  ),
  deleteResponse: (r) => r.deleteResponse("s1", "r1"),
  deleteResponsesBefore: (r) => r.deleteResponsesBefore("s1", at),
  deleteTestResponses: (r) => r.deleteTestResponses("s1"),
  deleteFiles: (r) => r.deleteFiles("s1", ["f1", "f2"]),
  hasRespondent: (r) => r.hasRespondent("s1", "k"),
  countResponses: async (r) => (await r.countResponses("s1", never(filter)), await r.countResponses("s1", { unflagged: true, reviewStatus: "new", test: "include", answers: { n: "5" }, piiHidden: true }), r.countResponses("s1")),
  listResponsesPage: async (r) => (await r.listResponsesPage("s1", { limit: 5, offset: 0, ...never(filter) }), r.listResponsesPage("s1", { limit: 5, offset: 0, after: { createdAt: at, id: "r1" }, answers: { n: "5" }, piiHidden: true })),
  listResponses: (r) => r.listResponses("s1"),
  createWebhook: (r) => r.createWebhook({ surveyId: "s1", url: "https://example.com/hook", events: ["response.created"], secret: "whsec" }),
  listWebhooks: (r) => r.listWebhooks("s1"),
  deleteWebhook: (r) => r.deleteWebhook("s1", "wh1"),
  createDelivery: (r) => r.createDelivery({ webhookId: "wh1", event: "response.created", payload: "{}" }),
  updateDelivery: (r) => r.updateDelivery("d1", { status: "failed", attempts: 1 }),
  listDeliveries: (r) => r.listDeliveries("wh1", 10),
  dueDeliveries: async (r) => (await r.dueDeliveries(at, 10), r.dueDeliveries(at, 10, at)),
  saveFile: (r) => r.saveFile({ surveyId: "s1", questionId: "q", name: "a.txt", type: "text/plain", size: 3 }, new Uint8Array([1, 2, 3])),
  fileBytes: (r) => r.fileBytes("s1"),
  fileSizes: (r) => r.fileSizes("s1", ["f1"]),
  deleteOrphanFiles: (r) => r.deleteOrphanFiles(at),
  deleteUnreferencedFiles: (r) => r.deleteUnreferencedFiles("s1", ["f1"]),
  claimFiles: (r) => r.claimFiles("s1", "r1", ["f1"]),
  deleteOwnedFiles: (r) => r.deleteOwnedFiles("s1", "r1"),
  loadFile: (r) => r.loadFile("s1", "f1"),

  signIn: async (r) => (await r.signIn({ subject: "sub", email: "ann@example.com", name: "Ann" }, at), r.signIn({ subject: "sub" }, "2026-01-01T00:05:00.000Z")),
  getUser: (r) => r.getUser("u1"),
  listUsers: (r) => r.listUsers(),
  setDisabled: async (r) => (await r.setDisabled("u1", true, at), r.setDisabled("u1", false, at)),
  createWorkspace: (r) => r.createWorkspace({ name: "Team", slug: "team" }, "u1", at),
  getWorkspace: (r) => r.getWorkspace("w1"),
  listWorkspaces: (r) => r.listWorkspaces("u1"),
  roleIn: (r) => r.roleIn("u1", "w1"),
  listMembers: (r) => r.listMembers("w1"),
  setMember: (r) => r.setMember("w1", "u1", "editor", at),
  removeMember: (r) => r.removeMember("w1", "u1", at),
  shareSurvey: async (r) => (await r.shareSurvey("s1", "u1", "viewer"), r.shareSurvey("s1", "u1", null)),
  shareRole: (r) => r.shareRole("s1", "u1"),
  surveyOwner: (r) => r.surveyOwner("s1"),
  assignSurvey: (r) => r.assignSurvey("s1", "w1", "u1"),
  createInvitation: (r) => r.createInvitation({ workspaceId: "w1", email: "Bob@Example.com", role: "editor", createdBy: "u1" }, at),
  listInvitations: (r) => r.listInvitations("w1"),
  revokeInvitation: (r) => r.revokeInvitation("w1", "inv1", at),
  acceptInvitation: (r) => r.acceptInvitation("inv1.secret", never(user), at),
  countUsers: (r) => r.countUsers(),
  localCredentials: (r) => r.localCredentials(" Ann@Example.com "),
  setTwoFactor: async (r) => (await r.setTwoFactor("u1", { secret: "S", step: 1, recovery: [] }), r.setTwoFactor("u1", null)),
  swapTwoFactor: (r) => r.swapTwoFactor("u1", { secret: "S", step: 1, recovery: [] }, { secret: "S", step: 2, recovery: [] }),
  setPassword: async (r) => (await r.setPassword("u1", "hash", at), r.setPassword("u1", "hash", null)),
  createFirstOwner: (r) => r.createFirstOwner({ email: "Ann@Example.com", name: "Ann", passwordHash: "hash" }, at),
  registerFromInvitation: (r) => r.registerFromInvitation("inv1.secret", { name: "Bob", passwordHash: "hash", refusedEmail: "x" }, at),
  createPasswordReset: (r) => r.createPasswordReset("u1", at),
  usePasswordReset: (r) => r.usePasswordReset("u1.secret", "hash", at),

  createList: (r) => r.createList("s1", { id: "l1", name: "List", createdAt: at }, [{ email: "Ann@Example.com", name: "Ann" }, { phone: "+1 (555) 123-4567" }]),
  listLists: (r) => r.listLists("s1"),
  deleteList: (r) => r.deleteList("s1", "l1"),
  getList: (r) => r.getList("s1", "l1"),
  invitable: async (r) => (await r.invitable("s1", "l1", "email"), r.invitable("s1", "l1", "sms")),
  addInvite: (r) => r.addInvite(never(invite)),
  findInvite: (r) => r.findInvite("s1", "i1"),
  markStarted: (r) => r.markStarted("i1", at, "r1"),
  findInviteByResponse: (r) => r.findInviteByResponse!("s1", "r1"),
  markCompleted: (r) => r.markCompleted("i1", "r1", at),
  unsubscribe: (r) => r.unsubscribe("s1", "i1", at),
  dueReminders: async (r) => (await r.dueReminders(at, "s1"), r.dueReminders(at)),
  removeInvite: (r) => r.removeInvite("i1"),
  claimReminder: (r) => r.claimReminder(never(invite), "h2", at),
  releaseReminder: (r) => r.releaseReminder(never({ ...invite, reminders: 1, remindedAt: null }), at),

  setting: (r) => r.setting("secret", "initial"),
  "payments.create": (r) => r.payments.create({ id: "pay1", surveyId: "s1", questionId: "q", amount: 100, currency: "EUR", status: "pending", claimed: false, createdAt: at }),
  "payments.get": (r) => r.payments.get("pay1"),
  "payments.setStatus": async (r) => (await r.payments.setStatus("pay1", "paid"), r.payments.setStatus("pay1", "paid", "pi1")),
  "payments.getByPaymentIntent": (r) => r.payments.getByPaymentIntent("pi1"),
  "payments.claim": (r) => r.payments.claim("pay1"),
  "payments.release": (r) => r.payments.release("pay1"),
  "bookings.claim": (r) => r.bookings.claim("s1", "b1"),
  "bookings.release": (r) => r.bookings.release("s1", "b1"),
};

let mode: "empty" | "one" = "empty";
let budget = 0;
/** How many rows a write says it changed. */
let affectedRows = 1;
const log: string[] = [];
/** Rows for the next selects, one entry each, before `mode` answers again. */
const scripted: unknown[][][] = [];
/** A client with no `getConnection`: Drizzle treats it as a single connection, and runs transactions on it. */
const client = {
  async query(q: string | { sql: string }) {
    if (++budget > 300) throw new Error("fake client: too many statements for one call");
    const text = typeof q === "string" ? q : q.sql;
    if (!/^\s*\(?select/i.test(text)) return [{ affectedRows, insertId: 0 }, undefined];
    return [scripted.shift() ?? (mode === "one" ? [Array(40).fill(null)] : []), []];
  },
};

const flatKeys = (repo: object) =>
  Object.entries(repo)
    .flatMap(([k, v]) => (typeof v === "function" ? [k] : Object.keys(v as object).map((n) => `${k}.${n}`)))
    .sort();

describe("MySQL statements", () => {
  beforeAll(() => {
    vi.useFakeTimers({ now: new Date("2026-01-01T00:00:00Z"), toFake: ["Date"] });
  });
  afterAll(() => {
    vi.useRealTimers();
  });

  const key = Buffer.alloc(32, 1).toString("base64");
  const repo = () => {
    const db = drizzle(client as never, { schema: mysqlTables, mode: "default", logger: { logQuery: (q: string, p: unknown[]) => void log.push(`${q} -- ${JSON.stringify(p)}`) } });
    const fileStore = { put: async () => undefined, get: async () => null, delete: async () => undefined };
    return mysqlRepository(db as never, { encryption: { keys: { k1: key }, current: "k1" }, fileStore });
  };

  it("covers every method", () => {
    expect(flatKeys(repo())).toEqual(Object.keys(calls).sort());
  });

  it("keeps the shared code free of either dialect's SQL", () => {
    const dir = new URL("../src/shared/", import.meta.url);
    const own = /\.returning\(|onConflict|onDuplicateKey|\.ignore\(\)|\.execute\(|::(text|jsonb)|pg_advisory|json_extract|octet_length/;
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts") && f !== "dialect.ts")) {
      expect(readFileSync(new URL(file, dir), "utf8"), file).not.toMatch(own);
    }
  });

  it("seals answers for the row's own ids: MySQL finds `r1` for `r1 ` too (M93)", async () => {
    const pii = { ...survey, pages: [{ id: "p", elements: [{ id: "q", type: "text", title: "Q", pii: true }] }] };
    const surveyRow = ["s1", "Survey", 1, pii, at, at, null, null, null];
    const enc = createEncryption({ keys: { k1: key }, current: "k1" });
    const stored = enc.sealValue("a", placeAt(answersPlace("s1", "r1"), ["q"]));
    /** The values of the last write to a table, as objects where they are JSON. */
    const written = (table: string) => (JSON.parse(log.findLast((l) => l.startsWith(`${table}`))!.split(" -- ").at(-1)!) as unknown[]).flatMap((v) => (typeof v === "string" && v.startsWith("{") ? [JSON.parse(v) as { q: string }] : []));
    mode = "empty";
    budget = 0;
    log.length = 0;
    // The row as it was, the survey; the response is not there when it is read back, which is not what is looked at.
    scripted.push([["r1", "s1", ["q"], { q: stored }]], [surveyRow]);
    await repo().updateResponse("s1 ", "r1 ", { answers: { q: "b" } }).catch(() => undefined);
    scripted.length = 0;
    expect(enc.openValue(written("update `responses`")[0]!.q, placeAt(answersPlace("s1", "r1"), ["q"]))).toBe("b");

    // What opening needs, what sealing needs, the row's record, then the row in the transaction.
    scripted.push([surveyRow], [surveyRow], [[["q"]]], [["r1", "s1", { q: stored }, ["q"]]]);
    const revision = (await repo().editAnswers("s1 ", "r1 ", { q: "c" }, "u1", null))!;
    expect(revision.before).toEqual({ q: "a" });
    expect(enc.openValue(written("update `responses`")[0]!.q, placeAt(answersPlace("s1", "r1"), ["q"]))).toBe("c");
  });

  it("counts a second factor as re-encrypted only when it was written (M93)", async () => {
    mode = "empty";
    budget = 0;
    const factor = JSON.stringify({ secret: "S", step: 1, recovery: [] });
    // A sign-in used a code meanwhile, so the column is not what was read: no row matches.
    for (const [changed, users] of [[1, 1], [0, 0]] as const) {
      affectedRows = changed;
      scripted.push([], [], [], [], [], [["u1", factor]]);
      expect((await repo().reencrypt()).users).toBe(users);
      expect(scripted).toEqual([]);
    }
    affectedRows = 1;
  });

  it("sends the same statements as before", async () => {
    log.length = 0;
    ids.n = 0;
    const r = repo();
    for (mode of ["empty", "one"] as const) {
      for (const [name, run] of Object.entries(calls)) {
        log.push(`## ${name} (${mode})`);
        budget = 0;
        try {
          log.push(`=> ${JSON.stringify(await run(r)) ?? "undefined"}`);
        } catch (e) {
          log.push(`!! ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    }
    // `reencrypt` with something to move (neither mode above gives it a sealed answer): a response in the first sealed
    // format, then no survey for it. It is written back only if it is still as it was read (M93).
    log.push("## reencrypt (a response in the first format)");
    mode = "empty";
    budget = 0;
    const first = createEncryption({ keys: { k1: key }, current: "k1", format: 1 }).sealValue("a", placeAt(answersPlace("s1", "r1"), ["q"]));
    scripted.push([["r1", "s1", { q: first }, at]], []);
    log.push(`=> ${JSON.stringify(await r.reencrypt())}`);
    await expect(log.join("\n") + "\n").toMatchFileSnapshot("./__snapshots__/mysql-sql.txt");
  });
});
