import { describe, expect, it } from "vitest";
import { checkUploadType, createApp, createSqliteDb, drizzleRepository, mediaDuration, openAccess, sniffType } from "../src/index.js";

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

// Containers with a stated length, built byte by byte.
const concat = (...parts: (number[] | Uint8Array)[]) => Uint8Array.from(parts.flatMap((p) => [...p]));
const u32be = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u32le = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
const f64be = (n: number) => [...new Uint8Array(new Float64Array([n]).buffer)].reverse();

/** An EBML element with a one-byte size. */
const ebml = (id: number[], data: number[]) => [...id, 0x80 | data.length, ...data];
const webmWithDuration = (seconds: number, scale = 1_000_000) =>
  concat(
    ebml([0x1a, 0x45, 0xdf, 0xa3], [0x42, 0x82, 0x84, ...ascii("webm")]),
    [0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff], // a segment of unknown size
    ebml([0x15, 0x49, 0xa9, 0x66], [...ebml([0x2a, 0xd7, 0xb1], u32be(scale).slice(1)), ...ebml([0x44, 0x89], f64be((seconds * 1e9) / scale))]),
  );
/** Clusters of unknown size, as `MediaRecorder` writes them: no duration, only each cluster's start (milliseconds). */
const webmClusters = (startsMs: number[]) =>
  concat(
    ebml([0x1a, 0x45, 0xdf, 0xa3], [0x42, 0x82, 0x84, ...ascii("webm")]),
    [0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff],
    ...startsMs.map((ms) => concat([0x1f, 0x43, 0xb6, 0x75, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff], ebml([0xe7], u32be(ms).slice(1)), ebml([0xa3], [0x81, 0, 0, 0x80, 1, 2, 3]))),
  );
const ogg = (granule: number) => {
  const page = (granulePosition: number, packet: number[]) => concat(ascii("OggS"), [0, 0], u32le(granulePosition), u32le(0), u32le(1), u32le(0), u32le(0), [1, packet.length], packet);
  const opusHead = [...ascii("OpusHead"), 1, 1, ...[0x38, 0x01], ...u32le(48_000), 0, 0, 0];
  return concat(page(0, opusHead), page(granule, [1, 2, 3]));
};
const box = (type: string, data: number[]) => [...u32be(8 + data.length), ...ascii(type), ...data];
const mp4 = (timescale: number, duration: number) =>
  concat(box("ftyp", [...ascii("isom"), 0, 0, 2, 0]), box("moov", box("mvhd", [0, 0, 0, 0, ...u32be(0), ...u32be(0), ...u32be(timescale), ...u32be(duration), 0, 1, 0, 0])));
const wav = (seconds: number, byteRate = 100) =>
  concat(ascii("RIFF"), u32le(0), ascii("WAVE"), ascii("fmt "), u32le(16), [1, 0, 1, 0], u32le(8000), u32le(byteRate), [2, 0, 16, 0], ascii("data"), u32le(seconds * byteRate), new Uint8Array(seconds * byteRate));

describe("recording length (M54)", () => {
  it("reads the length a container states", () => {
    expect(mediaDuration(webmWithDuration(95.5))).toBeCloseTo(95.5, 3);
    expect(mediaDuration(webmWithDuration(10, 1000))).toBeCloseTo(10, 3);
    expect(mediaDuration(ogg(48_000 * 75))).toBeCloseTo(75 - 312 / 48_000, 2);
    expect(mediaDuration(mp4(1000, 61_500))).toBeCloseTo(61.5, 3);
    expect(mediaDuration(wav(3))).toBeCloseTo(3, 3);
  });

  it("falls back to the last cluster of a WebM that states nothing, and to null where nothing helps", () => {
    expect(mediaDuration(webmClusters([0, 1000, 2000, 130_000]))).toBe(130);
    expect(mediaDuration(webmClusters([0]))).toBe(0);
    expect(mediaDuration(mp4(1000, 0))).toBeNull(); // fragmented: no length in the header
    expect(mediaDuration(bytes(WEBM, 40))).toBeNull(); // a signature and filler
    expect(mediaDuration(bytes(PNG, 40))).toBeNull();
    expect(mediaDuration(bytes([...ascii("OggS")], 40))).toBeNull();
    expect(mediaDuration(new Uint8Array())).toBeNull();
  });

  it("refuses a recording longer than maxDuration, with a little slack, and takes the rest", async () => {
    const survey = {
      schemaVersion: 1,
      id: "rec",
      title: "Rec",
      pages: [{ id: "p", elements: [{ id: "voice", type: "recording", title: "Tell us", maxDuration: 60 }, { id: "clip", type: "recording", title: "Show", media: "video", maxDuration: 20 }] }],
    };
    const app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess });
    await app.request("/surveys", { method: "POST", body: JSON.stringify(survey), headers: { "content-type": "application/json" } });
    const upload = (questionId: string, data: Uint8Array, type: string) => {
      const form = new FormData();
      form.set("questionId", questionId);
      form.set("file", new File([data as Uint8Array<ArrayBuffer>], "recording", { type }));
      return app.request("http://kvesto.test/surveys/rec/files", { method: "POST", body: form });
    };
    expect((await upload("voice", webmWithDuration(59.5), "audio/webm")).status).toBe(201);
    expect((await upload("voice", webmWithDuration(62), "audio/webm")).status).toBe(201); // within 5% of the limit
    const long = await upload("voice", webmWithDuration(300), "audio/webm");
    expect(long.status).toBe(400);
    expect((await long.json()).error).toBe("The recording is 300 seconds long; the longest allowed is 60");
    expect((await upload("voice", ogg(48_000 * 90), "audio/ogg")).status).toBe(400);
    expect((await upload("voice", wav(61, 100), "audio/wav")).status).toBe(201);
    expect((await upload("clip", mp4(1000, 45_000), "video/mp4")).status).toBe(400);
    expect((await upload("clip", mp4(1000, 19_000), "video/mp4")).status).toBe(201);
    // Nothing stated, nothing to check: a MediaRecorder file whose last cluster starts early is taken, a late one is not.
    expect((await upload("voice", webmClusters([0, 5000, 30_000]), "audio/webm")).status).toBe(201);
    expect((await upload("voice", webmClusters([0, 5000, 90_000]), "audio/webm")).status).toBe(400);
    expect((await upload("voice", bytes(WEBM, 500), "audio/webm")).status).toBe(201);
  });
});
