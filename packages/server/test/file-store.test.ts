import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, createSqliteDb, drizzleRepository, memoryFileStore, openAccess, s3FileStore, signV4, type FileStore } from "../src/index.js";

afterEach(() => vi.useRealTimers());

describe("Signature Version 4", () => {
  // The GET Object example in AWS's documentation ("Authenticating requests: using the Authorization header").
  it("matches AWS's published example", () => {
    const headers = signV4({
      method: "GET",
      url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
      headers: { range: "bytes=0-9" },
      payloadHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      region: "us-east-1",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      date: new Date("2013-05-24T00:00:00Z"),
    });
    expect(headers.authorization).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, " +
        "SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, " +
        "Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    );
  });
});

describe("s3FileStore", () => {
  /** A bucket in memory behind a fetch. */
  function bucket() {
    const objects = new Map<string, { body: Uint8Array; type: string | null }>();
    const seen: { method: string; url: string; authorization: string | null }[] = [];
    const fetch = vi.fn(async (input: URL | string, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      const headers = new Headers(init?.headers);
      seen.push({ method, url: url.href, authorization: headers.get("authorization") });
      const key = decodeURIComponent(url.pathname);
      if (method === "PUT") {
        objects.set(key, { body: new Uint8Array(init!.body as Uint8Array), type: headers.get("content-type") });
        return new Response(null, { status: 200 });
      }
      if (method === "POST" && url.searchParams.has("delete")) {
        for (const m of new TextDecoder().decode(init!.body as Uint8Array).matchAll(/<Key>([^<]*)<\/Key>/g)) objects.delete(`/${m[1]}`);
        return new Response("<DeleteResult/>", { status: 200 });
      }
      if (method === "DELETE") {
        objects.delete(key);
        return new Response(null, { status: 204 });
      }
      const found = objects.get(key);
      return found ? new Response(found.body as Uint8Array<ArrayBuffer>) : new Response("<Error/>", { status: 404 });
    });
    return { objects, seen, fetch: fetch as unknown as typeof globalThis.fetch };
  }
  const credentials = { bucket: "surveys", region: "eu-west-1", accessKeyId: "AKID", secretAccessKey: "secret" };

  it("saves, reads and deletes objects with signed requests", async () => {
    const b = bucket();
    const store = s3FileStore({ ...credentials, prefix: "kvesto/", fetch: b.fetch });
    await store.put("up/a b.png", new Uint8Array([1, 2, 3]), "image/png");
    expect(b.seen[0]!.url).toBe("https://surveys.s3.eu-west-1.amazonaws.com/kvesto/up/a%20b.png".replace("s3.eu-west-1", "s3.eu-west-1"));
    expect(b.seen[0]!.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKID\/\d{8}\/eu-west-1\/s3\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
    expect([...(await store.get("up/a b.png"))!]).toEqual([1, 2, 3]);
    expect(await store.get("up/none.png")).toBeNull();
    await store.delete(["up/a b.png", "up/none.png"]);
    expect(await store.get("up/a b.png")).toBeNull();
  });

  it("uses the bucket in the path for another service, and reports failures", async () => {
    const b = bucket();
    const store = s3FileStore({ ...credentials, endpoint: "http://minio.test:9000", fetch: b.fetch });
    await store.put("k", new Uint8Array([9]), "application/octet-stream");
    expect(b.seen[0]!.url).toBe("http://minio.test:9000/surveys/k");
    const broken = s3FileStore({ ...credentials, fetch: (async () => new Response("denied", { status: 403 })) as unknown as typeof globalThis.fetch });
    await expect(broken.put("k", new Uint8Array(1), "x/y")).rejects.toThrow("HTTP 403");
    await expect(broken.get("k")).rejects.toThrow("HTTP 403");
  });
});

describe("s3FileStore limits (M93)", () => {
  const credentials = { bucket: "surveys", region: "eu-west-1", accessKeyId: "AKID", secretAccessKey: "secret" };
  const keys = (n: number) => Array.from({ length: n }, (_, i) => `up/f${i}.bin`);

  it("deletes with DeleteObjects in batches of 1,000", async () => {
    const calls: { method: string; url: string; body: string; md5: string | null }[] = [];
    const fetch = (async (input: URL | string, init?: RequestInit) => {
      calls.push({ method: init!.method!, url: String(input), body: new TextDecoder().decode(init!.body as Uint8Array), md5: new Headers(init!.headers).get("content-md5") });
      return new Response("<DeleteResult></DeleteResult>", { status: 200 });
    }) as unknown as typeof globalThis.fetch;
    const store = s3FileStore({ ...credentials, prefix: "kvesto/", fetch });
    await store.delete(keys(2500));
    expect(calls.map((c) => c.method)).toEqual(["POST", "POST", "POST"]);
    expect(calls.every((c) => new URL(c.url).searchParams.has("delete") && c.md5)).toBe(true);
    expect(calls.map((c) => (c.body.match(/<Object>/g) ?? []).length)).toEqual([1000, 1000, 500]);
    expect(calls[0]!.body).toContain("<Key>kvesto/up/f0.bin</Key>");
    await store.delete([]);
    expect(calls).toHaveLength(3);
  });

  it("escapes keys and reports per-key errors of a batch", async () => {
    let body = "";
    const ok = (async (_u: URL | string, init?: RequestInit) => {
      body = new TextDecoder().decode(init!.body as Uint8Array);
      return new Response("<DeleteResult></DeleteResult>");
    }) as unknown as typeof globalThis.fetch;
    await s3FileStore({ ...credentials, fetch: ok }).delete(["a&b<c>.png"]);
    expect(body).toContain("<Key>a&amp;b&lt;c&gt;.png</Key>");
    const partial = (async () =>
      new Response("<DeleteResult><Error><Key>k</Key><Code>AccessDenied</Code></Error></DeleteResult>")) as unknown as typeof globalThis.fetch;
    await expect(s3FileStore({ ...credentials, fetch: partial }).delete(["k"])).rejects.toThrow("AccessDenied");
    const missing = (async () =>
      new Response("<DeleteResult><Error><Key>k</Key><Code>NoSuchKey</Code></Error></DeleteResult>")) as unknown as typeof globalThis.fetch;
    await expect(s3FileStore({ ...credentials, fetch: missing }).delete(["k"])).resolves.toBeUndefined();
  });

  it("aborts a request that hangs, after the time limit", async () => {
    const seenSignals: (AbortSignal | undefined)[] = [];
    const hang = ((_u: URL | string, init?: RequestInit) => {
      seenSignals.push(init?.signal ?? undefined);
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
      });
    }) as unknown as typeof globalThis.fetch;
    const store = s3FileStore({ ...credentials, timeoutMs: 20, fetch: hang });
    await expect(store.get("k")).rejects.toThrow();
    await expect(store.put("k", new Uint8Array(1), "x/y")).rejects.toThrow();
    await expect(store.delete(["k"])).rejects.toThrow();
    expect(seenSignals.every((s) => s?.aborted)).toBe(true);
  });

  it("puts a time limit on every request by default", async () => {
    let signal: AbortSignal | null | undefined;
    const fetch = (async (_u: URL | string, init?: RequestInit) => {
      signal = init?.signal;
      return new Response(null, { status: 404 });
    }) as unknown as typeof globalThis.fetch;
    await s3FileStore({ ...credentials, fetch }).get("k");
    expect(signal).toBeInstanceOf(AbortSignal);
  });
});

