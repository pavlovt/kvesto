/**
 * Encryption at rest: answers to `pii` questions, uploaded files, webhook
 * secrets, contacts and local accounts' second factors are stored encrypted with AES-256-GCM. Each value carries the id of the key it
 * was encrypted with, so keys can be rotated: add a new key, make it current,
 * run `reencrypt`, then drop the old one.
 *
 * There are two formats (M93). The first (`kv:enc:1:`, files `KVE1`) uses the configured key itself and authenticates
 * only the key id, so a sealed value opens wherever it is put. The second (`kv:enc:2:`, files `KVE2`) also
 * authenticates the place of the value (the survey, the response and the path in the answers; the row and the column
 * of a text; the survey and the id of a file), so a value copied elsewhere no longer opens, and it uses a key derived
 * from the configured one for each kind of value. Both are read; `format` says which one is written, and `readV1`
 * whether the first is still read. `reencrypt` moves everything to the configured format, in either direction.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { mapAnswerPaths, mapAnswersAt, type AnswerFacts } from "@kvesto/core";

export interface EncryptionOptions {
  /** Keys by id: 32 bytes each, as a Buffer or base64. Ids are letters, digits, `-` and `_`. */
  keys: Record<string, Uint8Array | string>;
  /** The id of the key new values are encrypted with. */
  current: string;
  /**
   * The format new values, and `reencrypt`, write: 2 (the default) ties a value to its place; 1 is what versions
   * before 0.7 read (set it, then run `reencrypt`, before going back to one). Those versions do not read a sealed
   * second factor at all, so with 1 `users.totp` is stored as plain text.
   */
  format?: 1 | 2;
  /**
   * Whether values of the first format are still opened (the default). While they are, an old value can be put in
   * place of a new one, so turn it off once `reencrypt` has run. `reencrypt` itself reads them either way.
   */
  readV1?: boolean;
}

/** The kinds of sealed value. Each has its own key in the second format. */
export type SealKind = "answer" | "text" | "file";

/**
 * Where a sealed value lives. The second format authenticates it, so the value opens only there; the first ignores it.
 * Make one with `answersPlace`, `revisionPlace`, `textPlace` or `filePlace`.
 */
export interface SealContext<K extends SealKind = SealKind> {
  readonly kind: K;
  /** The ids and names that lead to the value, outermost first. A list index is a number, a key a string. */
  readonly place: readonly (string | number)[];
}

/** The answers of a response; a value in them is at `placeAt(this, path)`, the path being its keys and indexes. */
export const answersPlace = (surveyId: string, responseId: string): SealContext<"answer"> => ({ kind: "answer", place: [surveyId, responseId, "answers"] });
/** One side of a revision of a response's answers. */
export const revisionPlace = (surveyId: string, responseId: string, revisionId: string, side: "before" | "after"): SealContext<"answer"> => ({ kind: "answer", place: [surveyId, responseId, "revision", revisionId, side] });
/** A text column of a row: a contact's `email`, `phone` or `name`, a webhook's `secret`, a user's `totp`. */
export const textPlace = (table: "contacts" | "webhooks" | "users", id: string, column: string): SealContext<"text"> => ({ kind: "text", place: [table, id, column] });
/** An uploaded file. Not its response: a file is uploaded before its response exists. */
export const filePlace = (surveyId: string, fileId: string): SealContext<"file"> => ({ kind: "file", place: [surveyId, fileId] });
/** A place further in: a value in the answers, by its keys and indexes from their root. */
export const placeAt = <K extends SealKind>(base: SealContext<K>, path: readonly (string | number)[]): SealContext<K> => ({ kind: base.kind, place: [...base.place, ...path] });

export interface Encryption {
  current: string;
  /** The format new values are written in. */
  format: 1 | 2;
  /** Encrypt a JSON value as a string `kv:enc:<format>:<key id>:<base64>`, for its place. */
  sealValue(value: unknown, context: SealContext<"answer" | "text">): string;
  /**
   * The value back, if `text` is an encrypted value; otherwise `text` itself. A value of the second format opens only
   * in the place it was sealed for; one of the first opens anywhere, or not at all with `readV1` off.
   */
  openValue(text: unknown, context: SealContext<"answer" | "text">): unknown;
  /** The key id of an encrypted value or file, or null when it isn't encrypted. */
  keyOf(data: unknown): string | null;
  /** The format of an encrypted value or file, or null when it isn't encrypted. */
  formatOf(data: unknown): 1 | 2 | null;
  sealBytes(bytes: Uint8Array, context: SealContext<"file">): Uint8Array;
  /** The bytes back; bytes that aren't encrypted (stored before encryption was on) come back as they are. */
  openBytes(bytes: Uint8Array, context: SealContext<"file">): Uint8Array;
}

