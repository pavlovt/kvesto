import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createApp, createSqliteDb, drizzleRepository, oidcLogin, openAccess } from "../src/index.js";
import { startToken } from "../src/abuse.js";
import { KEY_PURPOSES, purposeKey } from "../src/keys.js";
import { oldRespondentHash, oldStartToken } from "./legacy-keys.js";

const SECRET = "kvesto-test-secret";

describe("a key per purpose (M93)", () => {
  it("derives the known keys: HKDF-SHA256 with the salt kvesto/keys/1 and the purpose as info", () => {
    // Computed with a separate HKDF implementation (RFC 5869); they pin the salt and the labels for good.
    const known: Record<string, string> = {
      session: "7678467a8c408c3f9bcd7ac56de7d25a4e5b743ac4cebdd67e062c512f4fb102",
      "oidc-flow": "a04fc42f37bec834f8520b9d7f600df3e683d57f3be9ad5f23b044d0686b997c",
      "two-factor-enrollment": "8a014867b922232f20c6d6ba6ba65b4b3a07688cb58f37544c45e19f9c6d0220",
      "start-token": "6b333e761fe33b5babc4a6322ca5e514c0eb6240c99836ed5b524bc055a14630",
      "file-link": "e8ef39a41a678518f8ec312cc28216b90cd90f4e47a19e84fa73fc8c3418b748",
      respondent: "2d74db91c19127f29e561f8ba0b57973d7a5074e885a32fbdb0e7055410c9300",
      "held-answer": "a193894b9f2ce69b1ce9b0f95456d2a24df09664a6341d0ac34d2716fddde847",
    };
    expect([...KEY_PURPOSES].sort()).toEqual(Object.keys(known).sort());
    for (const purpose of KEY_PURPOSES) expect(purposeKey(SECRET, purpose).toString("hex")).toBe(known[purpose]);
  });

  it("gives seven different keys, the same ones again for the same secret, and others for another secret", () => {
    const keys = KEY_PURPOSES.map((p) => purposeKey(SECRET, p).toString("hex"));
    expect(new Set(keys).size).toBe(7);
    expect(KEY_PURPOSES.map((p) => purposeKey(SECRET, p).toString("hex"))).toEqual(keys);
    expect(KEY_PURPOSES.map((p) => purposeKey(`${SECRET}!`, p).toString("hex")).some((k) => keys.includes(k))).toBe(false);
    for (const key of keys) expect(key).not.toBe(Buffer.from(SECRET).toString("hex"));
    expect(() => purposeKey(SECRET, "other" as never)).toThrow("Unknown key purpose");
  });

  it("refuses a cookie signed for the sign-in flow as a session by its signature, not only by what it holds", async () => {
    const discovery = { authorization_endpoint: "http://idp.test/authorize", token_endpoint: "http://idp.test/token", jwks_uri: "http://idp.test/jwks" };
    const { routes } = oidcLogin({
      issuer: "http://idp.test",
      clientId: "c",
      redirectUri: "http://kvesto.test/auth/callback",
      sessionSecret: SECRET,
      role: () => "owner",
      fetch: (async () => Response.json(discovery)) as unknown as typeof fetch,
    });
    // A value that would pass as a session by its content.
    const body = Buffer.from(JSON.stringify({ sub: "u1", role: "owner", exp: Math.floor(Date.now() / 1000) + 600 })).toString("base64url");
    const signedWith = (key: Buffer | string) => `kvesto_session=${body}.${createHmac("sha256", key).update(body).digest("base64url")}`;
    const me = (cookie: string) => routes.request("http://kvesto.test/auth/me", { headers: { cookie } });
    expect((await me(signedWith(purposeKey(SECRET, "session")))).status).toBe(200);
    expect((await me(signedWith(purposeKey(SECRET, "oidc-flow")))).status).toBe(401);
    expect((await me(signedWith(purposeKey(SECRET, "two-factor-enrollment")))).status).toBe(401);
    expect((await me(signedWith(SECRET))).status).toBe(401);

    // A signature as long as a real one in characters, but not in bytes, is refused like any other (not an error).
    expect((await me(`kvesto_session=${body}.${"A".repeat(42)}%C3%A9`)).status).toBe(401);

    // The flow cookie the sign-in sets is signed with the flow's key.
    const start = await routes.request("http://kvesto.test/auth/login");
    expect(start.status).toBe(302);
    const [flowBody, flowSig] = start.headers.get("set-cookie")!.split(";")[0]!.replace(/^kvesto_oidc=/, "").split(".") as [string, string];
    expect(flowSig).toBe(createHmac("sha256", purposeKey(SECRET, "oidc-flow")).update(flowBody).digest("base64url"));
    expect(flowSig).not.toBe(createHmac("sha256", purposeKey(SECRET, "session")).update(flowBody).digest("base64url"));
  });

  it("no longer makes a start token and a browser hash the same value (survey `browser` and survey `start`)", async () => {
    const at = 1_234_567_890_123_456; // 16 digits, which a browser id may be
    const sigHex = (token: string) => Buffer.from(token.split(".")[1]!, "base64url").toString("hex");
    // What 0.6 did: the start token of survey `browser` at `at` is the browser hash of survey `start` for browser `at`.
    expect(sigHex(oldStartToken(SECRET, "browser", at))).toBe(oldRespondentHash(SECRET, "start", "browser", String(at)));

    const db = createSqliteDb(":memory:");
    const app = createApp({ repository: drizzleRepository(db), authorize: openAccess, signingSecret: SECRET, respondentSecret: SECRET });
    const post = (path: string, body: unknown) => app.request(path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
    const survey = { schemaVersion: 1, id: "start", title: "Start", settings: { oneResponsePer: "browser" }, pages: [{ id: "p", elements: [{ id: "q", type: "text", title: "Q" }] }] };
    expect((await post("/surveys", survey)).status).toBe(201);
    expect((await post("/surveys/start/responses", { answers: { q: "a" }, meta: { browserId: String(at) } })).status).toBe(201);
    const stored = (db.$client.prepare("select respondent_key from responses").get() as { respondent_key: string }).respondent_key;
    const token = startToken(SECRET, "browser", at);
    expect(stored.replace(/^r2:/, "")).not.toBe(sigHex(token));
    expect(stored).not.toBe(oldRespondentHash(SECRET, "start", "browser", String(at)));
    expect(sigHex(token)).not.toBe(sigHex(oldStartToken(SECRET, "browser", at)));
  });
});
