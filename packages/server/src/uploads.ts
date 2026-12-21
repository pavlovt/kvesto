/**
 * Upload checks: a file's real type from its first bytes, safe file names,
 * and signed, short-lived file URLs.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { purposeKey } from "./keys.js";

const startsWith = (bytes: Uint8Array, sig: number[], at = 0) => sig.every((b, i) => bytes[at + i] === b);
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

/** Binary formats recognised by their first bytes. */
const MAGIC: [string, (b: Uint8Array) => boolean][] = [
  ["image/png", (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
  ["image/jpeg", (b) => startsWith(b, [0xff, 0xd8, 0xff])],
  ["image/gif", (b) => startsWith(b, ascii("GIF87a")) || startsWith(b, ascii("GIF89a"))],
  ["image/webp", (b) => startsWith(b, ascii("RIFF")) && startsWith(b, ascii("WEBP"), 8)],
  ["image/bmp", (b) => startsWith(b, ascii("BM"))],
  ["image/tiff", (b) => startsWith(b, [0x49, 0x49, 0x2a, 0x00]) || startsWith(b, [0x4d, 0x4d, 0x00, 0x2a])],
  ["application/pdf", (b) => startsWith(b, ascii("%PDF-"))],
  ["application/zip", (b) => startsWith(b, [0x50, 0x4b, 0x03, 0x04]) || startsWith(b, [0x50, 0x4b, 0x05, 0x06])],
  ["application/gzip", (b) => startsWith(b, [0x1f, 0x8b])],
  ["audio/wav", (b) => startsWith(b, ascii("RIFF")) && startsWith(b, ascii("WAVE"), 8)],
  ["audio/mpeg", (b) => startsWith(b, ascii("ID3")) || startsWith(b, [0xff, 0xfb])],
  ["video/mp4", (b) => startsWith(b, ascii("ftyp"), 4)],
  // Matroska / WebM, what most browsers record into.
  ["video/webm", (b) => startsWith(b, [0x1a, 0x45, 0xdf, 0xa3])],
  ["audio/ogg", (b) => startsWith(b, ascii("OggS"))],
  ["application/x-msdownload", (b) => startsWith(b, ascii("MZ"))],
  ["application/x-executable", (b) => startsWith(b, [0x7f, 0x45, 0x4c, 0x46])],
];

/**
 * Containers that hold audio, video or both: the bytes show the container, not which of them the file is, so any of
 * these declared types matches (a phone's audio recording is `audio/mp4` in an MP4 container).
 */
const SAME_CONTAINER: Record<string, readonly string[]> = {
  "video/webm": ["video/webm", "audio/webm"],
  "audio/ogg": ["audio/ogg", "video/ogg", "application/ogg"],
  "video/mp4": ["video/mp4", "audio/mp4", "audio/x-m4a", "audio/m4a", "video/quicktime"],
  "audio/wav": ["audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave"],
  "audio/mpeg": ["audio/mpeg", "audio/mp3"],
};

/** Declared types that are zip files inside (Office documents, OpenDocument, EPUB). */
const ZIP_TYPES = /^application\/(zip|x-zip-compressed|epub\+zip|vnd\.openxmlformats-officedocument\..+|vnd\.oasis\.opendocument\..+)$/;
const MARKUP = /<\s*(script|html|svg|iframe|object|embed|!doctype|\?xml|body|meta)\b/i;

/** The type the bytes really are, as far as their start shows: a binary format, markup, plain text, or null. */
export function sniffType(bytes: Uint8Array): string | null {
  for (const [type, test] of MAGIC) if (test(bytes)) return type;
  const head = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, 1024));
  const text = head.replace(/^\uFEFF/, "").trimStart();
  if (/^<\?xml[\s\S]*<svg\b/i.test(text) || /^<svg\b/i.test(text)) return "image/svg+xml";
  if (/^<(!doctype html|html|head|body|script)\b/i.test(text)) return "text/html";
  if (/^<\?xml\b/i.test(text)) return "application/xml";
  // Text: no NUL bytes or other control characters apart from tab and line breaks.
  if (!/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFD]/.test(head)) return "text/plain";
  return null;
}

const TEXT_FAMILY = /^(text\/(plain|csv|markdown|tab-separated-values)|application\/(json|csv))$/;
const MARKUP_TYPES = new Set(["image/svg+xml", "text/html", "application/xml", "text/xml", "application/xhtml+xml"]);