/**
 * How every encrypted value starts, whatever its format. An answer may not start with it (`app.ts`): that also keeps
 * out the formats of later versions.
 */
export const SEALED_PREFIX = "kv:enc:";
const PREFIXES = { 1: `${SEALED_PREFIX}1:`, 2: `${SEALED_PREFIX}2:` } as const;
// Files: the magic, a key id length byte, the key id, then iv, tag and ciphertext.
const MAGICS = { 1: Buffer.from("KVE1"), 2: Buffer.from("KVE2") } as const;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
/** The salt of the keys the second format derives from a configured key, one per kind of value. Fixed for good. */
const SALT_V2 = "kvesto/enc/2";

const stringFormat = (text: string): 1 | 2 | null => (text.startsWith(PREFIXES[2]) ? 2 : text.startsWith(PREFIXES[1]) ? 1 : null);
const bytesFormat = (bytes: Uint8Array): 1 | 2 | null => {
  const magic = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(4, bytes.byteLength));
  return magic.equals(MAGICS[2]) ? 2 : magic.equals(MAGICS[1]) ? 1 : null;
};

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
  const format = options.format ?? 2;
  const readV1 = options.readV1 ?? true;
  if (format !== 1 && format !== 2) throw new Error("The sealed format must be 1 or 2");
  if (format === 1 && !readV1) throw new Error("The sealed format 1 can't be written while it is not read (`readV1`)");

  // The second format never uses a configured key itself: HKDF-SHA256(the key, salt, info = the kind), so the two
  // formats share no key, and files (large, and many blocks each) have their own.
  const derived = new Map<string, Buffer>();
  const keyV2 = (id: string, kind: SealKind) => {
    const name = `${kind}:${id}`;
    let key = derived.get(name);
    if (!key) derived.set(name, (key = Buffer.from(hkdfSync("sha256", keyFor(id), SALT_V2, kind, 32))));
    return key;
  };
  /**
   * What is authenticated with a value. First format: the key id, so a value can't be passed off as another key's.
   * Second: a JSON array of the format, the key id, the kind and the place; an array keeps its parts apart, whatever
   * they hold.
   */
  const aad = (version: 1 | 2, id: string, context: SealContext) => Buffer.from(version === 1 ? id : JSON.stringify([2, id, context.kind, ...context.place]));
  const keyOfVersion = (version: 1 | 2, id: string, context: SealContext) => (version === 1 ? keyFor(id) : keyV2(id, context.kind));

  const seal = (plain: Buffer, context: SealContext) => {
    const id = options.current;
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", keyOfVersion(format, id, context), iv);
    cipher.setAAD(aad(format, id, context));
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
  };
  const open = (sealed: Buffer, version: 1 | 2, id: string, context: SealContext) => {
    if (version === 1 && !readV1) {
      throw new Error("A value in the first sealed format is no longer read (KVESTO_SEALED_V1=off, `readV1: false`): run `kvesto-server reencrypt` with the same keys, or allow the format again");
    }
    // The whole tag or nothing: without the length, Node 22 also takes a tag cut to as little as 4 bytes.
    const decipher = createDecipheriv("aes-256-gcm", keyOfVersion(version, id, context), sealed.subarray(0, 12), { authTagLength: 16 });
    decipher.setAAD(aad(version, id, context));
    decipher.setAuthTag(sealed.subarray(12, 28));
    return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]);
  };

  return {
    current: options.current,
    format,
    sealValue(value, context) {
      return `${PREFIXES[format]}${options.current}:${seal(Buffer.from(JSON.stringify(value)), context).toString("base64")}`;
    },
    openValue(text, context) {
      const version = typeof text === "string" ? stringFormat(text) : null;
      if (version === null) return text;
      const rest = (text as string).slice(PREFIXES[version].length);
      const at = rest.indexOf(":");
      return JSON.parse(open(Buffer.from(rest.slice(at + 1), "base64"), version, rest.slice(0, at), context).toString("utf8"));
    },
    keyOf(data) {
      if (typeof data === "string") {
        const version = stringFormat(data);
        return version === null ? null : data.slice(PREFIXES[version].length, data.indexOf(":", PREFIXES[version].length));
      }
      if (data instanceof Uint8Array && bytesFormat(data) !== null) return Buffer.from(data.subarray(5, 5 + data[4]!)).toString();
      return null;
    },
    formatOf(data) {
      if (typeof data === "string") return stringFormat(data);
      return data instanceof Uint8Array ? bytesFormat(data) : null;
    },
    sealBytes(bytes, context) {
      const id = Buffer.from(options.current);
      return new Uint8Array(Buffer.concat([MAGICS[format], Buffer.from([id.length]), id, seal(Buffer.from(bytes), context)]));
    },
    openBytes(bytes, context) {
      const version = bytesFormat(bytes);
      if (version === null) return bytes;
      const b = Buffer.from(bytes);
      const length = b[4]!;
      const id = b.subarray(5, 5 + length).toString();
      return new Uint8Array(open(b.subarray(5 + length), version, id, context));
    },
  };
}

