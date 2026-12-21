/**
 * What 0.6 made with the secret used as it is (before the keys per purpose of M93), to build what an upgraded server
 * meets: session cookies, start tokens, signed file links and respondent hashes.
 */
import { createHmac } from "node:crypto";

const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const mac = (secret: string, text: string) => createHmac("sha256", secret).update(text).digest("base64url");

/** A `kvesto_session=…` cookie as 0.6 signed it. */
export function oldSessionCookie(secret: string, session: object): string {
  const body = b64(session);
  return `kvesto_session=${body}.${mac(secret, body)}`;
}

/** A start token (`X-Kvesto-Start`) as 0.6 made it. */
export function oldStartToken(secret: string, surveyId: string, at = Date.now()): string {
  return `${at}.${mac(secret, `start\0${surveyId}\0${at}`)}`;
}

/** The `expires=…&signature=…` of a signed file link as 0.6 made it. */
export function oldFileQuery(secret: string, surveyId: string, fileId: string, expires: number): string {
  return `expires=${expires}&signature=${mac(secret, `file\0${surveyId}\0${fileId}\0${expires}`)}`;
}

/** A respondent hash (`responses.respondent_key`) as 0.6 stored it; kind `respondent`, `browser` or `invite`. */
export function oldRespondentHash(secret: string, surveyId: string, kind: string, value: string): string {
  return createHmac("sha256", secret).update(`${surveyId}\0${kind}\0${value}`).digest("hex");
}
