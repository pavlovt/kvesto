/**
 * Where uploaded files' bytes live. By default they are rows in the database; with `drizzleRepository(db, {
 * fileStore })` the database keeps only each file's details and the bytes go to a `FileStore`: any S3-compatible
 * service (`s3FileStore`), or your own. Encryption at rest still applies: the store receives sealed bytes.
 */
import { createHash, createHmac } from "node:crypto";

export interface FileStore {
  /** Save the bytes under `key`, replacing what was there. */
  put(key: string, data: Uint8Array, type: string): Promise<void>;
  /** The bytes under `key`, or null when there are none. */
  get(key: string): Promise<Uint8Array | null>;
  /** Delete these keys. Keys that don't exist are not an error. */
  delete(keys: string[]): Promise<void>;
}

/** Whether a store's error means "no such object" (a file deleted meanwhile): `ENOENT`, S3's `NoSuchKey`, HTTP 404. */
export function isNotFound(e: unknown): boolean {
  const x = e as { code?: unknown; name?: unknown; status?: unknown; statusCode?: unknown } | null;
  return !!x && (x.code === "ENOENT" || x.code === "NoSuchKey" || x.name === "NoSuchKey" || x.status === 404 || x.statusCode === 404);
}

/** A store in memory, for tests. */
export function memoryFileStore(): FileStore & { objects: Map<string, Uint8Array> } {
  const objects = new Map<string, Uint8Array>();
  return {
    objects,
    async put(key, data) {
      objects.set(key, new Uint8Array(data));
    },
    async get(key) {
      return objects.get(key) ?? null;
    },
    async delete(keys) {
      for (const k of keys) objects.delete(k);
    },
  };
}

const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string) => createHmac("sha256", key).update(data).digest();

/** RFC 3986 encoding as AWS wants it: everything but letters, digits and `-._~`. */
const encode = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export interface SignInput {
  method: string;
  url: URL;
  /** The headers to send, which are signed too (lower-case names). `host`, `x-amz-date` and `x-amz-content-sha256` are added. */
  headers?: Record<string, string>;
  /** The SHA-256 of the body, in hex. */
  payloadHash: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  /** The time of the request. */
  date?: Date;
  service?: string;
}

/** AWS Signature Version 4 for a request: returns the headers to send, `authorization` among them. */
export function signV4(input: SignInput): Record<string, string> {
  const service = input.service ?? "s3";
  const amzDate = (input.date ?? new Date()).toISOString().replace(/[:-]|\.\d{3}/g, "");
  const day = amzDate.slice(0, 8);
  const headers: Record<string, string> = {
    ...Object.fromEntries(Object.entries(input.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v.trim()])),
    host: input.url.host,
    "x-amz-content-sha256": input.payloadHash,
    "x-amz-date": amzDate,
    ...(input.sessionToken ? { "x-amz-security-token": input.sessionToken } : {}),
  };
  const names = Object.keys(headers).sort();
  const query = [...input.url.searchParams.entries()]
    .map(([k, v]) => [encode(k), encode(v)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  // The path is already encoded, once, the way S3 wants it.
  const canonical = [input.method, input.url.pathname, query, names.map((n) => `${n}:${headers[n]}\n`).join(""), names.join(";"), input.payloadHash].join("\n");
  const scope = `${day}/${input.region}/${service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${input.secretAccessKey}`, day), input.region), service), "aws4_request");
  const signature = createHmac("sha256", key).update(toSign).digest("hex");
  return { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}` };
}

export interface S3Options {
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  /** Another S3-compatible service (MinIO, Cloudflare R2, Backblaze…), e.g. `https://minio.example.com`. Default: AWS. */
  endpoint?: string;
  /** Put the bucket in the path (`endpoint/bucket/key`) instead of the host. Default: true with an `endpoint`, false on AWS. */
  forcePathStyle?: boolean;
  /** A folder inside the bucket, e.g. `kvesto/`. */
  prefix?: string;
  /** The time limit of every request to the bucket, in milliseconds; a request that takes longer is aborted. Default: 30,000. */
  timeoutMs?: number;
  fetch?: typeof fetch;
}

