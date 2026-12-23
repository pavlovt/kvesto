/**
 * The upgrade to the second sealed format, and the way back, rehearsed on a database an older version filled (step 2.12,
 * M93): what 0.6 wrote (`format: 1`) is opened by this version, moved by `reencrypt`, read with the first format refused,
 * and moved back to what 0.6 reads.
 */
import { createDecipheriv } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Survey } from "@kvesto/schema";
import { memoryFileStore, type DrizzleRepository, type DrizzleRepositoryOptions } from "../src/index.js";
import { backends, rawOf } from "./backends.js";

const KEY = Buffer.alloc(32, 7).toString("base64");
const keys = { keys: { k1: KEY }, current: "k1" };
const at = "2026-01-01T00:00:00.000Z";
const zeros = { responses: 0, files: 0, webhooks: 0, contacts: 0, users: 0 };
const PDF = new TextEncoder().encode("%PDF-1.4 passport scan");

const survey = (nickIsPersonal: boolean) =>
  ({
    schemaVersion: 1,
    id: "visit",
    title: "Visit",
    settings: { responseEdits: true, allowEdit: true },
    pages: [
      {
        id: "p",
        elements: [
          { id: "email", type: "text", title: "Email", pii: true },
          { id: "nick", type: "text", title: "Nickname", ...(nickIsPersonal ? { pii: true } : {}) },
          { id: "colour", type: "single-choice", title: "Colour", pii: true, other: {}, choices: [{ value: "red", label: "Red" }] },
          { id: "tags", type: "multiple-choice", title: "Tags", pii: true, choices: [{ value: "a", label: "A" }, { value: "b", label: "B" }] },
          {
            id: "kids",
            type: "panel",
            repeat: {},
            elements: [
              { id: "kidName", type: "text", title: "Name", pii: true },
              { id: "pet", type: "single-choice", title: "Pet", pii: true, other: {}, choices: [{ value: "cat", label: "Cat" }] },
              { id: "age", type: "number", title: "Age" },
            ],
          },
          { id: "doc", type: "file", title: "Scan", accept: ["application/pdf"], pii: true },
          { id: "note", type: "text", title: "Note" },
        ],
      },
    ],
  }) as unknown as Survey;

/** Every value 0.6 can open in stored answers, opened as 0.6 did: the key itself, and the key id as the additional data. */
const read06 = (v: unknown): unknown => {
  if (typeof v === "string" && v.startsWith("kv:enc:")) {
    const [, , version, id, body] = v.split(":");
    if (version !== "1") throw new Error(`0.6 can't read ${v.slice(0, 12)}`);
    const raw = Buffer.from(body!, "base64");
    const decipher = createDecipheriv("aes-256-gcm", Buffer.from(KEY, "base64"), raw.subarray(0, 12));
    decipher.setAAD(Buffer.from(id!));
    decipher.setAuthTag(raw.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8"));
  }
  if (Array.isArray(v)) return v.map(read06);
  return v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, read06(x)])) : v;
};

