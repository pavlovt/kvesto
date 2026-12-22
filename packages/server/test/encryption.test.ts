import { createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { answersPlace, createApp, createEncryption, createSqliteDb, drizzleRepository, encryptionFromEnv, filePlace, openAccess, revisionPlace, textPlace, type Authorize, type EncryptionOptions } from "../src/index.js";
import { openAnswers, placeAt } from "../src/encryption.js";
import { readTwoFactor, storedTwoFactor } from "../src/workspaces.js";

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
    expect(raw).toContain("kv:enc:2:k1:");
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
    const keysUsed = () => (both.db.$client.prepare("select answers from responses").all() as { answers: string }[]).map((r) => /kv:enc:2:(\w+):/.exec(r.answers)?.[1]);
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
    // Any version is refused, also one that does not exist yet (M93).
    for (const text of ["kv:enc:2:k1:AAAA", "kv:enc:9:k1:AAAA", "kv:enc:"]) {
      const refused = await s.json("POST", "/surveys/notes/responses", { answers: { note: text } });
      expect(refused.status).toBe(400);
      expect(await refused.json()).toMatchObject({ error: 'Answers can\'t start with "kv:enc:"', issues: [{ path: ["answers", "note"] }] });
    }
    expect((await s.json("POST", "/surveys/notes/responses", { answers: { note: "kv:encore" } })).status).toBe(201);
    const list = await s.json("GET", "/surveys/notes/responses");
    expect(list.status).toBe(200);
    expect((await list.json()).items).toHaveLength(2);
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
      expect(stored(s).join()).toContain("kv:enc:2:k1:");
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
      expect(rows(s)).toContain("kv:enc:2:k1:");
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
    const place = textPlace("webhooks", "w1", "secret");
    const sealed = enc.sealValue({ a: 1 }, place);
    expect(enc.openValue(sealed, place)).toEqual({ a: 1 });
    const tampered = sealed.slice(0, -4) + (sealed.endsWith("AAAA") ? "BBBB" : "AAAA");
    expect(() => enc.openValue(tampered, place)).toThrow();
    expect(() => createEncryption({ keys: { k2: key() }, current: "k2" }).openValue(sealed, place)).toThrow('No encryption key "k1"');
    const k = key();
    expect(encryptionFromEnv(`new:${k},old:${k}`)).toEqual({ keys: { new: k, old: k }, current: "new" });
    expect(encryptionFromEnv("")).toBeUndefined();
  });

  describe("the second format: a sealed value opens only in its place (M93)", () => {
    /** A value of the first format read as 0.6 read it: AES-256-GCM with the key itself, the key id as the additional data. */
    const open06 = (keyBase64: string, text: string): unknown => {
      const [, , version, id, body] = text.split(":");
      expect(version).toBe("1");
      const raw = Buffer.from(body!, "base64");
      const decipher = createDecipheriv("aes-256-gcm", Buffer.from(keyBase64, "base64"), raw.subarray(0, 12));
      decipher.setAAD(Buffer.from(id!));
      decipher.setAuthTag(raw.subarray(12, 28));
      return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8"));
    };
    /** The same for a file: "KVE1", the key id's length, the key id, then iv, tag and ciphertext. */
    const openFile06 = (keyBase64: string, bytes: Uint8Array): Uint8Array => {
      const b = Buffer.from(bytes);
      expect(b.subarray(0, 4).toString()).toBe("KVE1");
      const id = b.subarray(5, 5 + b[4]!);
      const raw = b.subarray(5 + b[4]!);
      const decipher = createDecipheriv("aes-256-gcm", Buffer.from(keyBase64, "base64"), raw.subarray(0, 12));
      decipher.setAAD(id);
      decipher.setAuthTag(raw.subarray(12, 28));
      return new Uint8Array(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]));
    };
    const email = placeAt(answersPlace("s", "r"), ["email"]);

    it("round-trips, and refuses another survey, response, path, revision, side, version or key id", () => {
      const K = key();
      const enc = createEncryption({ keys: { k1: K, k2: K }, current: "k1" });
      expect(enc.format).toBe(2);
      const sealed = enc.sealValue("ana@example.com", email);
      expect(sealed).toMatch(/^kv:enc:2:k1:/);
      expect([enc.keyOf(sealed), enc.formatOf(sealed)]).toEqual(["k1", 2]);
      expect(enc.openValue(sealed, email)).toBe("ana@example.com");
      const elsewhere = [
        placeAt(answersPlace("other", "r"), ["email"]),
        placeAt(answersPlace("s", "other"), ["email"]),
        placeAt(answersPlace("s", "r"), ["phone"]),
        placeAt(answersPlace("s", "r"), ["kids", 0, "email"]),
        placeAt(revisionPlace("s", "r", "v1", "after"), ["email"]),
        textPlace("contacts", "r", "email"),
      ];
      for (const place of elsewhere) expect(() => enc.openValue(sealed, place), JSON.stringify(place)).toThrow();
      // An item of a repeating panel is its own place: the index is part of it, and is not the key "1".
      const item = enc.sealValue("Boris", placeAt(answersPlace("s", "r"), ["kids", 1, "name"]));
      expect(enc.openValue(item, placeAt(answersPlace("s", "r"), ["kids", 1, "name"]))).toBe("Boris");
      expect(() => enc.openValue(item, placeAt(answersPlace("s", "r"), ["kids", 0, "name"]))).toThrow();
      expect(() => enc.openValue(item, placeAt(answersPlace("s", "r"), ["kids", "1", "name"]))).toThrow();
      // A revision's answers: the revision and the side are part of the place.
      const before = placeAt(revisionPlace("s", "r", "v1", "before"), ["email"]);
      const old = enc.sealValue("old@example.com", before);
      expect(enc.openValue(old, before)).toBe("old@example.com");
      for (const place of [placeAt(revisionPlace("s", "r", "v2", "before"), ["email"]), placeAt(revisionPlace("s", "r", "v1", "after"), ["email"]), email]) expect(() => enc.openValue(old, place)).toThrow();
      // Passed off as the first format, or as another key's (even one with the same bytes).
      expect(() => enc.openValue(sealed.replace("kv:enc:2:", "kv:enc:1:"), email)).toThrow();
      expect(() => enc.openValue(sealed.replace("kv:enc:2:k1:", "kv:enc:2:k2:"), email)).toThrow();
      // A text column and a file have their own kinds of key: one's value is never the other's.
      const secret = enc.sealValue("whsec", textPlace("webhooks", "w1", "secret"));
      expect(enc.openValue(secret, textPlace("webhooks", "w1", "secret"))).toBe("whsec");
      expect(() => enc.openValue(secret, textPlace("webhooks", "w2", "secret"))).toThrow();
      expect(() => enc.openValue(secret, textPlace("contacts", "w1", "secret"))).toThrow();
      expect(() => enc.openValue(secret, { kind: "answer", place: ["webhooks", "w1", "secret"] })).toThrow();
      // A version this server does not know is not a sealed value to it.
      expect([enc.keyOf("kv:enc:9:k1:AAAA"), enc.formatOf("kv:enc:9:k1:AAAA"), enc.openValue("kv:enc:9:k1:AAAA", email)]).toEqual([null, null, "kv:enc:9:k1:AAAA"]);
    });

    it("seals a file for its survey and file id, and still reads a file of the first format", () => {
      const K = key();
      const enc = createEncryption({ keys: { k1: K }, current: "k1" });
      const sealed = enc.sealBytes(PNG, filePlace("s", "f1"));
      expect(Buffer.from(sealed.subarray(0, 4)).toString()).toBe("KVE2");
      expect([enc.keyOf(sealed), enc.formatOf(sealed)]).toEqual(["k1", 2]);
      expect(enc.openBytes(sealed, filePlace("s", "f1"))).toEqual(PNG);
      expect(() => enc.openBytes(sealed, filePlace("s", "f2"))).toThrow();
      expect(() => enc.openBytes(sealed, filePlace("other", "f1"))).toThrow();
      const first = createEncryption({ keys: { k1: K }, current: "k1", format: 1 }).sealBytes(PNG, filePlace("s", "f1"));
      expect(openFile06(K, first)).toEqual(PNG);
      expect([enc.keyOf(first), enc.formatOf(first)]).toEqual(["k1", 1]);
      expect(enc.openBytes(first, filePlace("anywhere", "at-all"))).toEqual(PNG);
      expect(() => createEncryption({ keys: { k1: K }, current: "k1", readV1: false }).openBytes(first, filePlace("s", "f1"))).toThrow("reencrypt");
      // Bytes stored before encryption was on come back as they are.
      expect(enc.openBytes(PNG, filePlace("s", "f1"))).toEqual(PNG);
      expect(enc.formatOf(PNG)).toBeNull();
    });

    it("reads the first format wherever it is, until `readV1` is off", () => {
      const K = key();
      const first = createEncryption({ keys: { k1: K }, current: "k1", format: 1 });
      expect(first.format).toBe(1);
      const sealed = first.sealValue("ana@example.com", email);
      expect(sealed).toMatch(/^kv:enc:1:k1:/);
      expect(open06(K, sealed)).toBe("ana@example.com");
      const now = createEncryption({ keys: { k1: K }, current: "k1" });
      expect(now.formatOf(sealed)).toBe(1);
      expect(now.openValue(sealed, placeAt(answersPlace("any", "where"), ["at", 3, "all"]))).toBe("ana@example.com");
      const strict = createEncryption({ keys: { k1: K }, current: "k1", readV1: false });
      expect(() => strict.openValue(sealed, email)).toThrow("reencrypt");
      // In stored answers: an error under a `pii` question, left as text elsewhere.
      expect(() => openAnswers(strict, { email: sealed }, new Set(["email"]), answersPlace("s", "r"))).toThrow("reencrypt");
      expect(openAnswers(strict, { note: sealed }, new Set(["email"]), answersPlace("s", "r"))).toEqual({ note: sealed });
      expect(openAnswers(now, { email: sealed, note: sealed }, new Set(["email"]), answersPlace("s", "r"))).toEqual({ email: "ana@example.com", note: "ana@example.com" });
      // Writing the first format while refusing to read it makes no sense.
      expect(() => createEncryption({ keys: { k1: K }, current: "k1", format: 1, readV1: false })).toThrow("format");
      expect(() => createEncryption({ keys: { k1: K }, current: "k1", format: 3 as never })).toThrow("format");
    });

    it("keeps places apart that would look the same joined together, whatever their parts hold", () => {
      const enc = createEncryption({ keys: { k1: key() }, current: "k1" });
      const at = (surveyId: string, responseId: string, ...path: (string | number)[]) => placeAt(answersPlace(surveyId, responseId), path);
      const places = [
        at("s", "r", "a", "b"),
        at("s", "r", "a,b"),
        at("s", "r", 'a","b'),
        at("s", "r", 'a\\","b'),
        at("s", "r", "a/b"),
        at("s", "r", "a\0b"),
        at("s", "r", "a", 0),
        at("s", "r", "a", "0"),
        at("s", "r", "a", 0, 0),
        at("s", "r", "a", "0,0"),
        at("s", "r", "a", "00"),
        at("s", "r", "a", ""),
        at("s", "r", "a"),
        at("s", "r"),
        at("s,r", "a"),
        at('s","r', "a"),
        at("s", "r", "answers"),
        at("s", "answers", "r"),
        placeAt(revisionPlace("s", "r", "a", "before"), []),
        placeAt(revisionPlace("s", "r", "a", "after"), []),
        placeAt(revisionPlace("s", "r", "before", "after"), []),
        at("s", "r", "revision", "a", "before"),
        at("s", "r", "é"),
        at("s", "r", "e\u0301"),
        textPlace("users", "r", "totp"),
        textPlace("contacts", "r", "totp"),
      ];
      const sealed = places.map((p) => enc.sealValue("x", p));
      sealed.forEach((text, i) =>
        places.forEach((p, j) => {
          if (i === j) expect(enc.openValue(text, p)).toBe("x");
          else expect(() => enc.openValue(text, p), `${JSON.stringify(places[i])} at ${JSON.stringify(p)}`).toThrow();
        }),
      );
    });

    it("refuses a value or a file that is cut short, extended or has a bit flipped, in both formats", () => {
      const K = key();
      for (const format of [1, 2] as const) {
        const enc = createEncryption({ keys: { k1: K }, current: "k1", format });
        const text = enc.sealValue("ana", email);
        const prefix = text.slice(0, text.lastIndexOf(":") + 1);
        const raw = Buffer.from(text.slice(prefix.length), "base64");
        const opens = (b: Buffer) => () => enc.openValue(prefix + b.toString("base64"), email);
        expect(opens(raw)()).toBe("ana");
        for (let n = 0; n < raw.length; n++) expect(opens(raw.subarray(0, n)), `cut to ${n}`).toThrow();
        expect(opens(Buffer.concat([raw, Buffer.from([0])]))).toThrow();
        for (let i = 0; i < raw.length * 8; i++) {
          const flipped = Buffer.from(raw);
          flipped[i >> 3]! ^= 1 << (i & 7);
          expect(opens(flipped), `bit ${i}`).toThrow();
        }
        // Files, an empty one too: with no ciphertext to miss, a cut tag is all there is to notice.
        for (const bytes of [PNG, new Uint8Array(0)]) {
          const file = enc.sealBytes(bytes, filePlace("s", "f"));
          expect(enc.openBytes(file, filePlace("s", "f"))).toEqual(bytes);
          for (let n = 7; n < file.length; n++) expect(() => enc.openBytes(file.subarray(0, n), filePlace("s", "f")), `file cut to ${n}`).toThrow();
          for (let i = 4; i < file.length; i++) {
            const flipped = new Uint8Array(file);
            flipped[i]! ^= 1;
            expect(() => enc.openBytes(flipped, filePlace("s", "f")), `file byte ${i}`).toThrow();
          }
        }
      }
    });

    it("uses a key of its own for each kind: HKDF-SHA256 with the salt kvesto/enc/2 and the kind as info", () => {
      const K = randomBytes(32);
      const enc = createEncryption({ keys: { k1: K }, current: "k1" });
      const opened = (raw: Buffer, info: string | null, place: unknown[]) => {
        const decipher = createDecipheriv("aes-256-gcm", info === null ? K : Buffer.from(hkdfSync("sha256", K, "kvesto/enc/2", info, 32)), raw.subarray(0, 12));
        decipher.setAAD(Buffer.from(JSON.stringify([2, "k1", ...place])));
        decipher.setAuthTag(raw.subarray(12, 28));
        return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString();
      };
      const body = (text: string) => Buffer.from(text.split(":")[4]!, "base64");
      const sealed: [string, Buffer, unknown[], string][] = [
        ["answer", body(enc.sealValue("x", email)), ["answer", "s", "r", "answers", "email"], '"x"'],
        ["text", body(enc.sealValue("x", textPlace("users", "u", "totp"))), ["text", "users", "u", "totp"], '"x"'],
        ["file", Buffer.from(enc.sealBytes(Buffer.from("x"), filePlace("s", "f"))).subarray(7), ["file", "s", "f"], "x"],
      ];
      for (const [kind, raw, place, plain] of sealed) {
        for (const info of ["answer", "text", "file", null]) {
          if (info === kind) expect(opened(raw, info, place)).toBe(plain);
          else expect(() => opened(raw, info, place), `${kind} with the key of ${info}`).toThrow();
        }
      }
    });

    it("keeps a second factor in the clear with `format: 1`: 0.6 reads a sealed one as none", () => {
      const keys = { keys: { k1: key() }, current: "k1" };
      const factor = { secret: "ABCDEFGHIJKLMNOP", step: 5, recovery: ["h-a"] };
      const first = createEncryption({ ...keys, format: 1 });
      expect(JSON.parse(storedTwoFactor(first, factor, "u1"))).toEqual(factor);
      // Sealed by a server with the second format, it is still read.
      expect(readTwoFactor(first, storedTwoFactor(createEncryption(keys), factor, "u1"), "u1")).toEqual(factor);
    });

    it("ties a second factor to its account", () => {
      const enc = createEncryption({ keys: { k1: key() }, current: "k1" });
      const factor = { secret: "ABCDEFGHIJKLMNOP", step: 5, recovery: ["h-a"] };
      const stored = storedTwoFactor(enc, factor, "u1");
      expect(stored).toMatch(/^kv:enc:2:k1:/);
      expect(readTwoFactor(enc, stored, "u1")).toEqual(factor);
      expect(() => readTwoFactor(enc, stored, "u2")).toThrow();
    });

    describe("in the table", () => {
      const twoPii = {
        ...survey,
        settings: { responseEdits: true },
        pages: [{ id: "p", elements: [...survey.pages[0]!.elements, { id: "phone", type: "text", title: "Phone", pii: true }] }],
      };
      const start = async () => {
        const s = open(":memory:", { keys: { k1: key() }, current: "k1" });
        await s.json("POST", "/surveys", twoPii);
        const post = async (answers: unknown) => ((await (await s.json("POST", "/surveys/secret/responses", { answers })).json()) as { id: string }).id;
        const a = await post({ email: "ana@example.com", phone: "+359 1", family: [{ relative: "Boris" }, { relative: "Vera" }], rating: 4 });
        const b = await post({ email: "bob@example.com", phone: "+359 2", family: [{ relative: "Carl" }], rating: 2 });
        const stored = (id: string) => JSON.parse((s.db.$client.prepare("select answers from responses where id = ?").get(id) as { answers: string }).answers) as { email: string; phone: string; family: { relative: string }[] };
        const put = (id: string, answers: unknown) => void s.db.$client.prepare("update responses set answers = ? where id = ?").run(JSON.stringify(answers), id);
        const load = (id: string) => s.repository.loadResponse("secret", id);
        return { s, a, b, stored, put, load };
      };

      it("does not open a sealed answer copied to another response", async () => {
        const { s, a, b, stored, put, load } = await start();
        put(b, { ...stored(b), email: stored(a).email });
        await expect(load(b)).rejects.toThrow();
        expect((await s.json("GET", "/surveys/secret/responses")).status).toBe(500);
        expect((await load(a))!.response.answers).toMatchObject({ email: "ana@example.com", phone: "+359 1" });
        s.close();
      });

      it("does not open one copied to another question of the same response", async () => {
        const { s, a, b, stored, put, load } = await start();
        put(a, { ...stored(a), phone: stored(a).email });
        await expect(load(a)).rejects.toThrow();
        expect((await load(b))!.response.answers).toMatchObject({ email: "bob@example.com" });
        s.close();
      });

      it("does not open one moved to another item of a repeating panel", async () => {
        const { s, a, stored, put, load } = await start();
        expect((await load(a))!.response.answers).toMatchObject({ family: [{ relative: "Boris" }, { relative: "Vera" }] });
        const [first, second] = stored(a).family;
        put(a, { ...stored(a), family: [second, first] });
        await expect(load(a)).rejects.toThrow();
        s.close();
      });

      it("does not open one copied from a revision into the response, or between a revision's sides", async () => {
        const { s, a, stored, put, load } = await start();
        expect((await s.json("PUT", `/surveys/secret/responses/${a}/answers`, { answers: { email: "ana.new@example.com", phone: "+359 1", family: [{ relative: "Boris" }], rating: 4 }, reason: "typo" })).status).toBe(200);
        const revision = s.db.$client.prepare("select id, before, after from response_revisions").get() as { id: string; before: string; after: string };
        const [revisions] = await s.repository.listRevisions("secret", a);
        expect(revisions).toMatchObject({ before: { email: "ana@example.com" }, after: { email: "ana.new@example.com" } });
        expect((await s.repository.originalAnswers("secret")).get(a)).toMatchObject({ email: "ana@example.com" });
        // The same plain value, sealed once for the response and once for the revision: neither stands in for the other.
        put(a, { ...stored(a), email: (JSON.parse(revision.after) as { email: string }).email });
        await expect(load(a)).rejects.toThrow();
        s.db.$client.prepare("update response_revisions set before = after, after = before").run();
        await expect(s.repository.listRevisions("secret", a)).rejects.toThrow();
        await expect(s.repository.originalAnswers("secret")).rejects.toThrow();
        s.close();
      });

      it("does not open a file's bytes under another file, or a contact's or a webhook's value in another row", async () => {
        const s = open(":memory:", { keys: { k1: key() }, current: "k1" });
        await s.json("POST", "/surveys", survey);
        const one = (await s.upload()) as { url: string };
        const two = (await s.upload()) as { url: string };
        const idOf = (f: { url: string }) => f.url.split("/").pop()!;
        expect(Buffer.from((s.db.$client.prepare("select data from files where id = ?").get(idOf(one)) as { data: Uint8Array }).data.subarray(0, 4)).toString()).toBe("KVE2");
        s.db.$client.prepare("update files set data = (select data from files where id = ?) where id = ?").run(idOf(one), idOf(two));
        expect((await s.repository.loadFile("secret", idOf(one)))!.data).toEqual(PNG);
        await expect(s.repository.loadFile("secret", idOf(two))).rejects.toThrow();

        await s.repository.createWebhook({ surveyId: "secret", url: "https://x.test/1", events: ["response.completed"], secret: "sec1" });
        await s.repository.createWebhook({ surveyId: "secret", url: "https://x.test/2", events: ["response.completed"], secret: "sec2" });
        expect((await s.repository.listWebhooks("secret")).map((w) => w.secret).sort()).toEqual(["sec1", "sec2"]);
        s.db.$client.prepare("update webhooks set secret = (select secret from webhooks where url = 'https://x.test/1') where url = 'https://x.test/2'").run();
        await expect(s.repository.listWebhooks("secret")).rejects.toThrow();

        await s.repository.createList("secret", { id: "l1", name: "L", createdAt: "2026-01-01T00:00:00.000Z" }, [{ email: "a@x.test", name: "Ann" }, { email: "b@x.test", name: "Bob" }]);
        expect((await s.repository.invitable("secret", "l1", "email")).map((p) => p.email).sort()).toEqual(["a@x.test", "b@x.test"]);
        // Another column of the same row is another place too.
        s.db.$client.prepare("update contacts set name = email").run();
        await expect(s.repository.invitable("secret", "l1", "email")).rejects.toThrow();
        s.close();
      });
    });

    describe("reencrypt", () => {
      const zeros = { responses: 0, files: 0, webhooks: 0, contacts: 0, users: 0 };
      const editable = { ...survey, settings: { responseEdits: true } };
      const dump = (s: ReturnType<typeof open>) =>
        JSON.stringify([
          s.db.$client.prepare("select answers from responses").all(),
          s.db.$client.prepare("select before, after from response_revisions").all(),
          s.db.$client.prepare("select secret from webhooks").all(),
          s.db.$client.prepare("select email, phone, name from contacts").all(),
        ]);
      const fileMagic = (s: ReturnType<typeof open>) => (s.db.$client.prepare("select data from files").all() as { data: Uint8Array }[]).map((f) => Buffer.from(f.data.subarray(0, 4)).toString());
      const everything = async (s: ReturnType<typeof open>, id: string, scan: { url: string }) => ({
        answers: (await s.repository.loadResponse("secret", id))!.response.answers,
        revisions: (await s.repository.listRevisions("secret", id)).map((r) => [r.before.email, r.after.email]),
        first: (await s.repository.originalAnswers("secret")).get(id)?.email,
        file: [...new Uint8Array(await (await s.app.request(scan.url)).arrayBuffer())],
        webhook: (await s.repository.listWebhooks("secret")).map((w) => w.secret),
        contact: (await s.repository.invitable("secret", "l1", "email")).map((p) => [p.email, p.name]),
      });
      const expected = {
        answers: { email: "ana.new@example.com", family: [{ relative: "Boris Hidden" }], rating: 4 },
        revisions: [["ana@example.com", "ana.new@example.com"]],
        first: "ana@example.com",
        file: [...PNG],
        webhook: ["whsec"],
        contact: [["a@x.test", "Ann"]],
      };

      it("moves the first format to the second, a second run changes nothing, and `format: 1` moves it back", async () => {
        dir = mkdtempSync(join(tmpdir(), "kvesto-enc-"));
        const file = join(dir, "kvesto.db");
        const K = key();
        const first = open(file, { keys: { k1: K }, current: "k1", format: 1 });
        await first.json("POST", "/surveys", editable);
        const scan = (await first.upload()) as { url: string };
        const saved = (await (await first.json("POST", "/surveys/secret/responses", { answers: { email: "ana@example.com", family: [{ relative: "Boris Hidden" }], doc: [scan], rating: 4 } })).json()) as { id: string };
        expect((await first.json("PUT", `/surveys/secret/responses/${saved.id}/answers`, { answers: { email: "ana.new@example.com", family: [{ relative: "Boris Hidden" }], doc: [scan], rating: 4 }, reason: "typo" })).status).toBe(200);
        await first.repository.createWebhook({ surveyId: "secret", url: "https://x.test/h", events: ["response.completed"], secret: "whsec" });
        await first.repository.createList("secret", { id: "l1", name: "L", createdAt: "2026-01-01T00:00:00.000Z" }, [{ email: "a@x.test", name: "Ann" }]);
        expect(dump(first)).toContain("kv:enc:1:k1:");
        expect(dump(first)).not.toContain("kv:enc:2:");
        expect(fileMagic(first)).toEqual(["KVE1"]);
        first.close();

        // The new release: it reads what is there, writes the second format, and rewrites nothing by starting.
        const now = open(file, { keys: { k1: K }, current: "k1" });
        expect(await everything(now, saved.id, scan)).toMatchObject(expected);
        expect(dump(now)).not.toContain("kv:enc:2:");
        const later = (await (await now.json("POST", "/surveys/secret/responses", { answers: { email: "new@example.com" } })).json()) as { id: string };
        expect(JSON.stringify(now.db.$client.prepare("select answers from responses where id = ?").get(later.id))).toContain("kv:enc:2:k1:");
        expect(await now.repository.reencrypt()).toEqual({ ...zeros, responses: 1, files: 1, webhooks: 1, contacts: 1 });
        expect(dump(now)).toContain("kv:enc:2:k1:");
        expect(dump(now)).not.toContain("kv:enc:1:");
        expect(fileMagic(now)).toEqual(["KVE2"]);
        expect(await now.repository.reencrypt()).toEqual(zeros);
        expect(await everything(now, saved.id, scan)).toMatchObject(expected);
        // As before this step, the old bytes stay in free pages until the file is vacuumed.
        now.db.$client.exec("vacuum");
        now.close();
        expect(onDisk(file)).not.toMatch(/kv:enc:1:|KVE1|ana(\.new)?@example\.com|Boris Hidden/);

        // With the first format refused, everything still reads: nothing of it is left.
        const strict = open(file, { keys: { k1: K }, current: "k1", readV1: false });
        expect(await everything(strict, saved.id, scan)).toMatchObject(expected);
        strict.close();

        // The way back (an older version can't read the second format): `format: 1`, then `reencrypt`.
        const back = open(file, { keys: { k1: K }, current: "k1", format: 1 });
        expect(await back.repository.reencrypt()).toEqual({ ...zeros, responses: 2, files: 1, webhooks: 1, contacts: 1 });
        expect(dump(back)).not.toContain("kv:enc:2:");
        expect(fileMagic(back)).toEqual(["KVE1"]);
        expect(await back.repository.reencrypt()).toEqual(zeros);
        expect(await everything(back, saved.id, scan)).toMatchObject(expected);
        // A reader as 0.6 had it opens every value.
        const row = JSON.parse((back.db.$client.prepare("select answers from responses where id = ?").get(saved.id) as { answers: string }).answers) as { email: string; family: { relative: string }[] };
        expect([open06(K, row.email), open06(K, row.family[0]!.relative)]).toEqual(["ana.new@example.com", "Boris Hidden"]);
        const revision = back.db.$client.prepare("select before from response_revisions").get() as { before: string };
        expect(open06(K, (JSON.parse(revision.before) as { email: string }).email)).toBe("ana@example.com");
        expect(open06(K, (back.db.$client.prepare("select secret from webhooks").get() as { secret: string }).secret)).toBe("whsec");
        expect(open06(K, (back.db.$client.prepare("select email from contacts").get() as { email: string }).email)).toBe("a@x.test");
        expect(openFile06(K, (back.db.$client.prepare("select data from files").get() as { data: Uint8Array }).data)).toEqual(PNG);
        back.close();
      });

      it("moves mixed keys and formats to the current key and the configured format", async () => {
        dir = mkdtempSync(join(tmpdir(), "kvesto-enc-"));
        const file = join(dir, "kvesto.db");
        const [k1, k2] = [key(), key()];
        const emails = (s: ReturnType<typeof open>) => (s.db.$client.prepare("select answers from responses order by created_at, id").all() as { answers: string }[]).map((r) => /kv:enc:\d:\w+:/.exec(r.answers)?.[0]).sort();
        const a = open(file, { keys: { k1 }, current: "k1", format: 1 });
        await a.json("POST", "/surveys", survey);
        await a.json("POST", "/surveys/secret/responses", { answers: { email: "one@example.com" } });
        a.close();
        const b = open(file, { keys: { k1 }, current: "k1" });
        await b.json("POST", "/surveys/secret/responses", { answers: { email: "two@example.com" } });
        b.close();
        const c = open(file, { keys: { k1, k2 }, current: "k2", format: 1 });
        await c.json("POST", "/surveys/secret/responses", { answers: { email: "three@example.com" } });
        c.close();
        const d = open(file, { keys: { k1, k2 }, current: "k2" });
        await d.json("POST", "/surveys/secret/responses", { answers: { email: "four@example.com" } });
        expect(emails(d)).toEqual(["kv:enc:1:k1:", "kv:enc:1:k2:", "kv:enc:2:k1:", "kv:enc:2:k2:"]);
        expect((await d.repository.reencrypt()).responses).toBe(3);
        expect(emails(d)).toEqual(Array(4).fill("kv:enc:2:k2:"));
        expect(await d.repository.reencrypt()).toEqual(zeros);
        d.close();
        // Only the new key, and the first format refused: all four read.
        const e = open(file, { keys: { k2 }, current: "k2", readV1: false });
        const list = (await (await e.json("GET", "/surveys/secret/responses")).json()) as { items: { answers: { email: string } }[] };
        expect(list.items.map((r) => r.answers.email).sort()).toEqual(["four@example.com", "one@example.com", "three@example.com", "two@example.com"]);
        e.close();
      });

      it("reads the first format even when `readV1` is off, so the run the error asks for can be made", async () => {
        dir = mkdtempSync(join(tmpdir(), "kvesto-enc-"));
        const file = join(dir, "kvesto.db");
        const K = key();
        const first = open(file, { keys: { k1: K }, current: "k1", format: 1 });
        await first.json("POST", "/surveys", survey);
        await first.json("POST", "/surveys/secret/responses", { answers: { email: "ana@example.com" } });
        first.close();
        const strict = open(file, { keys: { k1: K }, current: "k1", readV1: false });
        expect((await strict.json("GET", "/surveys/secret/responses")).status).toBe(500);
        expect(await strict.repository.reencrypt()).toEqual({ ...zeros, responses: 1 });
        const list = (await (await strict.json("GET", "/surveys/secret/responses")).json()) as { items: { answers: { email: string } }[] };
        expect(list.items[0]!.answers.email).toBe("ana@example.com");
        strict.close();
      });

      it("counts what it could not move: text that only looks sealed stays, and is reported", async () => {
        dir = mkdtempSync(join(tmpdir(), "kvesto-enc-"));
        const file = join(dir, "kvesto.db");
        const K = key();
        const notes = { ...survey, pages: [{ id: "p", elements: [...survey.pages[0]!.elements, { id: "note", type: "text", title: "Note" }] }] };
        const first = open(file, { keys: { k1: K }, current: "k1", format: 1 });
        await first.json("POST", "/surveys", notes);
        await first.json("POST", "/surveys/secret/responses", { answers: { email: "ana@example.com", note: "fine" } });
        // As an older version stored it: a plain answer that looks like a value of the first format.
        first.db.$client.prepare("update responses set answers = json_set(answers, '$.note', 'kv:enc:1:nokey:AAAA')").run();
        first.close();
        const now = open(file, { keys: { k1: K }, current: "k1" });
        expect(await now.repository.reencrypt()).toEqual({ ...zeros, responses: 1, otherFormat: 1 });
        expect(await now.repository.reencrypt()).toEqual({ ...zeros, otherFormat: 1 });
        expect((await (await now.json("GET", "/surveys/secret/responses")).json()).items[0].answers).toMatchObject({ email: "ana@example.com", note: "kv:enc:1:nokey:AAAA" });
        now.close();
      });
    });
  });
});
