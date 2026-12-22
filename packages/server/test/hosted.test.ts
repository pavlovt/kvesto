import { runInNewContext } from "node:vm";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { BUILTIN_LOCALES as coreLocales, detectLocale as coreDetect, labelsFor as coreLabels } from "@kvesto/core";
import { createApp,createSqliteDb, drizzleRepository, openAccess } from "../src/index.js";

const survey = { schemaVersion: 1, id: "hosted", title: "Hosted <b>survey</b>", pages: [{ id: "p", elements: [{ id: "a", type: "text", title: "A" }] }] };

describe("the hosted page of a survey with a CAPTCHA", () => {
  const captchaSurvey = { ...survey, id: "guarded", settings: { antiSpam: { challenge: true } } };
  const send = (app: ReturnType<typeof createApp>) => app.request("/surveys", { method: "POST", body: JSON.stringify(captchaSurvey), headers: { "content-type": "application/json" } });

  it("shows Turnstile and opens the page to Cloudflare for that survey only", async () => {
    const app = createApp({
      repository: drizzleRepository(createSqliteDb(":memory:")),
      authorize: openAccess,
      verifyChallenge: () => true,
      captcha: { provider: "turnstile", siteKey: '1x"<key>' },
    });
    expect((await send(app)).status).toBe(201);
    await app.request("/surveys", { method: "POST", body: JSON.stringify(survey), headers: { "content-type": "application/json" } });
    const res = await app.request("/s/guarded");
    const csp = res.headers.get("content-security-policy")!;
    expect(csp).toContain("script-src 'self' https://challenges.cloudflare.com");
    expect(csp).toContain("frame-src https://challenges.cloudflare.com");
    expect(csp).not.toContain("unsafe-eval");
    const html = await res.text();
    expect(html).toContain('data-captcha="turnstile" data-sitekey="1x&#34;&#60;key&#62;"');
    expect(html.match(/<script(?![^>]*\bsrc=)[^>]*>/g)).toBeNull();
    // A survey with no CAPTCHA keeps the strict policy and has no widget.
    const plain = await app.request("/s/hosted");
    expect(plain.headers.get("content-security-policy")).not.toContain("cloudflare");
    expect(await plain.text()).not.toContain("data-captcha");
    // The page script passes the widget's token on.
    expect(await (await app.request("/s/assets/run.js")).text()).toContain("window.turnstile.render");
  });

  it("has no widget when the server has none (and refuses to save the survey, as before)", async () => {
    const app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess, verifyChallenge: () => true });
    await send(app);
    const res = await app.request("/s/guarded");
    expect(res.headers.get("content-security-policy")).not.toContain("cloudflare");
    expect(await res.text()).not.toContain("data-captcha");
  });
});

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
    const page = await (await team.request("/app")).text();
    expect(page).toMatch(/<script src="app\/assets\/kvesto\.[0-9a-f]{10}\.js">/);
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

  describe("the unsubscribe screen", () => {
    /** Runs the page script on a fake page with `#unsubscribe=…`; resolves to the button, the note and what the click answered. */
    async function screen(surveyDoc: Record<string, unknown> | null, languages: string[], ok = true) {
      const run = await (await app.request("/s/assets/run.js")).text();
      const el = () => {
        const e: Record<string, unknown> = { textContent: "", disabled: false, setAttribute: () => undefined, remove: () => undefined };
        e.addEventListener = (_t: string, fn: () => void) => void (e.click = fn);
        return e as { textContent: string; disabled: boolean; click: () => void };
      };
      const made: ReturnType<typeof el>[] = [];
      const box = { append: () => undefined };
      const fetched: string[] = [];
      const K = {
        detectLocale: coreDetect,
        labelsFor: coreLabels,
        BUILTIN_LOCALES: coreLocales,
        offlineQueue: (s: unknown) => s,
        httpStorage: () => ({ loadSurvey: async () => surveyDoc }),
      };
      runInNewContext(run, {
        window: { Kvesto: K, parent: null },
        document: {
          body: { dataset: { survey: "hosted" } },
          getElementById: () => box,
          createElement: (tag: string) => { const e = el(); if (tag !== "script") made.push(e); return e; },
          head: { appendChild: (s: { onload?: () => void }) => s.onload?.() },
        },
        location: new URL("https://kvesto.test/api/s/hosted#unsubscribe=tok"),
        navigator: { languages },
        fetch: async (url: string) => (fetched.push(url), { ok }),
        URL,
        URLSearchParams,
      });
      await new Promise((r) => setTimeout(r, 5));
      const [button, note] = made as [(typeof made)[number], (typeof made)[number]];
      button!.click();
      await new Promise((r) => setTimeout(r, 5));
      return { button: button!.textContent, note: note!.textContent, fetched };
    }
    const base = { schemaVersion: 1, id: "hosted", title: "T", pages: [] };

    it("is in the survey's language, with the browser's choice among the survey's locales", async () => {
      const de = await screen({ ...base, defaultLocale: "de" }, ["fr"]);
      expect(de.button).toBe(coreLabels("de").unsubscribe);
      expect(de.button).not.toBe(coreLabels("en").unsubscribe);
      expect(de.note).toBe(coreLabels("de").unsubscribed);
      expect(de.fetched[0]).toContain("/surveys/hosted/unsubscribe");
      const fr = await screen({ ...base, locales: ["fr", "de"] }, ["fr-CA"]);
      expect(fr.button).toBe(coreLabels("fr").unsubscribe);
      const failed = await screen({ ...base, defaultLocale: "de" }, [], false);
      expect(failed.note).toBe(coreLabels("de").unsubscribeInvalid);
    });

    it("falls back to English for an unknown language or a survey it can't load", async () => {
      const en = coreLabels("en");
      expect((await screen({ ...base, defaultLocale: "xx" }, [])).button).toBe(en.unsubscribe);
      expect((await screen(null, ["de"])).button).toBe(en.unsubscribe);
      expect((await screen({ ...base }, [], true)).note).toBe(en.unsubscribed);
    });

    it("has a translation of every label in each built-in language", () => {
      for (const l of coreLocales.filter((x) => x !== "en")) {
        for (const k of ["unsubscribe", "unsubscribed", "unsubscribeInvalid", "unsubscribeFailed"] as const) {
          expect(coreLabels(l)[k], `${l} ${k}`).not.toBe(coreLabels("en")[k]);
        }
      }
    });
  });

  it("keeps only the page, its files and the survey for offline use, never files or responses", async () => {
    const source = await (await app.request("/s/sw.js")).text();
    const handlers: Record<string, (e: unknown) => void> = {};
    const stored: string[] = [];
    const answers: Record<string, Response> = {
      // The hosted page is sent with `no-store` and still has to open offline.
      "/api/s/hosted": new Response("page", { headers: { "cache-control": "no-store" } }),
      "/api/surveys/nostore": new Response("a", { headers: { "cache-control": "private, no-store" } }),
      "/api/surveys/private": new Response("b", { headers: { "cache-control": "Private, max-age=60" } }),
    };
    const cache = { addAll: async () => undefined, put: async (r: Request) => void stored.push(new URL(r.url).pathname) };
    runInNewContext(source, {
      self: { addEventListener: (type: string, fn: (e: unknown) => void) => void (handlers[type] = fn), skipWaiting: () => undefined, clients: { claim: () => undefined } },
      caches: { open: async () => cache, keys: async () => [], match: async () => undefined, delete: async () => true },
      location: new URL("https://kvesto.test/api/s/sw.js"),
      fetch: async (r: Request) => answers[new URL(r.url).pathname] ?? new Response("ok"),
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
    // An answer marked private (an editor's unstripped quiz) goes through, but is never kept.
    await visit("/api/surveys/nostore");
    await visit("/api/surveys/private");
    expect(handled).toEqual(["/api/s/hosted?lang=de", "/api/s/assets/kvesto.js", "/api/surveys/hosted", "/api/surveys/nostore", "/api/surveys/private"]);
    expect(stored).toEqual(["/api/s/hosted", "/api/s/assets/kvesto.js", "/api/surveys/hosted"]);
  });
});
