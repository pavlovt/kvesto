import { afterEach, describe, expect, it, vi } from "vitest";
import { checkUploadType, createApp, createSqliteDb, drizzleRepository, imageSize, openAccess, safeFileName, sniffType, type UploadOptions } from "../src/index.js";
import { fileUrlValid, signFileUrl } from "../src/uploads.js";
import { oldFileQuery } from "./legacy-keys.js";

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const png = (size = 16) => {
  const b = new Uint8Array(size).fill(1);
  b.set(PNG);
  return b;
};
const text = (s: string) => new TextEncoder().encode(s);

const survey = {
  schemaVersion: 1,
  id: "up",
  title: "Uploads",
  pages: [
    {
      id: "p",
      elements: [
        { id: "shot", type: "file", title: "Screenshot", accept: ["image/*"], maxFiles: 3 },
        { id: "any", type: "file", title: "Anything", maxFiles: 3 },
        { id: "photo", type: "file", title: "Photo", accept: ["image/*"], maxImageWidth: 1200 },
      ],
    },
  ],
};

function setup(uploads: UploadOptions = {}) {
  const db = createSqliteDb(":memory:");
  const app = createApp({ repository: drizzleRepository(db), authorize: openAccess, uploads });
  const upload = (questionId: string, bytes: Uint8Array, name: string, type: string) => {
    const form = new FormData();
    form.set("questionId", questionId);
    form.set("file", new File([bytes as Uint8Array<ArrayBuffer>], name, { type }));
    return app.request("http://kvesto.test/surveys/up/files", { method: "POST", body: form });
  };
  const answer = (answers: unknown) =>
    app.request("http://kvesto.test/surveys/up/responses", { method: "POST", body: JSON.stringify({ answers }), headers: { "content-type": "application/json" } });
  const ready = app.request("/surveys", { method: "POST", body: JSON.stringify(survey), headers: { "content-type": "application/json" } });
  return { app, db, upload, answer, ready };
}

afterEach(() => vi.useRealTimers());

