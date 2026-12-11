import { describe, expect, it } from "vitest";
import { checkUploadType, createApp, createSqliteDb, drizzleRepository, openAccess, sniffType } from "../src/index.js";

const bytes = (head: number[], size = 64) => {
  const b = new Uint8Array(size).fill(7);
  b.set(head);
  return b;
};
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const WEBM = [0x1a, 0x45, 0xdf, 0xa3];
const OGG = ascii("OggS");
const MP4 = [0, 0, 0, 0x20, ...ascii("ftypM4A ")];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

describe("recording uploads (M54)", () => {
  it("recognises what browsers record into, as audio or video", () => {
    expect(sniffType(bytes(WEBM))).toBe("video/webm");
    expect(sniffType(bytes(OGG))).toBe("audio/ogg");
    for (const [head, types] of [
      [WEBM, ["audio/webm", "video/webm", "audio/webm;codecs=opus"]],
      [OGG, ["audio/ogg", "video/ogg"]],
      [MP4, ["audio/mp4", "video/mp4", "audio/x-m4a"]],
    ] as const) {
      for (const type of types) expect([type, checkUploadType(type, bytes([...head]))]).toEqual([type, { type: type.split(";")[0] }]);
    }
    // A PNG called a recording, or anything that isn't a recording but claims to be one.
    expect(checkUploadType("audio/webm", bytes(PNG))).toHaveProperty("error");
    expect(checkUploadType("audio/webm", bytes([0, 1, 2, 3, 4, 5]))).toHaveProperty("error");
    expect(checkUploadType("audio/ogg", bytes(MP4))).toHaveProperty("error");
  });

  it("takes a recording for a recording question within its rules, and checks the answer", async () => {
    const survey = {
      schemaVersion: 1,
      id: "rec",
      title: "Rec",
      pages: [{ id: "p", elements: [
        { id: "voice", type: "recording", title: "Tell us", maxSize: 1000, required: true },
        { id: "clip", type: "recording", title: "Show us", media: "video" },
      ] }],
    };
    const app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess });
    expect((await app.request("/surveys", { method: "POST", body: JSON.stringify(survey), headers: { "content-type": "application/json" } })).status).toBe(201);
    const upload = (questionId: string, data: Uint8Array, type: string) => {
      const form = new FormData();
      form.set("questionId", questionId);
      form.set("file", new File([data as Uint8Array<ArrayBuffer>], "recording.webm", { type }));
      return app.request("http://kvesto.test/surveys/rec/files", { method: "POST", body: form });
    };

    const ok = await upload("voice", bytes(WEBM, 500), "audio/webm;codecs=opus");
    expect(ok.status).toBe(201);
    const file = (await ok.json()) as { type: string; size: number; url: string };
    expect(file).toMatchObject({ type: "audio/webm", size: 500 });

    expect((await upload("voice", bytes(WEBM, 5000), "audio/webm")).status).toBe(400); // over maxSize
    expect(await (await upload("voice", bytes(WEBM, 500), "video/webm")).json()).toMatchObject({ error: expect.stringContaining("not an accepted file type") });
    expect((await upload("voice", bytes(PNG, 500), "image/png")).status).toBe(400);
    expect((await upload("clip", bytes(WEBM, 500), "video/webm")).status).toBe(201);

    const answer = (answers: unknown) => app.request("/surveys/rec/responses", { method: "POST", body: JSON.stringify({ answers }), headers: { "content-type": "application/json" } });
    expect((await answer({ voice: [file] })).status).toBe(201);
    expect((await answer({ voice: [file, file] })).status).toBe(400);
    expect((await answer({ voice: [{ ...file, type: "image/png" }] })).status).toBe(400);
    expect((await answer({})).status).toBe(400);
  });
});