describe("files in a file store", () => {
  const survey = { schemaVersion: 1, id: "up", title: "Uploads", pages: [{ id: "p", elements: [{ id: "doc", type: "file", title: "Doc", maxFiles: 3 }] }] };
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new TextEncoder().encode("SECRET-BYTES")]);

  function setup(store: FileStore, encryption?: { keys: Record<string, string>; current: string; format?: 1 | 2 }) {
    const db = createSqliteDb(":memory:");
    const repository = drizzleRepository(db, { fileStore: store, ...(encryption ? { encryption } : {}) });
    const app = createApp({ repository, authorize: openAccess, uploads: { orphanAfterSeconds: 3600 } });
    const json = (method: string, path: string, body?: unknown) =>
      app.request(`http://kvesto.test${path}`, { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), headers: { "content-type": "application/json" } });
    const upload = async () => {
      const form = new FormData();
      form.set("questionId", "doc");
      form.set("file", new File([PNG], "id.png", { type: "image/png" }));
      const answer = (await (await app.request("http://kvesto.test/surveys/up/files", { method: "POST", body: form })).json()) as { url: string };
      return { ...answer, id: answer.url.split("/").at(-1)! };
    };
    return { db, repository, app, json, upload };
  }

  it("keeps the bytes in the store and serves them from there", async () => {
    const store = memoryFileStore();
    const s = setup(store);
    await s.json("POST", "/surveys", survey);
    const file = await s.upload();
    expect([...store.objects.keys()]).toEqual([`up/${file.id}`]);
    expect(s.db.$client.prepare("select length(data) as n from files").get()).toEqual({ n: 0 });
    const res = await s.app.request(file.url);
    expect(res.status).toBe(200);
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([...PNG]);
    // The size still counts towards the survey's quota.
    expect(await s.repository.fileBytes("up")).toBe(PNG.length);
  });

  it("sends the store sealed bytes when encryption is on", async () => {
    const store = memoryFileStore();
    const s = setup(store, { keys: { k1: randomBytes(32).toString("base64") }, current: "k1" });
    await s.json("POST", "/surveys", survey);
    const file = await s.upload();
    expect(Buffer.from(store.objects.get(`up/${file.id}`)!).toString("latin1")).not.toContain("SECRET-BYTES");
    expect([...new Uint8Array(await (await s.app.request(file.url)).arrayBuffer())]).toEqual([...PNG]);
  });

  it("deletes the stored bytes with the survey, with deleted files and with orphans", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const store = memoryFileStore();
    const s = setup(store);
    await s.json("POST", "/surveys", survey);
    const kept = await s.upload();
    const orphan = await s.upload();
    const dropped = await s.upload();
    await s.json("POST", "/surveys/up/responses", { answers: { doc: [{ name: "id.png", type: "image/png", size: PNG.length, url: kept.url }] } });
    expect(store.objects.size).toBe(3);
    expect(await s.repository.deleteFiles("up", [dropped.id])).toBe(1);
    expect(store.objects.has(`up/${dropped.id}`)).toBe(false);
    vi.setSystemTime(Date.now() + 2 * 3600_000);
    expect(await s.app.uploads.sweep()).toBe(1);
    expect(store.objects.has(`up/${orphan.id}`)).toBe(false);
    expect([...store.objects.keys()]).toEqual([`up/${kept.id}`]);
    expect((await s.json("DELETE", "/surveys/up")).status).toBe(204);
    expect(store.objects.size).toBe(0);
  });

  it("does not save the file's row when the store refuses it, and serves files from before the store was set", async () => {
    const db = createSqliteDb(":memory:");
    const plain = drizzleRepository(db);
    const app = createApp({ repository: plain, authorize: openAccess });
    await app.request("http://kvesto.test/surveys", { method: "POST", body: JSON.stringify(survey), headers: { "content-type": "application/json" } });
    const form = new FormData();
    form.set("questionId", "doc");
    form.set("file", new File([PNG], "old.png", { type: "image/png" }));
    const old = (await (await app.request("http://kvesto.test/surveys/up/files", { method: "POST", body: form })).json()) as { url: string };
    const oldId = old.url.split("/").at(-1)!;

    const refusing: FileStore = { put: async () => Promise.reject(new Error("bucket down")), get: async () => null, delete: async () => {} };
    const repo = drizzleRepository(db, { fileStore: refusing });
    expect([...(await repo.loadFile("up", oldId))!.data]).toEqual([...PNG]); // still in the database
    await expect(repo.saveFile({ surveyId: "up", questionId: "doc", name: "n.png", type: "image/png", size: 3 }, new Uint8Array([1, 2, 3]))).rejects.toThrow("bucket down");
    expect(db.$client.prepare("select count(*) as n from files").get()).toEqual({ n: 1 });
  });

  it("re-encrypts files in the store", async () => {
    const store = memoryFileStore();
    const first = { k1: randomBytes(32).toString("base64") };
    const both = { ...first, k2: randomBytes(32).toString("base64") };
    const a = setup(store, { keys: first, current: "k1" });
    await a.json("POST", "/surveys", survey);
    const file = await a.upload();
    const before = Buffer.from(store.objects.get(`up/${file.id}`)!).toString("latin1");
    const b = drizzleRepository(a.db, { fileStore: store, encryption: { keys: both, current: "k2" } });
    expect((await b.reencrypt()).files).toBe(1);
    expect(Buffer.from(store.objects.get(`up/${file.id}`)!).toString("latin1")).not.toBe(before);
    expect([...(await b.loadFile("up", file.id))!.data]).toEqual([...PNG]);
  });

  it("ties a file in the store to its id, and moves one of the first format to the second (M93)", async () => {
    const store = memoryFileStore();
    const keys = { k1: randomBytes(32).toString("base64") };
    const magic = (id: string) => Buffer.from(store.objects.get(`up/${id}`)!.subarray(0, 4)).toString();
    const old = setup(store, { keys, current: "k1", format: 1 });
    await old.json("POST", "/surveys", survey);
    const first = await old.upload();
    expect(magic(first.id)).toBe("KVE1");
    // The new release reads it, writes the second format, and `reencrypt` moves the old file.
    const now = drizzleRepository(old.db, { fileStore: store, encryption: { keys, current: "k1" } });
    expect([...(await now.loadFile("up", first.id))!.data]).toEqual([...PNG]);
    const second = await now.saveFile({ surveyId: "up", questionId: "doc", name: "b.png", type: "image/png", size: PNG.length }, PNG);
    expect(magic(second.id)).toBe("KVE2");
    expect((await now.reencrypt()).files).toBe(1);
    expect(magic(first.id)).toBe("KVE2");
    expect((await now.reencrypt()).files).toBe(0);
    for (const id of [first.id, second.id]) expect([...(await now.loadFile("up", id))!.data]).toEqual([...PNG]);
    // One file's object put under another file's key does not open there.
    store.objects.set(`up/${second.id}`, store.objects.get(`up/${first.id}`)!);
    await expect(now.loadFile("up", second.id)).rejects.toThrow();
    expect([...(await now.loadFile("up", first.id))!.data]).toEqual([...PNG]);
  });

  it("skips a file the store no longer has while re-encrypting, and counts it", async () => {
    const store = memoryFileStore();
    const first = { k1: randomBytes(32).toString("base64") };
    const both = { ...first, k2: randomBytes(32).toString("base64") };
    const a = setup(store, { keys: first, current: "k1" });
    await a.json("POST", "/surveys", survey);
    await a.upload();
    const gone: FileStore = { ...store, get: async () => Promise.reject(Object.assign(new Error("no such key"), { code: "NoSuchKey" })) };
    const b = drizzleRepository(a.db, { fileStore: gone, encryption: { keys: both, current: "k2" } });
    expect(await b.reencrypt()).toEqual({ responses: 0, files: 0, webhooks: 0, contacts: 0, users: 0, skippedFiles: 1 });
  });

  it("does not bring back a file that is deleted while `reencrypt` has its bytes (M93)", async () => {
    const store = memoryFileStore();
    const keys = { k1: randomBytes(32).toString("base64") };
    const old = setup(store, { keys, current: "k1", format: 1 });
    await old.json("POST", "/surveys", survey);
    const file = await old.upload();
    const slow: FileStore = {
      ...store,
      async get(key) {
        const bytes = await store.get(key);
        await old.repository.deleteFiles("up", [file.id]);
        return bytes;
      },
    };
    const now = drizzleRepository(old.db, { fileStore: slow, encryption: { keys, current: "k1" } });
    expect(await now.reencrypt()).toEqual({ responses: 0, files: 0, webhooks: 0, contacts: 0, users: 0, skippedFiles: 1 });
    expect([...store.objects.keys()]).toEqual([]);
  });

  it("leaves a file alone when `reencrypt` runs without the store its bytes are in (M93)", async () => {
    const store = memoryFileStore();
    const keys = { k1: randomBytes(32).toString("base64") };
    const s = setup(store, { keys, current: "k1" });
    await s.json("POST", "/surveys", survey);
    const file = await s.upload();
    // As with KVESTO_S3_BUCKET missing from the environment of the run.
    const without = drizzleRepository(s.db, { encryption: { keys, current: "k1" } });
    expect(await without.reencrypt()).toEqual({ responses: 0, files: 0, webhooks: 0, contacts: 0, users: 0, skippedFiles: 1 });
    expect([...(await s.repository.loadFile("up", file.id))!.data]).toEqual([...PNG]);
  });
});