/**
 * Checks an upload's bytes against its declared type. Returns the type to store (the declared one, or the real one
 * when nothing useful was declared) or a reason to refuse it.
 */
export function checkUploadType(declared: string, bytes: Uint8Array): { type: string } | { error: string } {
  const real = sniffType(bytes);
  const claimed = declared.toLowerCase().split(";")[0]!.trim();
  const unknown = claimed === "" || claimed === "application/octet-stream";
  // An image or PDF that also carries markup near its start could be run as a page by a lenient viewer.
  if (real && real !== "text/plain" && !MARKUP_TYPES.has(real)) {
    const head = new TextDecoder("latin1").decode(bytes.subarray(0, 4096));
    if (MARKUP.test(head)) return { error: "The file contains markup it shouldn't (it looks like a polyglot)" };
  }
  if (unknown) return { type: real ?? "application/octet-stream" };
  if (MARKUP_TYPES.has(real ?? "")) {
    return MARKUP_TYPES.has(claimed) ? { type: claimed } : { error: `The file's content doesn't match its type (${claimed})` };
  }
  if (real === "text/plain") {
    return claimed.startsWith("text/") || TEXT_FAMILY.test(claimed) ? { type: claimed } : { error: `The file's content doesn't match its type (${claimed})` };
  }
  if (real === "application/zip" && ZIP_TYPES.test(claimed)) return { type: claimed };
  if (real) {
    return real === claimed || SAME_CONTAINER[real]?.includes(claimed) ? { type: claimed } : { error: `The file's content doesn't match its type (${claimed})` };
  }
  // Unknown bytes: fine for types we can't recognise, not for one we can.
  const recognisable =
    MAGIC.some(([t]) => t === claimed) || Object.values(SAME_CONTAINER).some((types) => types.includes(claimed)) || claimed.startsWith("image/") || claimed === "application/pdf";
  return recognisable ? { error: `The file's content doesn't match its type (${claimed})` } : { type: claimed };
}

const be16 = (b: Uint8Array, at: number) => (b[at]! << 8) | b[at + 1]!;
const le16 = (b: Uint8Array, at: number) => b[at]! | (b[at + 1]! << 8);
const le24 = (b: Uint8Array, at: number) => b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16);
const le32 = (b: Uint8Array, at: number) => (b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16) | (b[at + 3]! << 24)) >>> 0;

/**
 * The pixel size an image's own header gives: PNG, JPEG, GIF, WebP and BMP. Null for anything else, or a file
 * whose header is cut short or doesn't make sense (the type check has already looked at its first bytes).
 */
