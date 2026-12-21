/**
 * Encryption at rest: answers to `pii` questions, uploaded files, webhook
 * secrets, contacts and local accounts' second factors are stored encrypted with AES-256-GCM. Each value carries the id of the key it
 * was encrypted with, so keys can be rotated: add a new key, make it current,
 * run `reencrypt`, then drop the old one.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mapAnswerPaths, mapAnswersAt, type AnswerFacts } from "@kvesto/core";

export interface EncryptionOptions {
  /** Keys by id: 32 bytes each, as a Buffer or base64. Ids are letters, digits, `-` and `_`. */
  keys: Record<string, Uint8Array | string>;
  /** The id of the key new values are encrypted with. */
  current: string;
}

export interface Encryption {
  current: string;
  /** Encrypt a JSON value as a string `kv:enc:1:<key id>:<base64>`. */
  sealValue(value: unknown): string;
  /** The value back, if `text` is an encrypted value; otherwise `text` itself. */
  openValue(text: unknown): unknown;
  /** The key id of an encrypted value or file, or null when it isn't encrypted. */
  keyOf(data: unknown): string | null;
  sealBytes(bytes: Uint8Array): Uint8Array;
  /** The bytes back; bytes that aren't encrypted (stored before encryption was on) come back as they are. */
  openBytes(bytes: Uint8Array): Uint8Array;
}

/** How every encrypted answer value starts. */
export const SEALED_PREFIX = "kv:enc:1:";
const PREFIX = SEALED_PREFIX;
// Files: "KVE1", a key id length byte, the key id, then iv, tag and ciphertext.
const MAGIC = Buffer.from("KVE1");
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Keys from `KVESTO_ENCRYPTION_KEYS`: `id:base64,id:base64`, the first one current. */
export function encryptionFromEnv(value: string | undefined): EncryptionOptions | undefined {
  const pairs = (value ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  if (!pairs.length) return undefined;
  const keys: Record<string, string> = {};
  for (const pair of pairs) {
    const at = pair.indexOf(":");
    if (at < 1) throw new Error("KVESTO_ENCRYPTION_KEYS must be id:base64 pairs, separated by commas");
    keys[pair.slice(0, at)] = pair.slice(at + 1);
  }
  return { keys, current: pairs[0]!.slice(0, pairs[0]!.indexOf(":")) };
}

export function createEncryption(options: EncryptionOptions): Encryption {
  const keys = new Map<string, Buffer>();
  for (const [id, key] of Object.entries(options.keys)) {
    if (!ID.test(id)) throw new Error(`Encryption key id "${id}" may only use letters, digits, - and _`);
    const bytes = typeof key === "string" ? Buffer.from(key, "base64") : Buffer.from(key);
    if (bytes.length !== 32) throw new Error(`Encryption key "${id}" must be 32 bytes (256 bits)`);
    keys.set(id, bytes);
  }
  const keyFor = (id: string) => {
    const key = keys.get(id);
    if (!key) throw new Error(`No encryption key "${id}": keep old keys until \`reencrypt\` has run`);
    return key;
  };
  if (!keys.has(options.current)) throw new Error(`The current encryption key "${options.current}" is not among the keys`);

  const seal = (plain: Buffer, id: string) => {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", keyFor(id), iv);
    // The key id is authenticated too, so a value can't be passed off as another key's.
    cipher.setAAD(Buffer.from(id));
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
  };
  const open = (sealed: Buffer, id: string) => {
    const decipher = createDecipheriv("aes-256-gcm", keyFor(id), sealed.subarray(0, 12));
    decipher.setAAD(Buffer.from(id));
    decipher.setAuthTag(sealed.subarray(12, 28));
    return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]);
  };

  return {
    current: options.current,
    sealValue(value) {
      return `${PREFIX}${options.current}:${seal(Buffer.from(JSON.stringify(value)), options.current).toString("base64")}`;
    },
    openValue(text) {
      if (typeof text !== "string" || !text.startsWith(PREFIX)) return text;
      const rest = text.slice(PREFIX.length);
      const at = rest.indexOf(":");
      return JSON.parse(open(Buffer.from(rest.slice(at + 1), "base64"), rest.slice(0, at)).toString("utf8"));
    },
    keyOf(data) {
      if (typeof data === "string") return data.startsWith(PREFIX) ? data.slice(PREFIX.length, data.indexOf(":", PREFIX.length)) : null;
      if (data instanceof Uint8Array && Buffer.from(data.subarray(0, 4)).equals(MAGIC)) return Buffer.from(data.subarray(5, 5 + data[4]!)).toString();
      return null;
    },
    sealBytes(bytes) {
      const id = Buffer.from(options.current);
      return new Uint8Array(Buffer.concat([MAGIC, Buffer.from([id.length]), id, seal(Buffer.from(bytes), options.current)]));
    },
    openBytes(bytes) {
      const b = Buffer.from(bytes);
      if (!b.subarray(0, 4).equals(MAGIC)) return bytes;
      const length = b[4]!;
      const id = b.subarray(5, 5 + length).toString();
      return new Uint8Array(open(b.subarray(5 + length), id));
    },
  };
}