type Path = readonly (string | number)[];
/** A value waiting for its path: the core's walkers say which values, `settle` says where each one is. */
class Pending {
  constructor(readonly value: unknown) {}
}
/** The tree with every `Pending` replaced by `fn` of its value and its path (keys and list indexes from `path` on). */
const settle = (v: unknown, path: Path, fn: (value: unknown, path: Path) => unknown): unknown => {
  if (v instanceof Pending) return fn(v.value, path);
  if (Array.isArray(v)) return v.map((x, i) => settle(x, [...path, i], fn));
  // `Object.fromEntries` keeps a `__proto__` key as an own property.
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, settle(x, [...path, k], fn)]));
  return v;
};

/**
 * The answers with `fn` applied to the values of these question ids (also inside repeat items). Where a repeating panel
 * is, and which answers are one question's, comes from the survey (`facts`); what sits under a key the survey does not
 * have stays as it is: guessing there could seal a file's `url` or `name`. `fn` also gets the value's path: its keys
 * and list indexes from the root of the answers (`["email"]`, `["kids", 1, "name"]`).
 */
export function mapAnswerValues(answers: Record<string, unknown>, ids: Set<string>, fn: (value: unknown, path: Path) => unknown, facts: AnswerFacts): Record<string, unknown> {
  return ids.size ? (settle(mapAnswersAt(answers, ids, facts, (v) => new Pending(v), "keep"), [], fn) as Record<string, unknown>) : answers;
}

/** The answers as they are stored in `place`: the values of these question ids sealed, each for its own path. */
export const sealAnswers = (enc: Encryption, answers: Record<string, unknown>, ids: Set<string>, facts: AnswerFacts, place: SealContext<"answer">): Record<string, unknown> =>
  mapAnswerValues(answers, ids, (v, path) => enc.sealValue(v, placeAt(place, path)), facts);

/** A text column (a webhook secret, a contact's address or name) as it is stored: sealed when encryption is on. */
export const sealText = <T extends string | null>(enc: Encryption | null, text: T, place: SealContext<"text">): T => (enc && text !== null ? (enc.sealValue(text, place) as T) : text);

/** A stored text column opened. Text stored before encryption was on comes back as it is. */
export const openText = <T extends string | null>(enc: Encryption | null, text: T, place: SealContext<"text">): T => (enc && text !== null ? (enc.openValue(text, place) as T) : text);

/** Whether a sealed value is under the current key and in the configured format: `reencrypt` leaves such a value alone. */
const settled = (enc: Encryption, data: unknown) => enc.keyOf(data) === enc.current && enc.formatOf(data) === enc.format;

/** For `reencrypt`: the text sealed with the current key in the configured format, or undefined when it already is (or is null). */
export const resealText = (enc: Encryption, text: string | null, place: SealContext<"text">): string | undefined =>
  text === null || settled(enc, text) ? undefined : enc.sealValue(enc.openValue(text, place), place);

