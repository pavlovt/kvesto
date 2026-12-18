/**
 * A second factor for local accounts: time-based one-time codes (RFC 6238: HMAC-SHA1, 6 digits, 30 seconds) that any
 * authenticator app makes, and single-use recovery codes for a lost phone. Nothing here touches the database.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const STEP_SECONDS = 30;

export function base32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function fromBase32(text: string): Buffer {
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of text.replace(/[\s=-]/g, "").toUpperCase()) {
    const at = ALPHABET.indexOf(ch);
    if (at < 0) throw new Error("Not a base32 secret");
    value = (value << 5) | at;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** A new secret: 160 bits, as the base32 text an authenticator app takes. */
export const newTotpSecret = () => base32(randomBytes(20));

/** The code for one 30-second step (`HOTP`, RFC 4226, with the step as the counter). */
export function totpCode(secret: string, step: number, digits = 6): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hmac = createHmac("sha1", fromBase32(secret)).update(counter).digest();
  const offset = hmac[hmac.length - 1]! & 15;
  const binary = ((hmac[offset]! & 0x7f) << 24) | (hmac[offset + 1]! << 16) | (hmac[offset + 2]! << 8) | hmac[offset + 3]!;
  return String(binary % 10 ** digits).padStart(digits, "0");
}

export const totpStep = (nowMs: number) => Math.floor(nowMs / 1000 / STEP_SECONDS);

/**
 * The step a code was made for, when it is the current step or one either side (a slow clock), and later than
 * `afterStep` (a code is good once); otherwise null.
 */
export function checkTotp(secret: string, code: string, nowMs: number, afterStep = 0): number | null {
  const given = code.replace(/\s/g, "");
  if (!/^\d{6}$/.test(given)) return null;
  const now = totpStep(nowMs);
  let found: number | null = null;
  // Every step is tried, so how long it takes does not tell which one was right.
  for (const step of [now - 1, now, now + 1]) {
    const expected = Buffer.from(totpCode(secret, step));
    if (timingSafeEqual(expected, Buffer.from(given)) && step > afterStep) found ??= step;
  }
  return found;
}

/** What an authenticator app scans (or the person types in as the secret). */
export function otpauthUri(secret: string, account: string, issuer: string): string {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${STEP_SECONDS}`;
}

/** Ten codes like `k3f9a-27xqm`: shown once, kept only as hashes, each good once. */
export function newRecoveryCodes(): string[] {
  return Array.from({ length: 10 }, () => {
    const text = base32(randomBytes(7)).toLowerCase().slice(0, 10);
    return `${text.slice(0, 5)}-${text.slice(5)}`;
  });
}

/** The form a recovery code is kept in: case and dashes of what the person typed do not matter. */
export const recoveryHash = (code: string) => createHash("sha256").update(code.toLowerCase().replace(/[\s-]/g, "")).digest("hex");

/** A code that has the shape of a recovery code (so a mistyped 6-digit code is not counted as one). */
export const looksLikeRecoveryCode = (code: string) => /^[a-z2-7]{5}[\s-]?[a-z2-7]{5}$/i.test(code.trim());