describe.each(backends)("an encrypted 0.6 database, upgraded and taken back, on $name", ({ share }) => {
  it.each(["in the database", "in a file store"])("reads and moves everything both ways, with the files %s", { timeout: 60_000 }, async (where) => {
    const fileStore = where === "in a file store" ? memoryFileStore() : undefined;
    const options = (encryption?: DrizzleRepositoryOptions["encryption"]): DrizzleRepositoryOptions => ({ ...(encryption ? { encryption } : {}), ...(fileStore ? { fileStore } : {}) });
    // Without a key (what the database holds), 0.6, this version, and this version once the first format is refused.
    const [plain, old, now, strict] = (await share([options(), options({ ...keys, format: 1 }), options(keys), options({ ...keys, readV1: false })])) as [DrizzleRepository, DrizzleRepository, DrizzleRepository, DrizzleRepository];

    // ── What 0.6 leaves behind ──
    await old.createSurvey(survey(true));
    const file = await old.saveFile({ surveyId: "visit", questionId: "doc", name: "scan.pdf", type: "application/pdf", size: PDF.length }, PDF);
    const full = {
      email: "ana@example.com",
      nick: "Annie",
      colour: "_other",
      "colour.other": "Teal",
      tags: ["a", "b"],
      kids: [
        { kidName: "Boris", pet: "_other", "pet.other": "Newt", age: 4 },
        { kidName: "Vera", pet: "cat", age: 7 },
      ],
      doc: [{ name: "scan.pdf", type: "application/pdf", size: PDF.length, url: `/surveys/visit/files/${file.id}` }],
      note: "ground floor",
    } as never as Record<string, never>;
    const done = await old.saveResponse("visit", { answers: full });
    const edited = await old.saveResponse("visit", { answers: { email: "bob@example.com", kids: [{ kidName: "Carl" }] } as never });
    await old.editAnswers("visit", edited.id, { email: "bobby@example.com", kids: [{ kidName: "Carl" }, { kidName: "Dora" }] } as never, "u", "typo");
    const draft = await old.savePartialResponse("visit", { answers: { email: "cy@example.com" } as never, status: "partial" }, "h");
    await old.updateResponse("visit", draft.id, { answers: { email: "cy@example.com", kids: [{ kidName: "Eve" }] } as never, status: "partial" }, { onlyIfPartial: true });
    const hook = await old.createWebhook({ surveyId: "visit", url: "https://x.test/h", events: ["response.completed"], secret: "whsec" });
    await old.createDelivery({ webhookId: hook.id, event: "response.completed", payload: "{}" });
    await old.createList("visit", { id: "l1", name: "L", createdAt: at }, [{ email: "a@x.test", name: "Ann", phone: "+359881234567" }, { email: "b@x.test" }]);
    const owner = (await old.createFirstOwner({ email: "boss@x.test", name: "Boss", passwordHash: "h1" }, at))!;
    const factor = { secret: "ABCDEFGHIJKLMNOP", step: 5, recovery: ["h-a"] };
    await old.setTwoFactor(owner.id, factor);
    // The survey stops marking the nickname: what was sealed stays sealed, and must still open.
    await old.saveSurvey(survey(false));

    const secrets = ["ana@example.com", "Annie", "Teal", "Newt", "Boris", "Vera", "Dora", "bob@example.com", "bobby@example.com", "cy@example.com", "whsec", "a@x.test", "359881234567"];
    // Looked for outside the ciphertexts only: random base64 now and then spells a short one.
    const unsealed = (text: string) => text.replace(/(kv:enc:\d:)[\w+/=:.-]+/g, "$1");
    /** All the text the database holds in the columns that are sealed. */
    const stored = async () =>
      JSON.stringify([await plain.listResponses("visit"), await plain.listRevisions("visit", edited.id), await plain.listWebhooks("visit"), await plain.invitable("visit", "l1", "email"), await rawOf(plain).cell("users", "totp", owner.id)]);
    const magic = async () => Buffer.from((await plain.loadFile("visit", file.id))!.data.subarray(0, 4)).toString();
    const read = async (repo: DrizzleRepository) => ({
      full: (await repo.loadResponse("visit", done.id))!.response.answers,
      listed: (await repo.listResponsesPage("visit", { limit: 10, offset: 0, status: "all" })).map((r) => (r.answers as Record<string, unknown>).email).sort(),
      edited: (await repo.loadResponse("visit", edited.id))!.response.answers,
      draft: (await repo.loadResponse("visit", draft.id))!.response.answers,
      revisions: (await repo.listRevisions("visit", edited.id)).map((v) => [v.before, v.after]),
      original: (await repo.originalAnswers("visit")).get(edited.id),
      file: [...(await repo.loadFile("visit", file.id))!.data],
      hook: (await repo.listWebhooks("visit"))[0]!.secret,
      delivery: (await repo.dueDeliveries("2999-01-01T00:00:00.000Z", 5))[0]!.secret,
      people: (await repo.invitable("visit", "l1", "email")).map((p) => [p.email, p.phone, p.name]).sort(),
      factor: (await repo.localCredentials("boss@x.test"))!.twoFactor,
    });
    const before = { email: "bob@example.com", kids: [{ kidName: "Carl" }] };
    const after = { email: "bobby@example.com", kids: [{ kidName: "Carl" }, { kidName: "Dora" }] };
    const expected = {
      full,
      listed: ["ana@example.com", "bobby@example.com", "cy@example.com"],
      edited: after,
      draft: { email: "cy@example.com", kids: [{ kidName: "Eve" }] },
      revisions: [[before, after]],
      original: before,
      file: [...PDF],
      hook: "whsec",
      delivery: "whsec",
      people: [["a@x.test", "+359881234567", "Ann"], ["b@x.test", null, null]],
      factor,
    };
    let text = await stored();
    for (const secret of secrets) expect(unsealed(text)).not.toContain(secret);
    expect(text).toContain("kv:enc:1:k1:");
    expect(text).not.toContain("kv:enc:2:");
    expect(await magic()).toBe("KVE1");

    // ── The new version starts: everything opens, nothing has moved, and a draft is finished in the new format ──
    expect(await read(old)).toEqual(expected);
    expect(await read(now)).toEqual(expected);
    expect(await stored()).toBe(text);
    await expect(strict.loadResponse("visit", done.id)).rejects.toThrow("reencrypt");
    await expect(strict.loadFile("visit", file.id)).rejects.toThrow("reencrypt");
    await now.updateResponse("visit", draft.id, { answers: { email: "cy@example.com", kids: [{ kidName: "Eve" }] } as never, status: "complete" }, { onlyIfPartial: true, maxResponses: 9 });
    expect(await read(now)).toEqual(expected);

    // ── reencrypt, then the first format is refused ──
    // The finished draft is in the new format already.
    expect(await now.reencrypt()).toEqual({ responses: 2, files: 1, webhooks: 1, contacts: 2, users: 1 });
    text = await stored();
    for (const secret of [...secrets, factor.secret]) expect(unsealed(text)).not.toContain(secret);
    expect(text).toContain("kv:enc:2:k1:");
    expect(text).not.toContain("kv:enc:1:");
    expect(await magic()).toBe("KVE2");
    expect(await read(now)).toEqual(expected);
    expect(await read(strict)).toEqual(expected);
    expect(await now.reencrypt()).toEqual(zeros);
    expect(await strict.reencrypt()).toEqual(zeros);
    expect(await stored()).toBe(text);
    // The nickname is no longer marked, and is sealed all the same: also after the response is corrected.
    await strict.editAnswers("visit", done.id, (a) => ({ ...a, note: "first floor" }), "u", null);
    expect((await strict.loadResponse("visit", done.id))!.response.answers).toEqual({ ...full, note: "first floor" });
    expect(unsealed(await stored())).not.toContain("Annie");
    await strict.editAnswers("visit", done.id, (a) => ({ ...a, note: "ground floor" }), "u", null);

    // ── The way back: `format: 1`, and what is left is what 0.6 reads ──
    expect(await old.reencrypt()).toEqual({ responses: 3, files: 1, webhooks: 1, contacts: 2, users: 1 });
    text = await stored();
    expect(text).not.toContain("kv:enc:2:");
    for (const secret of secrets) expect(unsealed(text)).not.toContain(secret);
    expect(await magic()).toBe("KVE1");
    expect(read06((await plain.loadResponse("visit", done.id))!.response.answers)).toEqual(full);
    expect(read06((await plain.listRevisions("visit", edited.id)).map((v) => [v.before, v.after]))).toEqual([[before, after]]);
    expect(read06((await plain.listWebhooks("visit"))[0]!.secret)).toBe("whsec");
    // 0.6 takes a sealed second factor for none, and would ask for the password only: it is in the clear again.
    expect(JSON.parse((await rawOf(plain).cell("users", "totp", owner.id))!)).toEqual(factor);
    expect(await read(old)).toEqual(expected);
    expect(await old.reencrypt()).toEqual(zeros);

    // ── And forward again ──
    expect(await now.reencrypt()).toEqual({ responses: 3, files: 1, webhooks: 1, contacts: 2, users: 1 });
    expect(await read(strict)).toEqual(expected);
  });

  it("stays readable when a run stops half way, and the next run finishes it", { timeout: 60_000 }, async () => {
    const [plain, old, now, strict] = (await share([{}, { encryption: { ...keys, format: 1 } }, { encryption: keys }, { encryption: { ...keys, readV1: false } }])) as [DrizzleRepository, DrizzleRepository, DrizzleRepository, DrizzleRepository];
    await old.createSurvey(survey(true));
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) ids.push((await old.saveResponse("visit", { answers: { email: `p${i}@example.com`, kids: [{ kidName: `Kid ${i}` }] } as never })).id);
    const loadSurvey = now.loadSurvey.bind(now);
    let calls = 0;
    now.loadSurvey = async (id) => {
      if (++calls > 3) throw new Error("the server stopped");
      return loadSurvey(id);
    };
    await expect(now.reencrypt()).rejects.toThrow("the server stopped");
    now.loadSurvey = loadSurvey;
    const text = JSON.stringify(await plain.listResponses("visit"));
    expect(text).toContain("kv:enc:1:");
    expect(text).toContain("kv:enc:2:");
    const read = async (repo: DrizzleRepository) => Object.fromEntries((await repo.listResponses("visit")).map((r) => [r.id, r.answers]));
    const expected = Object.fromEntries(ids.map((id, i) => [id, { email: `p${i}@example.com`, kids: [{ kidName: `Kid ${i}` }] }]));
    expect(await read(now)).toEqual(expected);
    expect(await now.reencrypt()).toEqual({ ...zeros, responses: 3 });
    expect(await read(strict)).toEqual(expected);
  });
});