export function imageSize(bytes: Uint8Array): { width: number; height: number } | null {
  const has = (n: number) => bytes.length >= n;
  const size = (width: number, height: number) => (width > 0 && height > 0 ? { width, height } : null);
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47]) && has(24)) return size(be16(bytes, 16) * 65536 + be16(bytes, 18), be16(bytes, 20) * 65536 + be16(bytes, 22));
  if (startsWith(bytes, ascii("GIF8")) && has(10)) return size(le16(bytes, 6), le16(bytes, 8));
  if (startsWith(bytes, ascii("BM")) && has(26)) return size(le32(bytes, 18), Math.abs(le32(bytes, 22) | 0));
  if (startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8) && has(30)) {
    if (startsWith(bytes, ascii("VP8X"), 12) && has(30)) return size(le24(bytes, 24) + 1, le24(bytes, 27) + 1);
    if (startsWith(bytes, ascii("VP8L"), 12) && bytes[20] === 0x2f) {
      const bits = le32(bytes, 21);
      return size((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    if (startsWith(bytes, ascii("VP8 "), 12) && startsWith(bytes, [0x9d, 0x01, 0x2a], 23)) return size(le16(bytes, 26) & 0x3fff, le16(bytes, 28) & 0x3fff);
    return null;
  }
  if (startsWith(bytes, [0xff, 0xd8])) {
    // Walk the segments to the first "start of frame", which holds the size.
    let at = 2;
    while (at + 9 < bytes.length) {
      if (bytes[at] !== 0xff) return null;
      const marker = bytes[at + 1]!;
      if (marker === 0xff) at++;
      else if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) at += 2;
      else if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return size(be16(bytes, at + 7), be16(bytes, at + 5));
      else at += 2 + be16(bytes, at + 2);
    }
  }
  return null;
}

const be32 = (b: Uint8Array, at: number) => ((b[at]! << 24) | (b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!) >>> 0;
const same = (bytes: Uint8Array, at: number, sig: number[]) => at >= 0 && at + sig.length <= bytes.length && startsWith(bytes, sig, at);

/** An EBML (WebM) variable-length number at `at`: an element id keeps its length marker, a size loses it. */
function vint(b: Uint8Array, at: number, id: boolean): { value: number; length: number; unknown: boolean } | null {
  const first = b[at];
  if (!first) return null;
  const length = Math.clz32(first) - 23;
  if (at + length > b.length) return null;
  let value = id ? first : first & (0xff >> length);
  let ones = (first & (0xff >> length)) === 0xff >> length;
  for (let i = 1; i < length; i++) {
    value = value * 256 + b[at + i]!;
    ones &&= b[at + i] === 0xff;
  }
  return { value, length, unknown: !id && ones };
}

const uint = (b: Uint8Array, at: number, size: number) => {
  let n = 0;
  for (let i = 0; i < size; i++) n = n * 256 + b[at + i]!;
  return n;
};

/** The length of a WebM recording: the segment's stated duration, else the start of its last cluster (a lower bound). */
function webmSeconds(b: Uint8Array): number | null {
  const SEGMENT = 0x18538067, INFO = 0x1549a966, CLUSTER = 0x1f43b675, TIMECODE = 0xe7, SCALE = 0x2ad7b1, DURATION = 0x4489;
  const CLUSTER_BYTES = [0x1f, 0x43, 0xb6, 0x75];
  let scale = 1_000_000;
  let stated: number | null = null;
  let lastCluster: number | null = null;
  // The children of an element, in order: `visit` gets each id with where its data starts and ends.
  const children = (from: number, to: number, visit: (id: number, start: number, end: number) => number | void) => {
    let at = from;
    while (at < to) {
      const id = vint(b, at, true);
      const size = id && vint(b, at + id.length, false);
      if (!id || !size) return;
      const start = at + id.length + size.length;
      const end = size.unknown ? to : Math.min(to, start + size.value);
      at = visit(id.value, start, end) ?? end;
    }
  };
  children(0, b.length, (id, start, end) => {
    if (id !== SEGMENT) return;
    children(start, end, (inner, from, to) => {
      if (inner === INFO) {
        children(from, to, (field, s, e) => {
          if (field === SCALE) scale = uint(b, s, e - s);
          else if (field === DURATION && (e - s === 4 || e - s === 8)) {
            const view = new DataView(b.buffer, b.byteOffset + s, e - s);
            stated = e - s === 4 ? view.getFloat32(0) : view.getFloat64(0);
          }
        });
      } else if (inner === CLUSTER) {
        // The cluster's time is its first child; reading on would run into the next cluster when this one has no size.
        children(from, to, (field, s, e) => {
          if (field === TIMECODE) lastCluster = uint(b, s, e - s);
          return to;
        });
        // A cluster of unknown size runs to the next one.
        if (to === end) {
          for (let i = from; i < to - 3; i++) if (same(b, i, CLUSTER_BYTES)) return i;
          return to;
        }
      }
    });
    return end;
  });
  const ticks = stated ?? lastCluster;
  return ticks === null ? null : (ticks * scale) / 1e9;
}

/** The length of an Ogg recording, from the last page's position and the stream's sample rate (Opus or Vorbis). */
function oggSeconds(b: Uint8Array): number | null {
  const head = b.subarray(0, Math.min(b.length, 400));
  const text = new TextDecoder("latin1").decode(head);
  let rate: number;
  let skip = 0;
  const opus = text.indexOf("OpusHead");
  const vorbis = text.indexOf("\x01vorbis");
  if (opus >= 0) {
    rate = 48_000;
    skip = le16(b, opus + 10);
  } else if (vorbis >= 0) rate = le32(b, vorbis + 12);
  else return null;
  if (!rate) return null;
  for (let at = b.length - 27; at >= 0; at--) {
    if (!same(b, at, ascii("OggS")) || b[at + 4] !== 0) continue;
    // The position is 64 bits, little-endian; -1 means no packet ends on this page.
    const low = le32(b, at + 6);
    const high = le32(b, at + 10);
    if (low === 0xffffffff && high === 0xffffffff) continue;
    return Math.max(0, high * 2 ** 32 + low - skip) / rate;
  }
  return null;
}

/** The length of an MP4 recording, from the movie header. A fragmented file (which most phones write) states none. */
function mp4Seconds(b: Uint8Array): number | null {
  const find = (from: number, to: number, type: string): [number, number] | null => {
    let at = from;
    while (at + 8 <= to) {
      let size = be32(b, at);
      let header = 8;
      if (size === 1 && at + 16 <= to) {
        size = be32(b, at + 8) * 2 ** 32 + be32(b, at + 12);
        header = 16;
      } else if (size === 0) size = to - at;
      if (size < header) return null;
      if (same(b, at + 4, ascii(type))) return [at + header, Math.min(to, at + size)];
      at += size;
    }
    return null;
  };
  const moov = find(0, b.length, "moov");
  const mvhd = moov && find(moov[0], moov[1], "mvhd");
  if (!mvhd) return null;
  const at = mvhd[0];
  const v1 = b[at] === 1;
  if (mvhd[1] - at < (v1 ? 32 : 20)) return null;
  const timescale = be32(b, at + (v1 ? 20 : 12));
  const duration = v1 ? be32(b, at + 24) * 2 ** 32 + be32(b, at + 28) : be32(b, at + 16);
  return timescale && duration && duration < 2 ** 52 && duration !== 0xffffffff ? duration / timescale : null;
}

/** The length of a WAV recording, from its byte rate and the size of its audio. */
function wavSeconds(b: Uint8Array): number | null {
  let byteRate = 0;
  for (let at = 12; at + 8 <= b.length; ) {
    const size = le32(b, at + 4);
    if (same(b, at, ascii("fmt ")) && at + 20 <= b.length) byteRate = le32(b, at + 16);
    if (same(b, at, ascii("data"))) {
      // A recording written as a stream has no final size: the rest of the file is audio.
      const audio = size === 0 || size === 0xffffffff || at + 8 + size > b.length ? b.length - at - 8 : size;
      return byteRate ? audio / byteRate : null;
    }
    at += 8 + size + (size % 2);
  }
  return null;
}

/**
 * How long an audio or video recording runs, in seconds, as its container says: WebM, Ogg, MP4 and WAV. Null when
 * the type is another one or the container doesn't state a length. A WebM from `MediaRecorder` has none in its
 * header, so there it is the start of the last cluster, which is never longer than the recording: a lower bound.
 */
export function mediaDuration(bytes: Uint8Array): number | null {
  const type = sniffType(bytes);
  try {
    const seconds =
      type === "video/webm" ? webmSeconds(bytes) : type === "audio/ogg" ? oggSeconds(bytes) : type === "video/mp4" ? mp4Seconds(bytes) : type === "audio/wav" ? wavSeconds(bytes) : null;
    return seconds !== null && Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
  } catch {
    return null;
  }
}

/** A file name with no path, control characters or bidi overrides, at most 200 characters. */
export function safeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const clean = base
    .normalize("NFC")
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, "")
    .replace(/[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .replace(/\s+/g, " ");
  if (!clean) return "file";
  if (clean.length <= 200) return clean;
  const dot = clean.lastIndexOf(".");
  const ext = dot > 0 && clean.length - dot <= 16 ? clean.slice(dot) : "";
  return clean.slice(0, 200 - ext.length) + ext;
}

const fileSignature = (key: Buffer | string, surveyId: string, fileId: string, expires: number) =>
  createHmac("sha256", key).update(`file\0${surveyId}\0${fileId}\0${expires}`).digest("base64url");

/**
 * `expires` and `signature` query values for a file URL that works until `expires` (seconds since epoch), signed with
 * the file-link key derived from `secret` (M93).
 */
export function signFileUrl(secret: string, surveyId: string, fileId: string, expires: number): string {
  return `expires=${expires}&signature=${fileSignature(purposeKey(secret, "file-link"), surveyId, fileId, expires)}`;
}

/** `legacy` also accepts a link signed with the secret itself, as before M93, until its `expires` (`legacyKeys`). */
export function fileUrlValid(
  secret: string,
  surveyId: string,
  fileId: string,
  expires: string | undefined,
  signature: string | undefined,
  now = Date.now(),
  { legacy = false }: { legacy?: boolean } = {},
): boolean {
  const at = Number(expires);
  if (!Number.isSafeInteger(at) || at * 1000 < now || !signature) return false;
  const given = Buffer.from(signature);
  const signedWith = (key: Buffer | string) => {
    const expected = Buffer.from(fileSignature(key, surveyId, fileId, at));
    return expected.length === given.length && timingSafeEqual(expected, given);
  };
  return signedWith(purposeKey(secret, "file-link")) || (legacy && signedWith(secret));
}
