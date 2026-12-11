/**
 * Passwords and setup codes for local accounts (M85): scrypt from `node:crypto`, stored with its parameters so they
 * can be raised later, and comparisons that take the same time whatever is wrong.
 */
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";

const N = 32768;
const R = 8;
const P = 3;
const KEY_BYTES = 32;
// scrypt needs 128 * N * r bytes (32 MiB here), more than Node's default limit.
const MAXMEM = 64 * 1024 * 1024;

const derive = (password: string, salt: Buffer, N: number, r: number, p: number, length: number) =>
  new Promise<Buffer>((resolve, reject) =>
    // The same password typed on different keyboards can arrive composed or decomposed.
    scrypt(password.normalize("NFKC"), salt, length, { N, r, p, maxmem: MAXMEM }, (error, key) => (error ? reject(error) : resolve(key))),
  );

/** `scrypt$N$r$p$salt$hash`. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, N, R, P, KEY_BYTES);
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

/** Whether the password is the stored one, and whether the hash was made with older parameters. */
export async function verifyPassword(password: string, stored: string): Promise<{ ok: boolean; rehash: boolean }> {
  const [kind, n, r, p, salt = "", hash = ""] = stored.split("$");
  const expected = Buffer.from(hash, "base64url");
  if (kind !== "scrypt" || !expected.length) return { ok: false, rehash: false };
  const given = await derive(password, Buffer.from(salt, "base64url"), Number(n), Number(r), Number(p), expected.length);
  const ok = timingSafeEqual(given, expected);
  return { ok, rehash: ok && (Number(n) !== N || Number(r) !== R || Number(p) !== P) };
}

/** Checked when there is no such account, so that the answer takes as long as for a wrong password. */
export const NO_ACCOUNT_HASH = `scrypt$${N}$${R}$${P}$${"A".repeat(22)}$${"A".repeat(43)}`;

/** A one-time code for the first owner: 100 random bits, as `XXXX-XXXX-XXXX-XXXX-XXXX`. */
export function newSetupCode(): string {
  const alphabet = "ABCDEFGHJKMNPQRSTVWXYZ0123456789"; // 32 characters, without I, L, O and U
  const chars = [...randomBytes(20)].map((b) => alphabet[b & 31]).join("");
  return chars.match(/.{4}/g)!.join("-");
}

/** Compares two secrets without telling how much of them matched. */
export function sameSecret(a: string, b: string): boolean {
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(a), digest(b));
}
