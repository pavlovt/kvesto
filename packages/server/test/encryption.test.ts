import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, createEncryption, createSqliteDb, drizzleRepository, encryptionFromEnv, openAccess, type Authorize, type EncryptionOptions } from "../src/index.js";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new TextEncoder().encode("PASSPORT-SCAN-1234")]);
const survey = {
  schemaVersion: 1,
  id: "secret",
  title: "Secret",
  pages: [
    {
      id: "p",
      elements: [
        { id: "email", type: "text", title: "Email", pii: true },
        { id: "family", type: "panel", repeat: {}, elements: [{ id: "relative", type: "text", title: "Name", pii: true }] },
        { id: "doc", type: "file", title: "ID scan", accept: ["image/*"], pii: true },
        { id: "rating", type: "rating", title: "Rating", min: 1, max: 5 },
      ],
    },
  ],
};
const withOther = {
  ...survey,
  id: "other",
  pages: [{ id: "p", elements: [{ id: "color", type: "single-choice", title: "Colour", pii: true, other: {}, choices: [{ value: "red", label: "Red" }] }] }],
};
const key = () => randomBytes(32).toString("base64");

let dir = "";
afterEach(() => {
  vi.useRealTimers();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

function open(file: string, encryption?: EncryptionOptions, authorize: Authorize = openAccess) {
  const db = createSqliteDb(file);
  const repository = drizzleRepository(db, encryption ? { encryption } : {});
  const app = createApp({ repository, authorize });
  const json = (method: string, path: string, body?: unknown) =>
    app.request(`http://kvesto.test${path}`, { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), headers: { "content-type": "application/json" } });
  const upload = async () => {
    const form = new FormData();
    form.set("questionId", "doc");
    form.set("file", new File([PNG], "id.png", { type: "image/png" }));
    return (await app.request("http://kvesto.test/surveys/secret/files", { method: "POST", body: form })).json();
  };
  return { db, repository, app, json, upload, close: () => db.$client.close() };
}

/** Everything on disk for the database: the file and its write-ahead log. */
const onDisk = (file: string) => Buffer.concat([file, `${file}-wal`].filter(existsSync).map((f) => readFileSync(f))).toString("latin1");

describe("encryption at rest", () => {
  it("stores no plaintext pii answers or file bytes in the database file", async () => {
    dir = mkdtempSync(join(tmpdir(), "kvesto-enc-"));
    const file = join(dir, "kvesto.db");
    const s = open(file, { keys: { k1: key() }, current: "k1" });
    await s.json("POST", "/surveys", survey);
    const scan = await s.upload();
    const saved = await s.json("POST", "/surveys/secret/responses", {
      answers: { email: "ana.secret@example.com", family: [{ relative: "Boris Hidden" }], doc: [scan], rating: 4 },
    });
    expect(saved.status).toBe(201);
    // The API still reads them back in the clear.
    const list = await (await s.json("GET", "/surveys/secret/responses")).json();
    expect(list.items[0].answers).toMatchObject({ email: "ana.secret@example.com", family: [{ relative: "Boris Hidden" }], rating: 4 });
    expect(new Uint8Array(await (await s.app.request(scan.url)).arrayBuffer())).toEqual(PNG);
    s.close();
    const raw = onDisk(file);
    for (const secret of ["ana.secret@example.com", "Boris Hidden", "PASSPORT-SCAN-1234"]) expect(raw).not.toContain(secret);
    expect(raw).toContain("kv:enc:1:k1:");
  });

  it("seals the \"Other\" text of a pii choice question, and reencrypt seals an old plaintext one", async () => {
    dir = mkdtempSync(join(tmpdir(), "kvesto-enc-"));
    const file = join(dir, "kvesto.db");
    const plain = open(file);
    await plain.json("POST", "/surveys", withOther);
    await plain.json("POST", "/surveys/other/responses", { answers: { color: "_other", "color.other": "Old Mauve" } });
    plain.close();
    const s = open(file, { keys: { k1: key() }, current: "k1" });
    expect((await s.json("POST", "/surveys/other/responses", { answers: { color: "_other", "color.other": "Hidden Teal" } })).status).toBe(201);
    const stored = () => (s.db.$client.prepare("select answers from responses").all() as { answers: string }[]).map((r) => r.answers);
    expect(stored().filter((a) => a.includes("Hidden Teal"))).toEqual([]);
    expect(stored().some((a) => a.includes("Old Mauve"))).toBe(true);
    expect((await s.repository.reencrypt()).responses).toBe(1);
    expect(stored().some((a) => a.includes("Old Mauve"))).toBe(false);
    const items = (await (await s.json("GET", "/surveys/other/responses")).json()).items as { answers: Record<string, string> }[];
    expect(items.map((r) => r.answers["color.other"]).sort()).toEqual(["Hidden Teal", "Old Mauve"]);
    // An UPDATE leaves the old bytes in a free page until the file is vacuumed (`reencrypt` does not do that), so the
    // raw file is checked after a VACUUM.
    s.db.$client.exec("vacuum");
    s.close();
    expect(onDisk(file)).not.toMatch(/Hidden Teal|Old Mauve/);
  });

  it("rotates keys: new values use the new key, old ones still read, reencrypt moves them, then the old key can go", async () => {
    dir = mkdtempSync(join(tmpdir(), "kvesto-enc-"));
    const file = join(dir, "kvesto.db");
    const k1 = key();
    const k2 = key();
    const first = open(file, { keys: { k1 }, current: "k1" });
    await first.json("POST", "/surveys", survey);
    const scan = await first.upload();
    await first.json("POST", "/surveys/secret/responses", { answers: { email: "old@example.com", doc: [scan] } });
    first.close();

    const both = open(file, { keys: { k1, k2 }, current: "k2" });
    await both.json("POST", "/surveys/secret/responses", { answers: { email: "new@example.com" } });
    const keysUsed = () => (both.db.$client.prepare("select answers from responses").all() as { answers: string }[]).map((r) => /kv:enc:1:(\w+):/.exec(r.answers)?.[1]);
    expect(keysUsed().sort()).toEqual(["k1", "k2"]);
    expect(await both.repository.reencrypt()).toEqual({ responses: 1, files: 1, webhooks: 0, contacts: 0, users: 0 });
    expect(keysUsed()).toEqual(["k2", "k2"]);
    expect(await both.repository.reencrypt()).toEqual({ responses: 0, files: 0, webhooks: 0, contacts: 0, users: 0 });
    both.close();

    const onlyNew = open(file, { keys: { k2 }, current: "k2" });
    const list = await (await onlyNew.json("GET", "/surveys/secret/responses")).json();
    expect(list.items.map((r: { answers: { email: string } }) => r.answers.email).sort()).toEqual(["new@example.com", "old@example.com"]);
    expect(new Uint8Array(await (await onlyNew.app.request(scan.url)).arrayBuffer())).toEqual(PNG);
    onlyNew.close();
  });

  it("encrypts what was stored before encryption was turned on", async () => {
    dir = mkdtempSync(join(tmpdir(), "kvesto-enc-"));
    const file = join(dir, "kvesto.db");
    const plain = open(file);
    await plain.json("POST", "/surveys", survey);
    await plain.json("POST", "/surveys/secret/responses", { answers: { email: "before@example.com" } });
    plain.close();
    const later = open(file, { keys: { k1: key() }, current: "k1" });
    expect((await (await later.json("GET", "/surveys/secret/responses")).json()).items[0].answers.email).toBe("before@example.com");
    expect((await later.repository.reencrypt()).responses).toBe(1);
    later.close();
    expect(onDisk(file)).not.toContain('"before@example.com"');
  });

  it("refuses answers that look encrypted, so one response can't break reading the others", async () => {
    const s = open(":memory:", { keys: { k1: key() }, current: "k1" });
    const notes = { ...survey, id: "notes", pages: [{ id: "p", elements: [...survey.pages[0]!.elements, { id: "note", type: "text", title: "Note" }] }] };
    await s.json("POST", "/surveys", notes);
    await s.json("POST", "/surveys/notes/responses", { answers: { email: "ana@example.com", note: "fine" } });
    // A plain (not pii) answer that the reader would take for an encrypted value.
    expect((await s.json("POST", "/surveys/notes/responses", { answers: { note: "kv:enc:1:nokey:AAAA" } })).status).toBe(400);
    expect((await s.json("POST", "/surveys/notes/responses", { answers: { family: [{ relative: "kv:enc:1:k1:AAAA" }] } })).status).toBe(400);
    const list = await s.json("GET", "/surveys/notes/responses");
    expect(list.status).toBe(200);
    expect((await list.json()).items).toHaveLength(1);
    s.close();
  });

  it("reads and re-encrypts responses that hold look-alike text stored before it was refused", async () => {
    dir = mkdtempSync(join(tmpdir(), "kvesto-enc-"));
    const file = join(dir, "kvesto.db");
    const k1 = key();
    const first = open(file, { keys: { k1 }, current: "k1" });
    const notes = { ...survey, pages: [{ id: "p", elements: [...survey.pages[0]!.elements, { id: "note", type: "text", title: "Note" }] }] };
    await first.json("POST", "/surveys", notes);
    await first.json("POST", "/surveys/secret/responses", { answers: { email: "ana@example.com", note: "fine" } });
    // As an older version stored it: a plain answer that looks like an encrypted value.
    first.db.$client.prepare("update responses set answers = json_set(answers, '$.note', 'kv:enc:1:nokey:AAAA')").run();
    const list = await first.json("GET", "/surveys/secret/responses");
    expect(list.status).toBe(200);
    expect((await list.json()).items[0].answers).toMatchObject({ email: "ana@example.com", note: "kv:enc:1:nokey:AAAA" });
    first.close();

    const k2 = key();
    const both = open(file, { keys: { k1, k2 }, current: "k2" });
    expect((await both.repository.reencrypt()).responses).toBe(1);
    expect((await (await both.json("GET", "/surveys/secret/responses")).json()).items[0].answers.note).toBe("kv:enc:1:nokey:AAAA");
    both.close();

    // A `pii` answer whose key is gone is still an error, never shown as its encrypted text.
    const wrong = open(file, { keys: { k3: key() }, current: "k3" });
    expect((await wrong.json("GET", "/surveys/secret/responses")).status).toBe(500);
    await expect(wrong.repository.reencrypt()).rejects.toThrow('No encryption key "k2"');
    wrong.close();
  });

  describe("what a panel and a file are comes from the survey (M93)", () => {
    // A repeating panel with a question called `url`: its items are not files, and its `pii` answers are sealed.
    const links = {
      schemaVersion: 1,
      id: "links",
      title: "Links",
      pages: [
        {
          id: "p",
          elements: [
            { id: "shot", type: "file", title: "Shot" },
            {
              id: "links",
              type: "panel",
              repeat: {},
              elements: [
                { id: "url", type: "text", title: "Url" },
                { id: "ssn", type: "text", title: "SSN", pii: true },
              ],
            },
          ],
        },
      ],
    };
    const stored = (s: ReturnType<typeof open>) => (s.db.$client.prepare("select answers from responses").all() as { answers: string }[]).map((r) => r.answers);

    it("seals the pii answers of a repeating panel that has a url question", async () => {
      const s = open(":memory:", { keys: { k1: key() }, current: "k1" });
      await s.json("POST", "/surveys", links);
      expect((await s.json("POST", "/surveys/links/responses", { answers: { links: [{ url: "https://a.test", ssn: "123-45-6789" }] } })).status).toBe(201);
      expect(stored(s).join()).not.toContain("123-45-6789");
      expect(stored(s).join()).toContain("kv:enc:1:k1:");
      expect(stored(s).join()).toContain("https://a.test");
      const items = (await (await s.json("GET", "/surveys/links/responses")).json()).items;
      expect(items[0].answers.links).toEqual([{ url: "https://a.test", ssn: "123-45-6789" }]);
      s.close();
    });

    it("reencrypt seals those answers when they were stored with encryption off", async () => {
      dir = mkdtempSync(join(tmpdir(), "kvesto-enc-"));
      const file = join(dir, "kvesto.db");
      const plain = open(file);
      await plain.json("POST", "/surveys", links);
      await plain.json("POST", "/surveys/links/responses", { answers: { links: [{ url: "https://a.test", ssn: "123-45-6789" }] } });
      plain.close();
      const s = open(file, { keys: { k1: key() }, current: "k1" });
      expect(stored(s).join()).toContain("123-45-6789");
      expect((await s.repository.reencrypt()).responses).toBe(1);
      expect(stored(s).join()).not.toContain("123-45-6789");
      expect((await (await s.json("GET", "/surveys/links/responses")).json()).items[0].answers.links).toEqual([{ url: "https://a.test", ssn: "123-45-6789" }]);
      s.close();
    });

    it("never seals what sits under a key the survey no longer has, so the sweep still finds its file", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const gone = {
        ...links,
        id: "gone",
        pages: [
          {
            id: "p",
            elements: [
              { id: "shot", type: "file", title: "Shot" },
              { id: "name", type: "text", title: "Name", pii: true },
              { id: "url", type: "text", title: "Url", pii: true },
            ],
          },
        ],
      };
      dir = mkdtempSync(join(tmpdir(), "kvesto-enc-"));
      const file = join(dir, "kvesto.db");
      const s = open(file, { keys: { k1: key() }, current: "k1" });
      await s.json("POST", "/surveys", gone);
      const form = new FormData();
      form.set("questionId", "shot");
      form.set("file", new File([PNG], "a.png", { type: "image/png" }));
      const entry = await (await s.app.request("http://kvesto.test/surveys/gone/files", { method: "POST", body: form })).json();
      const id = entry.url.split("/").pop();
      await s.json("POST", "/surveys/gone/responses", { answers: { shot: [entry] } });
      // As an older version of the survey stored it: the file under a key that is not a question any more.
      s.db.$client.prepare("update responses set answers = json_object('removed', json_extract(answers, '$.shot'))").run();
      await s.repository.reencrypt();
      expect(stored(s).join()).toContain(id);
      vi.setSystemTime(Date.now() + 3 * 86_400_000);
      expect(await s.app.uploads.sweep()).toBe(0);
      expect((await s.app.request(entry.url)).status).toBe(200);
      s.close();
    });
  });

  describe("what was personal stays protected after the survey drops the mark (S7d, M93)", () => {
    const noPii: Authorize = (_c, r) => r.action !== "response:read-pii";
    const unmarked = (extra: Record<string, unknown> = {}) => ({
      ...survey,
      ...extra,
      pages: [{ id: "p", elements: survey.pages[0]!.elements.map((e) => (e.id === "email" ? { id: "email", type: "text", title: "Email" } : e)) }],
    });
    const rows = (s: ReturnType<typeof open>) => JSON.stringify([s.db.$client.prepare("select answers from responses").all(), s.db.$client.prepare("select before, after from response_revisions").all()]);

    it("masks a sealed value in a row with no record, in a survey that never had a version, for a caller who may not read it", async () => {
      const s = open(":memory:", { keys: { k1: key() }, current: "k1" }, noPii);
      await s.json("POST", "/surveys", survey);
      await s.json("POST", "/surveys/secret/responses", { answers: { email: "ana.secret@example.com", family: [{ relative: "Boris Hidden" }], rating: 4 } });
      await s.json("PUT", "/surveys/secret", unmarked());
      s.db.$client.exec("update responses set pii_keys = null");
      const [item] = (await (await s.json("GET", "/surveys/secret/responses")).json()).items;
      expect(item.answers).toMatchObject({ email: "[redacted]", family: [{ relative: "[redacted]" }], rating: 4 });
      // `doc` is still marked in the draft; `email` and `family/relative` are known only by what is sealed.
      expect(item.piiKeys).toEqual(["doc", "email", "family/relative"]);
      s.close();
    });

    it("keeps a sealed value sealed when a later write goes through a survey that no longer marks it", async () => {
      dir = mkdtempSync(join(tmpdir(), "kvesto-enc-"));
      const file = join(dir, "kvesto.db");
      const s = open(file, { keys: { k1: key() }, current: "k1" });
      await s.json("POST", "/surveys", { ...survey, settings: { responseEdits: true, allowEdit: true } });
      const saved = await (await s.json("POST", "/surveys/secret/responses", { answers: { email: "ana.secret@example.com", family: [{ relative: "Boris Hidden" }], rating: 4 } })).json();
      await s.json("PUT", "/surveys/secret", unmarked({ settings: { responseEdits: true, allowEdit: true } }));
      // A respondent's edit (`updateResponse`) and a correction by an administrator (`editAnswers`).
      expect((await s.json("PATCH", `/surveys/secret/responses/${saved.id}`, { token: saved.resumeToken, answers: { email: "ana.edited@example.com", family: [{ relative: "Boris Hidden" }], rating: 5 } })).status).toBe(200);
      expect((await s.json("PUT", `/surveys/secret/responses/${saved.id}/answers`, { answers: { email: "ana.corrected@example.com", family: [{ relative: "Boris Hidden" }], rating: 5 }, reason: "typo" })).status).toBe(200);
      expect(rows(s)).not.toMatch(/ana\.(secret|edited|corrected)@example\.com|Boris Hidden/);
      expect(rows(s)).toContain("kv:enc:1:k1:");
      // Still read back in the clear by a caller that may.
      expect((await (await s.json("GET", "/surveys/secret/responses")).json()).items[0].answers).toMatchObject({ email: "ana.corrected@example.com", family: [{ relative: "Boris Hidden" }] });
      s.db.$client.exec("vacuum");
      s.close();
      expect(onDisk(file)).not.toMatch(/ana\.(secret|edited|corrected)@example\.com|Boris Hidden/);
    });

    it("still finds the file of a personal file question when its response is written again, so the sweep keeps it", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const s = open(":memory:", { keys: { k1: key() }, current: "k1" });
      await s.json("POST", "/surveys", { ...survey, settings: { responseEdits: true } });
      const entry = await s.upload();
      const saved = await (await s.json("POST", "/surveys/secret/responses", { answers: { email: "a@b.test", doc: [entry], rating: 4 } })).json();
      await s.json("PUT", "/surveys/secret", unmarked({ settings: { responseEdits: true } }));
      expect((await s.json("PUT", `/surveys/secret/responses/${saved.id}/answers`, { answers: { email: "a@b.test", doc: [entry], rating: 5 }, reason: "x" })).status).toBe(200);
      expect(rows(s)).toContain(entry.url.split("/").pop());
      vi.setSystemTime(Date.now() + 3 * 86_400_000);
      expect(await s.app.uploads.sweep()).toBe(0);
      expect((await s.app.request(entry.url)).status).toBe(200);
      s.close();
    });
  });

  it("checks keys, refuses tampering, and reads keys from the environment", () => {
    expect(() => createEncryption({ keys: { k1: "c2hvcnQ=" }, current: "k1" })).toThrow("32 bytes");
    expect(() => createEncryption({ keys: { k1: key() }, current: "k9" })).toThrow("not among the keys");
    const enc = createEncryption({ keys: { k1: key() }, current: "k1" });
    const sealed = enc.sealValue({ a: 1 });
    expect(enc.openValue(sealed)).toEqual({ a: 1 });
    const tampered = sealed.slice(0, -4) + (sealed.endsWith("AAAA") ? "BBBB" : "AAAA");
    expect(() => enc.openValue(tampered)).toThrow();
    expect(() => createEncryption({ keys: { k2: key() }, current: "k2" }).openValue(sealed)).toThrow('No encryption key "k1"');
    const k = key();
    expect(encryptionFromEnv(`new:${k},old:${k}`)).toEqual({ keys: { new: k, old: k }, current: "new" });
    expect(encryptionFromEnv("")).toBeUndefined();
  });
});
