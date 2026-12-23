/**
 * A key of its own for each use of a secret (M93), so that no two uses ever share a key: what is signed for one can't
 * pass for another, whatever its message looks like. `KVESTO_SECRET` (or `sessionSecret`, `signingSecret`,
 * `respondentSecret`) is not used as a key any more; each purpose gets
 *
 *     HKDF-SHA256(ikm = UTF-8 of the secret, salt = "kvesto/keys/1", info = the purpose, 32 bytes)
 *
 * The purposes are fixed for good: changing one (or the salt) changes every value made with it. HKDF does not stretch a
 * weak secret, so the secret itself must still be long and random.
 */
import { hkdfSync } from "node:crypto";

export const KEY_PURPOSES = ["session", "oidc-flow", "two-factor-enrollment", "start-token", "file-link", "respondent", "held-answer"] as const;
export type KeyPurpose = (typeof KEY_PURPOSES)[number];

const SALT = "kvesto/keys/1";
// Derived once per secret and purpose (an app has a handful); kept small in case something makes many secrets.
const derived = new Map<string, Buffer>();

/** The key for `purpose`, derived from `secret`. */
export function purposeKey(secret: string, purpose: KeyPurpose): Buffer {
  if (!KEY_PURPOSES.includes(purpose)) throw new Error(`Unknown key purpose "${purpose}"`);
  const id = `${purpose}\0${secret}`;
  let key = derived.get(id);
  if (!key) {
    if (derived.size >= 256) derived.clear();
    key = Buffer.from(hkdfSync("sha256", Buffer.from(secret, "utf8"), SALT, purpose, 32));
    derived.set(id, key);
  }
  return key;
}