describe("file types from their bytes", () => {
  it("recognises common formats and markup", () => {
    expect(sniffType(png())).toBe("image/png");
    expect(sniffType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffType(text("%PDF-1.7"))).toBe("application/pdf");
    expect(sniffType(text("  <svg xmlns='http://www.w3.org/2000/svg'>"))).toBe("image/svg+xml");
    expect(sniffType(text("<!DOCTYPE html><p>hi"))).toBe("text/html");
    expect(sniffType(text("name,age\nAna,30\n"))).toBe("text/plain");
    expect(sniffType(new Uint8Array([0, 1, 2, 3]))).toBeNull();
  });

  it("accepts a matching or vaguely declared type, and Office files as zips", () => {
    expect(checkUploadType("image/png", png())).toEqual({ type: "image/png" });
    expect(checkUploadType("", png())).toEqual({ type: "image/png" });
    expect(checkUploadType("application/octet-stream", png())).toEqual({ type: "image/png" });
    expect(checkUploadType("application/vnd.openxmlformats-officedocument.wordprocessingml.document", new Uint8Array([0x50, 0x4b, 3, 4]))).toEqual({
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
    expect(checkUploadType("text/csv", text("a,b\n"))).toEqual({ type: "text/csv" });
    expect(checkUploadType("application/x-custom", new Uint8Array([0, 1, 2]))).toEqual({ type: "application/x-custom" });
  });
});

/** The start of an image with the given size, as far as its header goes. */
const header = {
  png: (w: number, h: number) => {
    const b = new Uint8Array(33);
    b.set(PNG);
    b.set([0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 8);
    new DataView(b.buffer).setUint32(16, w);
    new DataView(b.buffer).setUint32(20, h);
    return b;
  },
  gif: (w: number, h: number) => new Uint8Array([...text("GIF89a"), w & 255, w >> 8, h & 255, h >> 8, 0, 0, 0]),
  bmp: (w: number, h: number) => {
    const b = new Uint8Array(30);
    b.set(text("BM"));
    new DataView(b.buffer).setUint32(18, w, true);
    new DataView(b.buffer).setInt32(22, h, true);
    return b;
  },
  // A JPEG: the start of image, an APP0 segment, then the start of frame with the size.
  jpeg: (w: number, h: number) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0, 0]),
  webpX: (w: number, h: number) => {
    const b = new Uint8Array(32);
    b.set([...text("RIFF"), 0, 0, 0, 0, ...text("WEBPVP8X"), 10, 0, 0, 0, 0, 0, 0, 0], 0);
    b.set([(w - 1) & 255, ((w - 1) >> 8) & 255, (w - 1) >> 16, (h - 1) & 255, ((h - 1) >> 8) & 255, (h - 1) >> 16], 24);
    return b;
  },
  webpL: (w: number, h: number) => {
    const b = new Uint8Array(32);
    b.set([...text("RIFF"), 0, 0, 0, 0, ...text("WEBPVP8L"), 5, 0, 0, 0, 0x2f], 0);
    new DataView(b.buffer).setUint32(21, ((w - 1) & 0x3fff) | (((h - 1) & 0x3fff) << 14), true);
    return b;
  },
  webpLossy: (w: number, h: number) => {
    const b = new Uint8Array(32);
    b.set([...text("RIFF"), 0, 0, 0, 0, ...text("WEBPVP8 "), 10, 0, 0, 0, 0, 0, 0, 0x9d, 0x01, 0x2a], 0);
    new DataView(b.buffer).setUint16(26, w, true);
    new DataView(b.buffer).setUint16(28, h, true);
    return b;
  },
};

describe("image sizes from their headers", () => {
  it("reads PNG, GIF, BMP, JPEG and WebP", () => {
    for (const [name, make] of Object.entries(header)) {
      expect(imageSize(make(4000, 3000)), name).toEqual({ width: 4000, height: 3000 });
      expect(imageSize(make(640, 480)), name).toEqual({ width: 640, height: 480 });
    }
  });

  it("gives null for what it can't read: other files, a cut header, an empty size", () => {
    expect(imageSize(text("%PDF-1.7"))).toBeNull();
    expect(imageSize(new Uint8Array([0xff, 0xd8, 0xff]))).toBeNull();
    expect(imageSize(header.png(10, 10).subarray(0, 20))).toBeNull();
    expect(imageSize(header.png(0, 10))).toBeNull();
    // Just the PNG signature and filler: far too short to hold a size.
    expect(imageSize(png())).toBeNull();
  });
});

describe("maximum image width", () => {
  it("refuses a photo wider than maxImageWidth and stores one that fits", async () => {
    const { upload, ready } = setup();
    await ready;
    const wide = await upload("photo", header.png(4000, 3000), "big.png", "image/png");
    expect(wide.status).toBe(400);
    expect((await wide.json()).error).toBe("The image is 4000 pixels wide; the most allowed is 1200");
    expect((await upload("photo", header.jpeg(1201, 10), "big.jpg", "image/jpeg")).status).toBe(400);
    expect((await upload("photo", header.png(1200, 900), "ok.png", "image/png")).status).toBe(201);
    expect((await upload("photo", header.jpeg(800, 600), "ok.jpg", "image/jpeg")).status).toBe(201);
  });

  it("leaves other questions, and images with a header it can't read, alone", async () => {
    const { upload, ready } = setup();
    await ready;
    // No limit on this question.
    expect((await upload("shot", header.png(4000, 3000), "big.png", "image/png")).status).toBe(201);
    // A PNG whose header is cut short has no readable width: the other checks decide.
    expect((await upload("photo", header.png(4000, 3000).subarray(0, 12), "cut.png", "image/png")).status).toBe(201);
  });
});

describe("upload hardening", () => {
  it("refuses a disguised file: HTML or a program sent as a PNG", async () => {
    const { upload, ready } = setup();
    await ready;
    const html = await upload("shot", text("<html><script>alert(1)</script>"), "cat.png", "image/png");
    expect(html.status).toBe(400);
    expect((await html.json()).error).toContain("doesn't match its type");
    const exe = await upload("shot", text("MZ\x90\x00binary"), "cat.png", "image/png");
    expect(exe.status).toBe(400);
    // An SVG declared as SVG passes the type check, but the question only takes raster images through `accept`?
    // image/svg+xml matches image/*, so it is stored, and always served as a download.
    const svg = await upload("shot", text("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"), "x.svg", "image/svg+xml");
    expect(svg.status).toBe(201);
  });

  it("refuses a polyglot: a real GIF header with a page after it", async () => {
    const { upload, ready } = setup();
    await ready;
    const res = await upload("shot", text("GIF89a/*<html><script>alert(1)</script>"), "a.gif", "image/gif");
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("polyglot");
  });

  it("never serves SVG, HTML or XML inline", async () => {
    const { app, upload, ready } = setup();
    await ready;
    for (const [bytes, name, type] of [
      [text("<svg xmlns='http://www.w3.org/2000/svg'/>"), "a.svg", "image/svg+xml"],
      [text("<!doctype html><p>x"), "a.html", "text/html"],
      [text("<?xml version='1.0'?><a/>"), "a.xml", "application/xml"],
    ] as const) {
      const entry = await (await upload("any", bytes, name, type)).json();
      const got = await app.request(entry.url);
      expect(got.headers.get("content-disposition")).toMatch(/^attachment/);
      expect(got.headers.get("content-security-policy")).toContain("sandbox");
    }
  });

  it("cleans hostile file names", async () => {
    expect(safeFileName("../../etc/passwd")).toBe("passwd");
    expect(safeFileName("C:\\Users\\me\\report.pdf")).toBe("report.pdf");
    expect(safeFileName("invoice\u202Efdp.exe")).toBe("invoicefdp.exe");
    expect(safeFileName("a\u0000b\u0007c.txt")).toBe("abc.txt");
    expect(safeFileName("...")).toBe("file");
    expect(safeFileName("x".repeat(300) + ".png")).toHaveLength(200);
    expect(safeFileName("x".repeat(300) + ".png").endsWith(".png")).toBe(true);
    const { upload, ready } = setup();
    await ready;
    const entry = await (await upload("shot", png(), "../../evil\u202Egnp.png", "image/png")).json();
    expect(entry.name).toBe("evilgnp.png");
  });

  it("stops at the survey's storage quota", async () => {
    const { upload, ready } = setup({ surveyQuota: 40 });
    await ready;
    expect((await upload("shot", png(16), "a.png", "image/png")).status).toBe(201);
    expect((await upload("shot", png(16), "b.png", "image/png")).status).toBe(201);
    const full = await upload("shot", png(16), "c.png", "image/png");
    expect(full.status).toBe(413);
    expect((await full.json()).error).toContain("storage is full");
  });

  it("stops a response whose files are over the response quota", async () => {
    const { upload, answer, ready } = setup({ responseQuota: 40 });
    await ready;
    const files = [];
    for (const n of ["a", "b", "c"]) files.push(await (await upload("shot", png(16), `${n}.png`, "image/png")).json());
    expect((await answer({ shot: files.slice(0, 2) })).status).toBe(201);
    expect((await answer({ shot: files })).status).toBe(413);
  });

  it("refuses uploads to a survey that is closed or not open yet", async () => {
    const { app } = setup();
    const post = (body: unknown) => app.request("/surveys", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
    await post({ ...survey, id: "shut", settings: { closesAt: "2000-01-01T00:00:00.000Z" } });
    await post({ ...survey, id: "soon", settings: { opensAt: "2999-01-01T00:00:00.000Z" } });
    for (const [id, error] of [["shut", "This survey is closed"], ["soon", "This survey isn't open yet"]] as const) {
      const form = new FormData();
      form.set("questionId", "any");
      form.set("file", new File([png() as Uint8Array<ArrayBuffer>], "a.png", { type: "image/png" }));
      const res = await app.request(`http://kvesto.test/surveys/${id}/files`, { method: "POST", body: form });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error, reason: id === "shut" ? "closed" : "not-open" });
    }
  });

  it("deletes uploads no response refers to, once they are old enough", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { app, upload, answer, ready } = setup({ orphanAfterSeconds: 3600 });
    await ready;
    const kept = await (await upload("shot", png(), "kept.png", "image/png")).json();
    const orphan = await (await upload("shot", png(), "orphan.png", "image/png")).json();
    await answer({ shot: [kept] });
    expect(await app.uploads.sweep()).toBe(0);
    vi.setSystemTime(Date.now() + 2 * 3600_000);
    expect(await app.uploads.sweep()).toBe(1);
    expect((await app.request(kept.url)).status).toBe(200);
    expect((await app.request(orphan.url)).status).toBe(404);
  });

  it("deletes a forgotten response's uploads even when another response names them (M93)", async () => {
    const { app, upload, answer, ready } = setup();
    await ready;
    const file = await (await upload("shot", png(), "mine.png", "image/png")).json();
    const mine = await (await answer({ shot: [file] })).json();
    const other = await (await answer({ shot: [file] })).json();
    const forget = (r: { id: string; resumeToken: string }) =>
      app.request(`http://kvesto.test/surveys/up/responses/${r.id}/forget`, { method: "POST", body: JSON.stringify({ token: r.resumeToken }), headers: { "content-type": "application/json" } });
    // The second response only names it: forgetting that one leaves the uploader's file.
    expect((await forget(other)).status).toBe(204);
    expect((await app.request(file.url)).status).toBe(200);
    // Another one names it: that must not keep the file once its uploader asks to be forgotten.
    expect((await answer({ shot: [file] })).status).toBe(201);
    expect((await forget(mine)).status).toBe(204);
    expect((await app.request(file.url)).status).toBe(404);
  });

  it("keeps a file another response names when an admin deletes the response that uploaded it (M93)", async () => {
    const { app, upload, answer, ready } = setup();
    await ready;
    const file = await (await upload("shot", png(), "mine.png", "image/png")).json();
    const mine = await (await answer({ shot: [file] })).json();
    // The same upload sent twice (the reply to the first was lost).
    const again = await (await answer({ shot: [file] })).json();
    const remove = (id: string) => app.request(`http://kvesto.test/surveys/up/responses/${id}`, { method: "DELETE" });
    expect((await remove(mine.id)).status).toBe(204);
    expect((await app.request(file.url)).status).toBe(200);
    expect((await remove(again.id)).status).toBe(204);
    expect((await app.request(file.url)).status).toBe(404);
  });

  it("asks the scanner, and refuses what it flags", async () => {
    const scanFile = vi.fn((_f: unknown, bytes: Uint8Array) => (new TextDecoder().decode(bytes).includes("EICAR") ? "Infected: EICAR test file" : true));
    const { upload, ready } = setup({ scanFile });
    await ready;
    expect((await upload("any", text("plain notes"), "notes.txt", "text/plain")).status).toBe(201);
    const bad = await upload("any", text("X5O!P%@AP EICAR-STANDARD-ANTIVIRUS-TEST-FILE"), "eicar.txt", "text/plain");
    expect(bad.status).toBe(422);
    expect((await bad.json()).error).toBe("Infected: EICAR test file");
    expect(scanFile.mock.calls[0]![0]).toMatchObject({ name: "notes.txt", type: "text/plain", surveyId: "up", questionId: "any" });
  });

  it("hands out signed file URLs that expire, and signs them again for admins", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { app, upload, answer, ready } = setup({ signedUrls: { ttlSeconds: 60 } });
    await ready;
    const entry = await (await upload("shot", png(), "a.png", "image/png")).json();
    expect(entry.url).toMatch(/\?expires=\d+&signature=[\w-]+$/);
    expect((await app.request(entry.url)).status).toBe(200);
    expect((await app.request(entry.url.split("?")[0])).status).toBe(403);
    expect((await app.request(entry.url.replace(/signature=(.)/, (_, c) => `signature=${c === "x" ? "y" : "x"}`))).status).toBe(403);
    await answer({ shot: [entry] });
    vi.setSystemTime(Date.now() + 120_000);
    expect((await app.request(entry.url)).status).toBe(403);
    const list = await (await app.request("http://kvesto.test/surveys/up/responses")).json();
    const fresh = list.items[0].answers.shot[0].url;
    expect(fresh).not.toBe(entry.url);
    expect((await app.request(fresh)).status).toBe(200);
  });

  it("accepts a file link signed before the upgrade (0.6) until it expires, while legacyKeys is on (M93)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const secret = "a-long-signing-secret-for-the-tests";
    for (const legacyKeys of [true, false]) {
      const app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess, uploads: { signedUrls: { ttlSeconds: 60 } }, signingSecret: secret, legacyKeys });
      await app.request("/surveys", { method: "POST", body: JSON.stringify(survey), headers: { "content-type": "application/json" } });
      const form = new FormData();
      form.set("questionId", "shot");
      form.set("file", new File([png() as Uint8Array<ArrayBuffer>], "a.png", { type: "image/png" }));
      const entry = await (await app.request("http://kvesto.test/surveys/up/files", { method: "POST", body: form })).json();
      const base = entry.url.split("?")[0] as string;
      const fileId = base.split("/").pop()!;
      const expires = Math.floor(Date.now() / 1000) + 60;
      // This version's own link is not the one 0.6 would have made.
      expect(entry.url).not.toContain(oldFileQuery(secret, "up", fileId, expires));
      expect((await app.request(entry.url)).status).toBe(200);
      expect((await app.request(`${base}?${oldFileQuery(secret, "up", fileId, expires)}`)).status).toBe(legacyKeys ? 200 : 403);
      // Signed for another file or survey, or with another secret: refused either way.
      expect((await app.request(`${base}?${oldFileQuery(secret, "up", "another-file", expires)}`)).status).toBe(403);
      expect((await app.request(`${base}?${oldFileQuery(secret, "other", fileId, expires)}`)).status).toBe(403);
      expect((await app.request(`${base}?${oldFileQuery(`${secret}!`, "up", fileId, expires)}`)).status).toBe(403);
      // It stops at `expires` like any link.
      const soon = Math.floor(Date.now() / 1000) + 5;
      const late = `${base}?${oldFileQuery(secret, "up", fileId, soon)}`;
      expect((await app.request(late)).status).toBe(legacyKeys ? 200 : 403);
      vi.setSystemTime(Date.now() + 10_000);
      expect((await app.request(late)).status).toBe(403);
    }
  });

  it("checks a file link with the file-link key, and the old key only when asked (M93)", () => {
    const secret = "a-long-signing-secret-for-the-tests";
    const expires = Math.floor(Date.now() / 1000) + 60;
    const sig = (query: string) => new URLSearchParams(query).get("signature")!;
    const fresh = sig(signFileUrl(secret, "s", "f", expires));
    expect(fileUrlValid(secret, "s", "f", String(expires), fresh)).toBe(true);
    expect(fileUrlValid(secret, "s", "g", String(expires), fresh)).toBe(false);
    const old = sig(oldFileQuery(secret, "s", "f", expires));
    expect(fresh).not.toBe(old);
    expect(fileUrlValid(secret, "s", "f", String(expires), old)).toBe(false);
    expect(fileUrlValid(secret, "s", "f", String(expires), old, Date.now(), { legacy: true })).toBe(true);
    expect(fileUrlValid(secret, "s", "f", String(expires), old, expires * 1000 + 1000, { legacy: true })).toBe(false);
  });

  it("takes only this server's own URLs for its files: not signed again, not counted", async () => {
    const { app, upload, answer, ready } = setup({ signedUrls: { ttlSeconds: 60 }, responseQuota: 40 });
    await ready;
    const files = [];
    for (const n of ["a", "b", "c"]) files.push(await (await upload("shot", png(16), `${n}.png`, "image/png")).json());
    const path = (f: { url: string }) => new URL(f.url).pathname;
    const foreign = files.map((f) => ({ ...f, url: `https://evil.test${path(f)}` }));
    // Three files of 16 bytes are over the 40 byte quota when they are ours, and nothing when they are not.
    expect((await answer({ shot: files })).status).toBe(413);
    expect((await answer({ shot: foreign })).status).toBe(201);
    const kept = (await (await app.request("http://kvesto.test/surveys/up/responses")).json()).items[0].answers.shot;
    expect(kept.map((f: { url: string }) => f.url)).toEqual(foreign.map((f) => f.url));
    // A path of this server is its own.
    expect((await answer({ shot: files.slice(0, 2).map((f) => ({ ...f, url: path(f) })) })).status).toBe(201);
    const [mine] = (await (await app.request("http://kvesto.test/surveys/up/responses")).json()).items.filter((r: { answers: { shot: { url: string }[] } }) => r.answers.shot[0]!.url.startsWith("/"));
    expect(mine.answers.shot[0].url).toMatch(/\?expires=\d+&signature=/);
  });
});

