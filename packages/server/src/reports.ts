/** Shared reports (M61): the token that opens one report and nothing else. Only its hash is stored. */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

const hash = (secret: string) => createHash("sha256").update(secret).digest("hex");
const REPORT_TOKEN = /^kvr_([A-Za-z0-9]{16})_([A-Za-z0-9_-]{43})$/;

/** A report id and its token (`kvr_<id>_<secret>`, shown once) with the hash to store. */
export function newReportToken(): { id: string; token: string; hash: string } {
  const id = randomBytes(12).toString("base64url").replace(/[-_]/g, "x").slice(0, 16);
  const secret = randomBytes(32).toString("base64url");
  return { id, token: `kvr_${id}_${secret}`, hash: hash(secret) };
}

/** The id inside a report token and a check of the rest against the stored hash, in constant time. */
export function parseReportToken(token: string): { id: string; matches(storedHash: string): boolean } | null {
  const parts = REPORT_TOKEN.exec(token);
  if (!parts) return null;
  const given = Buffer.from(hash(parts[2]!));
  return { id: parts[1]!, matches: (stored) => stored.length === given.length && timingSafeEqual(Buffer.from(stored), given) };
}
