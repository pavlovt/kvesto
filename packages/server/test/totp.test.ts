import { describe, expect, it } from "vitest";
import { base32, checkTotp, fromBase32, looksLikeRecoveryCode, newRecoveryCodes, newTotpSecret, otpauthUri, recoveryHash, totpCode, totpStep } from "../src/totp.js";

// The shared secret of RFC 6238's test vectors is the ASCII text 12345678901234567890; the RFC lists 8 digits, and a
// 6-digit code is the last six of them.
const RFC_SECRET = base32(Buffer.from("12345678901234567890"));
const RFC = [
  [59, "287082"],
  [1111111109, "081804"],
  [1111111111, "050471"],
  [1234567890, "005924"],
  [2000000000, "279037"],
  [20000000000, "353130"],
] as const;

describe("totp", () => {
  it("makes the codes of RFC 6238", () => {
    for (const [seconds, code] of RFC) expect(totpCode(RFC_SECRET, totpStep(seconds * 1000)), String(seconds)).toBe(code);
  });

  it("reads and writes base32, with or without spaces, dashes and case", () => {
    expect(RFC_SECRET).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(fromBase32("gezd gnbv-gy3t").toString()).toBe("1234567");
    expect(() => fromBase32("not base32!")).toThrow();
    const secret = newTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(fromBase32(secret)).toHaveLength(20);
  });

  it("accepts the step before, now and after, and no other; and only a later step than the last used", () => {
    const now = 1234567890_000;
    const step = totpStep(now);
    for (const at of [step - 1, step, step + 1]) expect(checkTotp(RFC_SECRET, totpCode(RFC_SECRET, at), now), String(at)).toBe(at);
    for (const at of [step - 2, step + 2]) expect(checkTotp(RFC_SECRET, totpCode(RFC_SECRET, at), now), String(at)).toBeNull();
    expect(checkTotp(RFC_SECRET, totpCode(RFC_SECRET, step), now, step)).toBeNull();
    expect(checkTotp(RFC_SECRET, totpCode(RFC_SECRET, step + 1), now, step)).toBe(step + 1);
    // Spaces are fine ("005 924"); other shapes are not.
    expect(checkTotp(RFC_SECRET, "005 924", 1234567890_000)).toBe(totpStep(1234567890_000));
    for (const bad of ["", "12345", "1234567", "abcdef", "00592４"]) expect(checkTotp(RFC_SECRET, bad, now), bad).toBeNull();
  });

  it("gives the app an address with the secret, the account and the issuer", () => {
    const uri = otpauthUri("ABC234", "ana@example.com", "kvesto.example.com");
    expect(uri).toBe("otpauth://totp/kvesto.example.com:ana%40example.com?secret=ABC234&issuer=kvesto.example.com&algorithm=SHA1&digits=6&period=30");
  });

  it("makes ten recovery codes that are kept as hashes and match however they are typed", () => {
    const codes = newRecoveryCodes();
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) {
      expect(code).toMatch(/^[a-z2-7]{5}-[a-z2-7]{5}$/);
      expect(looksLikeRecoveryCode(code)).toBe(true);
      expect(recoveryHash(code.toUpperCase().replace("-", " "))).toBe(recoveryHash(code));
    }
    expect(looksLikeRecoveryCode("123456")).toBe(false);
    expect(recoveryHash("aaaaa-bbbbb")).not.toBe(recoveryHash("aaaaa-bbbbc"));
  });
});