/** For `reencrypt`: the file's bytes sealed with the current key in the configured format, or undefined when they already are. */
export const resealBytes = (enc: Encryption, bytes: Uint8Array, place: SealContext<"file">): Uint8Array | undefined =>
  settled(enc, bytes) ? undefined : enc.sealBytes(enc.openBytes(bytes, place), place);

/** How many rows `reencrypt` reads at a time. */
export const REENCRYPT_PAGE = 500;

/**
 * The answers with every value under an older key, or in the other format, moved to the current key and the configured
 * format, and plaintext values of `pii` questions (stored before encryption, or before the question was marked) sealed;
 * `null` when nothing changes. Values that are there already stay as they are. Text that only looks encrypted is left
 * alone, as when reading. `place` is where the answers are stored: each value is opened, and sealed again, for its path.
 */
export function rekeyAnswers(enc: Encryption, answers: Record<string, unknown>, pii: Set<string>, facts: AnswerFacts, place: SealContext<"answer">): Record<string, unknown> | null {
  let changed = false;
  const rekey = (v: unknown, strict: boolean, path: Path): unknown => {
    if (typeof v === "string") {
      if (enc.keyOf(v) === null || settled(enc, v)) return v;
      let plain: unknown;
      try {
        plain = enc.openValue(v, placeAt(place, path));
      } catch (e) {
        if (strict) throw e;
        return v;
      }
      changed = true;
      return enc.sealValue(plain, placeAt(place, path));
    }
    if (Array.isArray(v)) return v.map((x, i) => rekey(x, strict, [...path, i]));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, rekey(x, strict || pii.has(k), [...path, k])]));
    return v;
  };
  const out = mapAnswerValues(
    rekey(answers, false, []) as Record<string, unknown>,
    pii,
    (v, path) => {
      if (enc.keyOf(v) !== null) return v;
      changed = true;
      return enc.sealValue(v, placeAt(place, path));
    },
    facts,
  );
  return changed ? out : null;
}

/** How many sealed values in stored answers are not in the configured format: what `reencrypt` could not move. */
export function otherFormatIn(enc: Encryption, stored: unknown): number {
  if (typeof stored === "string") return enc.formatOf(stored) !== null && enc.formatOf(stored) !== enc.format ? 1 : 0;
  if (Array.isArray(stored)) return stored.reduce((n: number, x) => n + otherFormatIn(enc, x), 0);
  if (stored && typeof stored === "object") return Object.values(stored).reduce((n: number, x) => n + otherFormatIn(enc, x), 0);
  return 0;
}

/**
 * Every encrypted value in the answers opened, wherever it is (a question may have stopped being `pii`), each for its
 * path in `place`. Under the `pii` question ids a value that can't be opened is an error: one under a missing key, one
 * of the second format that was sealed for another place, one of the first format when that is no longer read.
 * Elsewhere it stays as it is: it can be an answer that only looks encrypted, stored before such text was refused.
 */
export function openAnswers(enc: Encryption, answers: Record<string, unknown>, pii: Set<string>, place: SealContext<"answer">): Record<string, unknown> {
  const walk = (v: unknown, strict: boolean, path: Path): unknown => {
    if (typeof v === "string") {
      try {
        return enc.openValue(v, placeAt(place, path));
      } catch (e) {
        if (strict) throw e;
        return v;
      }
    }
    if (Array.isArray(v)) return v.map((x, i) => walk(x, strict, [...path, i]));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, strict || pii.has(k), [...path, k])]));
    return v;
  };
  return walk(answers, false, []) as Record<string, unknown>;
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
 * The answers with the values at the paths that were sealed in the stored answers they replace sealed again (for their
 * path in `place`), so a write by a survey that no longer marks them `pii` does not put a sealed value back in the
 * clear. A value that is sealed already stays as it is.
 */
export function keepSealed(enc: Encryption, answers: Record<string, unknown>, stored: Record<string, unknown> | null | undefined, place: SealContext<"answer">): Record<string, unknown> {
  const paths = sealedPaths(enc, stored);
  if (!paths.length) return answers;
  let found = false;
  const marked = mapAnswerPaths(answers as never, paths, (v) => {
    if (enc.keyOf(v) !== null) return v;
    found = true;
    return new Pending(v);
  });
  return found ? (settle(marked, [], (v, path) => enc.sealValue(v, placeAt(place, path))) as Record<string, unknown>) : answers;
}
