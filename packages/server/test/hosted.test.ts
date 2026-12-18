import { runInNewContext } from "node:vm";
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
