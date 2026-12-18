import { runInNewContext } from "node:vm";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { createApp, createSqliteDb, drizzleRepository, openAccess } from "../src/index.js";

const survey = { schemaVersion: 1, id: "hosted", title: "Hosted <b>survey</b>", pages: [{ id: "p", elements: [{ id: "a", type: "text", title: "A" }] }] };

describe("hosted page and embed script", () => {
  const app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess });
  const ready = app.request("/surveys", { method: "POST", body: JSON.stringify(survey), headers: { "content-type": "application/json" } });

  it("serves the survey page with a strict CSP and no inline script", async () => {
    await ready;
    const res = await app.request("/s/hosted");
    expect(res.status).toBe(200);
    const csp = res.headers.get("content-security-policy")!;
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-ancestors *");
    expect(csp).not.toContain("unsafe-eval");
    const html = await res.text();
    expect(html).toContain("<title>Hosted &#60;b&#62;survey&#60;/b&#62;</title>");
    expect(html).toContain('<body data-survey="hosted">');
    expect(html.match(/<script(?![^>]*\bsrc=)[^>]*>/g)).toBeNull();
    expect((await app.request("/s/nope")).status).toBe(404);
  });

  it("serves the embed script and the page's files", async () => {
    const embed = await app.request("/s/embed.js");
    expect(embed.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(await embed.text()).toContain("data-kvesto-survey");
    expect(await (await app.request("/s/assets/kvesto.js")).text()).toContain("mountSurvey");
    expect((await app.request("/s/assets/kvesto.css")).headers.get("content-type")).toBe("text/css; charset=utf-8");
    expect(await (await app.request("/s/assets/run.js")).text()).toContain("kvesto:resize");
    expect((await app.request("/s/assets/secret.txt")).status).toBe(400);
  });

  it("serves a service worker that only caches same-origin GET requests", async () => {
    const res = await app.request("/s/sw.js");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-cache");
    // The worker has to fetch the server's own pages, which the default policy would block.
    expect(res.headers.get("content-security-policy")).toContain("connect-src 'self'");
    const body = await res.text();
    expect(body).toContain('r.method !== "GET"');
    expect(body).toContain("authorization");
    expect(await (await app.request("/s/assets/run.js")).text()).toContain('register("sw.js")');
    const run = await (await app.request("/s/assets/run.js")).text();
    expect(run).toContain("x-kvesto-invite");
    expect(run).toContain("/unsubscribe");
  });

  it("serves the runner bundle, and each built-in language's labels as a file of its own", async () => {
    const runner = await (await app.request("/s/assets/kvesto.js")).text();
    expect(runner).toContain("mountSurvey");
    // The full bundle (with the schema validator and every language) is more than twice this.
    expect(runner.length).toBeLessThan(400_000);
    expect(runner).not.toContain("Absenden");
    const de = await app.request("/s/assets/locale-de.js");
    expect(de.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    const pack = await de.text();
    expect(pack).toContain("addLocalePack");
    expect(pack).toContain("Absenden");
    expect((await app.request("/s/assets/locale-en.js")).status).toBe(400);
    expect((await app.request("/s/assets/locale-xx.js")).status).toBe(400);
    const run = await (await app.request("/s/assets/run.js")).text();
    expect(run).toContain('"assets/locale-" + lang + ".js"');
    // The app page lists the templates, which only the full bundle has: it loads its own copy.
    const team = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess, app: true });
    expect(await (await team.request("/app")).text()).toContain('<script src="app/assets/kvesto.js">');
    expect(await (await team.request("/app/assets/kvesto.js")).text()).toContain("surveyTemplates");
  });

  it("sends its scripts compressed, and not again while they are unchanged", async () => {
    const team = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess, app: true });
    for (const [server, path] of [
      [app, "/s/assets/kvesto.js"],
      [app, "/s/assets/kvesto.css"],
      [app, "/s/embed.js"],
      [team, "/app/assets/editor.js"],
      [team, "/app/assets/dashboard.js"],
    ] as const) {
      const plain = await server.request(path);
      expect(plain.headers.get("content-encoding")).toBeNull();
      const text = await plain.text();
      const etag = plain.headers.get("etag")!;
      expect(etag, path).toMatch(/^"[\w-]+"$/);
      expect(plain.headers.get("vary")).toContain("Accept-Encoding");

      const packed = await server.request(path, { headers: { "accept-encoding": "br, gzip" } });
      expect(packed.headers.get("content-encoding"), path).toBe("gzip");
      expect(packed.headers.get("content-type")).toBe(plain.headers.get("content-type"));
      expect(packed.headers.get("etag")).toBe(etag);
      const bytes = new Uint8Array(await packed.arrayBuffer());
      expect(gunzipSync(bytes).toString("utf8")).toBe(text);
      if (text.length > 10_000) expect(bytes.length).toBeLessThan(text.length / 2);

      const again = await server.request(path, { headers: { "if-none-match": etag, "accept-encoding": "gzip" } });
      expect(again.status, path).toBe(304);
      expect(await again.text()).toBe("");
      expect(again.headers.get("etag")).toBe(etag);
      expect((await server.request(path, { headers: { "if-none-match": '"other"' } })).status).toBe(200);
    }
  });

  it("keeps only the page, its files and the survey for offline use, never files or responses", async () => {
    const source = await (await app.request("/s/sw.js")).text();
    const handlers: Record<string, (e: unknown) => void> = {};
    const stored: string[] = [];
    const cache = { addAll: async () => undefined, put: async (r: Request) => void stored.push(new URL(r.url).pathname) };
    runInNewContext(source, {
      self: { addEventListener: (type: string, fn: (e: unknown) => void) => void (handlers[type] = fn), skipWaiting: () => undefined, clients: { claim: () => undefined } },
      caches: { open: async () => cache, keys: async () => [], match: async () => undefined, delete: async () => true },
      location: new URL("https://kvesto.test/api/s/sw.js"),
      fetch: async () => new Response("ok"),
      URL,
      Response,
      Promise,
    });
    const handled: string[] = [];
    const visit = async (path: string, init?: RequestInit) => {
      let answer: Promise<Response> | undefined;
      handlers.fetch!({ request: new Request(`https://kvesto.test${path}`, init), respondWith: (p: Promise<Response>) => void (answer = p) });
      if (answer) handled.push(path);
      await answer;
      await new Promise((r) => setTimeout(r));
    };
    await visit("/api/s/hosted?lang=de");
    await visit("/api/s/assets/kvesto.js");
    await visit("/api/surveys/hosted");
    await visit("/api/surveys/hosted/files/abc123");
    await visit("/api/surveys/hosted/responses/r1/mine");
    await visit("/api/reports/shared?token=t");
    await visit("/api/surveys/hosted", { method: "POST", body: "{}" });
    await visit("/other/s/hosted");
    expect(handled).toEqual(["/api/s/hosted?lang=de", "/api/s/assets/kvesto.js", "/api/surveys/hosted"]);
    expect(stored).toEqual(["/api/s/hosted", "/api/s/assets/kvesto.js", "/api/surveys/hosted"]);
  });
});