/** What S3 accepts in one `DeleteObjects` call. */
const DELETE_BATCH = 1000;
const xmlEscape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

/** Files in an S3-compatible bucket, signed with Signature Version 4 (no SDK needed). */
export function s3FileStore(options: S3Options): FileStore {
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const pathStyle = options.forcePathStyle ?? options.endpoint !== undefined;
  const base = options.endpoint ? new URL(options.endpoint) : new URL(`https://s3.${options.region}.amazonaws.com`);
  const urlOf = (key: string) => {
    const full = `${options.prefix ?? ""}${key}`;
    const path = full.split("/").map(encode).join("/");
    const url = new URL(base);
    if (pathStyle) {
      url.pathname = `${base.pathname.replace(/\/$/, "")}/${encode(options.bucket)}/${path}`;
    } else {
      url.hostname = `${options.bucket}.${base.hostname}`;
      url.pathname = `${base.pathname.replace(/\/$/, "")}/${path}`;
    }
    return url;
  };
  const timeoutMs = options.timeoutMs ?? 30_000;
  const send = (method: string, url: URL, body?: Uint8Array, headers?: Record<string, string>) => {
    const signed = signV4({
      method,
      url,
      payloadHash: sha256(body ?? ""),
      region: options.region,
      accessKeyId: options.accessKeyId,
      secretAccessKey: options.secretAccessKey,
      ...(options.sessionToken ? { sessionToken: options.sessionToken } : {}),
      ...(headers ? { headers } : {}),
    });
    // `host` is set by fetch itself. The signal also covers reading the body.
    const { host: _host, ...rest } = signed;
    return doFetch(url, { method, headers: rest, signal: AbortSignal.timeout(timeoutMs), ...(body ? { body: body as Uint8Array<ArrayBuffer> } : {}) });
  };
  const request = (method: string, key: string, body?: Uint8Array, type?: string) => send(method, urlOf(key), body, type ? { "content-type": type } : undefined);
  return {
    async put(key, data, type) {
      const res = await request("PUT", key, data, type);
      if (!res.ok) throw new Error(`Saving a file to the bucket failed: HTTP ${res.status}`);
    },
    async get(key) {
      const res = await request("GET", key);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`Reading a file from the bucket failed: HTTP ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    },
    async delete(keys) {
      for (let i = 0; i < keys.length; i += DELETE_BATCH) {
        const objects = keys.slice(i, i + DELETE_BATCH).map((k) => `<Object><Key>${xmlEscape(`${options.prefix ?? ""}${k}`)}</Key></Object>`);
        const body = new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8"?><Delete><Quiet>true</Quiet>${objects.join("")}</Delete>`);
        // The bucket's own URL with `?delete`: the keys (with the prefix) are in the body.
        const url = new URL(base);
        if (pathStyle) url.pathname = `${base.pathname.replace(/\/$/, "")}/${encode(options.bucket)}`;
        else url.hostname = `${options.bucket}.${base.hostname}`;
        url.searchParams.set("delete", "");
        const md5 = createHash("md5").update(body).digest("base64");
        const res = await send("POST", url, body, { "content-type": "application/xml", "content-md5": md5 });
        if (!res.ok) throw new Error(`Deleting files from the bucket failed: HTTP ${res.status}`);
        // A 200 can still carry per-key errors. A key that is already gone is not one.
        const codes = [...(await res.text()).matchAll(/<Error>[\s\S]*?<Code>([^<]*)<\/Code>[\s\S]*?<\/Error>/g)].map((m) => m[1]!).filter((c) => c !== "NoSuchKey");
        if (codes.length) throw new Error(`Deleting files from the bucket failed: ${codes[0]} (${codes.length} of ${objects.length})`);
      }
    },
  };
}