/**
 * The answers with `fn` applied to the values of these question ids (also inside repeat items). Where a repeating panel
 * is, and which answers are one question's, comes from the survey (`facts`); what sits under a key the survey does not
 * have stays as it is: guessing there could seal a file's `url` or `name`.
 */
export function mapAnswerValues(answers: Record<string, unknown>, ids: Set<string>, fn: (value: unknown) => unknown, facts: AnswerFacts): Record<string, unknown> {
  return ids.size ? mapAnswersAt(answers, ids, facts, fn, "keep") : answers;
}

/** A text column (a webhook secret, a contact's address or name) as it is stored: sealed when encryption is on. */
export const sealText = <T extends string | null>(enc: Encryption | null, text: T): T => (enc && text !== null ? (enc.sealValue(text) as T) : text);

/** A stored text column opened. Text stored before encryption was on comes back as it is. */
export const openText = <T extends string | null>(enc: Encryption | null, text: T): T => (enc && text !== null ? (enc.openValue(text) as T) : text);

/** For `reencrypt`: the text sealed with the current key, or undefined when it already is (or is null). */
export const resealText = (enc: Encryption, text: string | null): string | undefined =>
  text === null || enc.keyOf(text) === enc.current ? undefined : enc.sealValue(enc.openValue(text));

/** How many rows `reencrypt` reads at a time. */
export const REENCRYPT_PAGE = 500;

/**
 * The answers with every value under an older key moved to the current one, and plaintext values of `pii` questions
 * (stored before encryption, or before the question was marked) sealed; `null` when nothing changes. Values under the
 * current key stay as they are. Text that only looks encrypted is left alone, as when reading.
 */
export function rekeyAnswers(enc: Encryption, answers: Record<string, unknown>, pii: Set<string>, facts: AnswerFacts): Record<string, unknown> | null {
  let changed = false;
  const rekey = (v: unknown, strict: boolean): unknown => {
    if (typeof v === "string") {
      const id = enc.keyOf(v);
      if (id === null || id === enc.current) return v;
      let plain: unknown;
      try {
        plain = enc.openValue(v);
      } catch (e) {
        if (strict) throw e;
        return v;
      }
      changed = true;
      return enc.sealValue(plain);
    }
    if (Array.isArray(v)) return v.map((x) => rekey(x, strict));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, rekey(x, strict || pii.has(k))]));
    return v;
  };
  const out = mapAnswerValues(
    rekey(answers, false) as Record<string, unknown>,
    pii,
    (v) => {
      if (enc.keyOf(v) !== null) return v;
      changed = true;
      return enc.sealValue(v);
    },
    facts,
  );
  return changed ? out : null;
}

/**
 * Every encrypted value in the answers opened, wherever it is (a question may have stopped being `pii`). Under the
 * `pii` question ids a value that can't be opened is an error. Elsewhere it stays as it is: it can be an answer that
 * only looks encrypted, stored before such text was refused.
 */
export function openAnswers(enc: Encryption, answers: Record<string, unknown>, pii: Set<string>): Record<string, unknown> {
  const walk = (v: unknown, strict: boolean): unknown => {
    if (typeof v === "string") {
      try {
        return enc.openValue(v);
      } catch (e) {
        if (strict) throw e;
        return v;
      }
    }
    if (Array.isArray(v)) return v.map((x) => walk(x, strict));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, strict || pii.has(k))]));
    return v;
  };
  return walk(answers, false) as Record<string, unknown>;
}

/**
 * Where the sealed values are in stored answers, as paths (sorted): the object keys from the top joined by `/`, list
 * indexes skipped, so a value sealed in a repeating panel's item is `kids/kidName`, as in a response's record of its
 * personal answers. What was sealed was personal when it was written, and reading erases the trace (`openAnswers`
 * returns plain answers), so this is read from the stored answers.
 */
export function sealedPaths(enc: Encryption, stored: Record<string, unknown> | null | undefined): string[] {
  const found = new Set<string>();
  const walk = (v: unknown, path: string[]) => {
    if (typeof v === "string") {
      if (path.length && enc.keyOf(v) !== null) found.add(path.join("/"));
    } else if (Array.isArray(v)) for (const x of v) walk(x, path);
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, [...path, k]);
  };
  walk(stored, []);
  return [...found].sort();
}

/**
 * The answers with the values at the paths that were sealed in the stored answers they replace sealed again, so a
 * write by a survey that no longer marks them `pii` does not put a sealed value back in the clear. A value that is
 * sealed already stays as it is.
 */
export function keepSealed(enc: Encryption, answers: Record<string, unknown>, stored: Record<string, unknown> | null | undefined): Record<string, unknown> {
  const paths = sealedPaths(enc, stored);
  return paths.length ? (mapAnswerPaths(answers as never, paths, (v) => (enc.keyOf(v) !== null ? v : enc.sealValue(v))) as Record<string, unknown>) : answers;
}