describe("file URLs behind a proxy (B13)", () => {
  const PUBLIC = "https://forms.example.com/kvesto";
  const json = { "content-type": "application/json" };
  function proxied(publicUrl?: string) {
    const app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess, publicUrl });
    const ready = app.request("/surveys", { method: "POST", body: JSON.stringify({ ...survey, settings: { retentionDays: 30 } }), headers: json });
    const upload = async () => {
      const form = new FormData();
      form.set("questionId", "shot");
      form.set("file", new File([png() as Uint8Array<ArrayBuffer>], "a.png", { type: "image/png" }));
      return (await app.request("http://internal:3000/surveys/up/files", { method: "POST", body: form })).json();
    };
    const answer = async (shot: unknown[]) =>
      (await app.request("http://internal:3000/surveys/up/responses", { method: "POST", body: JSON.stringify({ answers: { shot } }), headers: json })).json();
    return { app, ready, upload, answer };
  }

  it("builds an uploaded file's URL from publicUrl", async () => {
    const { ready, upload } = proxied(`${PUBLIC}/`);
    await ready;
    const entry = await upload();
    expect(entry.url).toMatch(/^https:\/\/forms\.example\.com\/kvesto\/surveys\/up\/files\/[\w-]+$/);
  });

  it("deletes the files of a response whose URL is on publicUrl, and of an older one on the request's host", async () => {
    const { app, ready, upload, answer } = proxied(PUBLIC);
    await ready;
    const fresh = await upload();
    const id = new URL(fresh.url).pathname.split("/").pop();
    const old = await upload();
    const oldId = new URL(old.url).pathname.split("/").pop();
    const saved = await answer([fresh]);
    expect((await app.request(`http://internal:3000/surveys/up/files/${id}`)).status).toBe(200);
    expect((await app.request(`http://internal:3000/surveys/up/responses/${saved.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await app.request(`http://internal:3000/surveys/up/files/${id}`)).status).toBe(404);
    // A URL stored by an earlier version (the internal host), found by the purge, which knows no request.
    await answer([{ ...old, url: `http://internal:3000/surveys/up/files/${oldId}` }]);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 40 * 86_400_000);
    expect(await app.privacy.purge()).toBe(1);
    expect((await app.request(`http://internal:3000/surveys/up/files/${oldId}`)).status).toBe(404);
  });
});
