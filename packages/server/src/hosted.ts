/**
 * The hosted survey page (`/s/{id}`) and the embed script (`/s/embed.js`).
 * The page runs the `kvesto` browser bundle with no inline script, under a
 * strict Content Security Policy, and tells the page around it (when it is in
 * an iframe) its height and when the survey is done.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { BUILTIN_LOCALES } from "@kvesto/core";

const require = createRequire(import.meta.url);
let assets: { js: string; css: string } | null = null;
/**
 * The browser bundle and stylesheet, read once from the `kvesto` package. The bundle is the runner: what filling in
 * a survey needs, with English only (well under half of the full bundle). The page adds its language with
 * `hostedLocale`.
 */
export function hostedAssets(): { js: string; css: string } {
  assets ??= {
    js: readFileSync(require.resolve("kvesto/browser-runner"), "utf8"),
    css: readFileSync(require.resolve("kvesto/styles.css"), "utf8"),
  };
  return assets;
}

let full: string | null = null;
/** The full browser bundle (templates, every language), which the app page uses. */
export function fullBundle(): string {
  return (full ??= readFileSync(require.resolve("kvesto/browser"), "utf8"));
}

/** The languages the page can add to the runner: the built-in ones but English, which the runner has. */
export const HOSTED_LOCALES = BUILTIN_LOCALES.filter((l) => l !== "en");
const locales = new Map<string, string>();
/** The script that adds one of `HOSTED_LOCALES` to the runner, read once from the `kvesto` package. */
export function hostedLocale(locale: string): string {
  let js = locales.get(locale);
  if (js === undefined) locales.set(locale, (js = readFileSync(require.resolve(`kvesto/browser-locales/${locale}`), "utf8")));
  return js;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** No inline script and no other origins: only this server's own files, and images from https. */
export const HOSTED_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; " +
  "connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors *";

/** The Turnstile widget loads a script, shows a frame and talks to its own origin: nothing else is opened. */
const TURNSTILE = "https://challenges.cloudflare.com";
export const HOSTED_CAPTCHA_CSP =
  `default-src 'none'; script-src 'self' ${TURNSTILE}; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; ` +
  `connect-src 'self' ${TURNSTILE}; frame-src ${TURNSTILE}; form-action 'none'; base-uri 'none'; frame-ancestors *`;

/** The page for one survey. `id` is a validated survey id, so it is safe in an attribute. */
export function hostedPage(id: string, title: string, share: { description?: string; url?: string; full?: boolean; captcha?: { provider: "turnstile"; siteKey: string } } = {}): string {
  const description = share.description?.replace(/\s+/g, " ").trim().slice(0, 300);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:type" content="website">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${escapeHtml(title)}">${description ? `
<meta name="description" content="${escapeHtml(description)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta name="twitter:description" content="${escapeHtml(description)}">` : ""}${share.url ? `
<meta property="og:url" content="${escapeHtml(share.url)}">` : ""}
<link rel="stylesheet" href="assets/kvesto.css">
<link rel="stylesheet" href="assets/page.css">
</head>
<body data-survey="${id}"${share.full ? " data-full" : ""}${share.captcha ? ` data-captcha="${share.captcha.provider}" data-sitekey="${escapeHtml(share.captcha.siteKey)}"` : ""}>
<main id="kvesto"></main>
<script src="assets/kvesto.js"></script>
<script src="assets/run.js"></script>
</body>
</html>
`;
}

export const PAGE_CSS = `body { margin: 0; padding: 1rem; font: 16px/1.5 system-ui, sans-serif; }
.kv-survey { margin: 0 auto; }
`;

/**
 * Starts the survey on the hosted page: loads it from this API, takes the
 * locale (?lang=), layout (?layout=), theme (?theme=) and declared hidden
 * fields from the URL, and talks to the embedding page. The runner bundle
 * has English only: the labels of another built-in language are loaded
 * (`assets/locale-<l>.js`) before the survey is shown, and when that fails
 * the survey is shown anyway, with English labels.
 */
export const RUN_JS = `(function () {
  var K = window.Kvesto;
  var id = document.body.dataset.survey;
  var base = new URL("..", location.href).href.replace(/\\/$/, "");
  var params = new URLSearchParams(location.search);
  // Responses that can't be sent wait on the device and are sent, once, when the connection returns.
  // A personal link (#invite=…) sends its token with every request, so the response counts for that person.
  var fragment = new URLSearchParams(location.hash.slice(1));
  var invite = fragment.get("invite");
  var storage = K.offlineQueue(K.httpStorage({ baseUrl: base, headers: invite ? { "x-kvesto-invite": invite } : undefined }));
  var unsubscribe = fragment.get("unsubscribe");
  var kiosk = params.get("mode") === "kiosk";
  // Answers saved after each page can be picked up again after a reload, or later in this browser; a kiosk never does.
  var progressKey = "kvesto-progress:" + id;
  function remembered() { try { return kiosk ? null : localStorage.getItem(progressKey); } catch (e) { return null; } }
  function remember(token) { try { if (token) localStorage.setItem(progressKey, token); else localStorage.removeItem(progressKey); } catch (e) {} }
  // The labels of a built-in language other than English come from a script of their own; English is shown when it fails.
  function withPack(locale, done) {
    var lang = locale.toLowerCase().split("-")[0];
    if (lang === "en" || K.BUILTIN_LOCALES.indexOf(lang) < 0) return done();
    var pack = document.createElement("script");
    pack.src = "assets/locale-" + lang + ".js";
    pack.onload = pack.onerror = done;
    document.head.appendChild(pack);
  }
  function pick(survey) {
    return K.detectLocale(survey, { url: location.href, languages: navigator.languages });
  }
  if (unsubscribe) {
    // In the survey's language, picked as the survey page picks it; English when the survey can't be loaded.
    storage.loadSurvey(id).catch(function () { return null; }).then(function (survey) {
      var locale = survey ? pick(survey) : "en";
      withPack(locale, function () {
        var t = K.labelsFor(locale);
        var box = document.getElementById("kvesto");
        var ask = document.createElement("button");
        var note = document.createElement("p");
        note.setAttribute("role", "status");
        ask.type = "button";
        ask.textContent = t.unsubscribe;
        ask.addEventListener("click", function () {
          ask.disabled = true;
          fetch(base + "/surveys/" + encodeURIComponent(id) + "/unsubscribe", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ token: unsubscribe })
          }).then(function (res) {
            note.textContent = res.ok ? t.unsubscribed : t.unsubscribeInvalid;
            if (res.ok) ask.remove();
            else ask.disabled = false;
          }, function () { note.textContent = t.unsubscribeFailed; ask.disabled = false; });
        });
        box.append(ask, note);
      });
    });
    return;
  }
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(function () {});
  var post = function (message) { if (window.parent !== window) window.parent.postMessage(message, "*"); };
  function load() {
    storage.loadSurvey(id).then(function (survey) {
      if (!survey) return;
      var locale = pick(survey);
      withPack(locale, function () { start(survey, locale); });
    }, failed);
  }
  // A survey with a CAPTCHA (settings.antiSpam.challenge): when the answers are sent, Turnstile's widget runs, shows
  // itself only when it must, and hands back the token the server checks.
  function challenge() {
    return new Promise(function (resolve, reject) {
      function fail() { reject(new Error("The challenge could not be completed")); }
      function show() {
        var box = document.createElement("div");
        box.className = "kv-challenge";
        document.body.appendChild(box);
        window.turnstile.render(box, {
          sitekey: document.body.dataset.sitekey,
          appearance: "interaction-only",
          callback: function (token) { box.remove(); resolve(token); },
          "error-callback": function () { box.remove(); fail(); },
          "expired-callback": function () { box.remove(); fail(); }
        });
      }
      if (window.turnstile) return show();
      var script = document.createElement("script");
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.onload = show;
      script.onerror = fail;
      document.head.appendChild(script);
    });
  }
  // The survey can't be loaded (a first visit with no connection, a server error): the page says so, in the
  // browser's language since the survey's isn't known, and offers to try again.
  function failed() {
    var locale = params.get("lang") || navigator.language || "en";
    withPack(locale, function () {
      var t = K.labelsFor(locale);
      var box = document.getElementById("kvesto");
      var note = document.createElement("p");
      var again = document.createElement("button");
      note.setAttribute("role", "alert");
      note.textContent = t.loadFailed;
      again.type = "button";
      again.textContent = t.retry;
      again.addEventListener("click", function () { box.replaceChildren(); load(); });
      box.replaceChildren(note, again);
    });
  }
  load();
  function start(survey, locale) {
    document.title = typeof survey.title === "string" ? survey.title : document.title;
    var layout = params.get("layout");
    var theme = params.get("theme");
    // Choices fetched from the host (choicesFrom.source): the server asks the host's URL for each source the survey names.
    var choiceSources = {};
    (function scan(list) {
      (list || []).forEach(function (el) {
        var name = el.choicesFrom && el.choicesFrom.source;
        // defineProperty: a source may be called "__proto__" (S26).
        if (name) Object.defineProperty(choiceSources, name, { value: K.httpChoiceSource({ baseUrl: base, surveyId: id, name: name, headers: invite ? { "x-kvesto-invite": invite } : undefined }), enumerable: true, writable: true, configurable: true });
        scan(el.elements);
      });
    })(survey.pages.reduce(function (all, p) { return all.concat(p.elements); }, []));
    var token = remembered();
    // The saved answers, when there are some: a draft the server no longer has (or one that is complete) starts over.
    // Not being able to ask (no connection) keeps the token for next time.
    (token && storage.loadProgress ? storage.loadProgress(id, token).catch(function () { return undefined; }) : Promise.resolve(null)).then(function (draft) {
      if (token && draft === null) remember(null);
      mount(draft || undefined);
    });
    function mount(draft) {
      K.mountSurvey(document.getElementById("kvesto"), {
        survey: survey,
        storage: storage,
        choiceSources: choiceSources,
        locale: locale,
        hiddenFromUrl: location.href,
        layout: layout === "question" || layout === "page" ? layout : undefined,
        theme: theme || undefined,
        mode: kiosk ? "kiosk" : undefined,
        headingLevel: 1,
        challenge: document.body.dataset.captcha ? challenge : undefined,
        resume: draft,
        completeResponses: document.body.hasAttribute("data-full") && survey.settings ? survey.settings.maxResponses : undefined,
        onProgress: function (saved) { remember(saved); },
        onComplete: function () { remember(null); post({ type: "kvesto:complete", surveyId: id }); }
      });
    }
    document.documentElement.lang = locale;
    // Only the height and the survey id ever leave the frame, never answers.
    var last = 0;
    new ResizeObserver(function () {
      // The content's height, not the frame's: scrollHeight never drops below the viewport.
      var h = Math.ceil(document.body.getBoundingClientRect().height);
      if (h !== last) { last = h; post({ type: "kvesto:resize", surveyId: id, height: h }); }
    }).observe(document.body);
  }
})();
`;

/**
 * The service worker of the hosted page (`/s/sw.js`, scope `/s/`): after the first visit a survey opens
 * without a connection. Same-origin GET requests only, network first, with the last good copy as the fallback.
 * Only what a survey needs to open is kept: the pages and files under `/s/` and the survey itself
 * (`/surveys/{id}`). Everything else (uploaded files, responses, reports), requests that carry credentials (an
 * Authorization header) and every non-GET request pass through untouched, so nothing a respondent sent or saw stays
 * on a shared device. A `private` answer (an editor's unstripped quiz) is never kept; `no-store` alone is not a reason,
 * since the hosted page itself is sent with it. The cache's name changes when what may be in it does: the old one is deleted on activation.
 */
export const SW_JS = `var CACHE = "kvesto-hosted-3";
var ROOT = new URL("..", location.href).pathname;
function kept(path) {
  if (path.indexOf(ROOT + "s/") === 0) return true;
  var surveys = ROOT + "surveys/";
  return path.indexOf(surveys) === 0 && path.length > surveys.length && path.indexOf("/", surveys.length) < 0;
}
var FILES = ["assets/kvesto.js", "assets/kvesto.css", "assets/page.css", "assets/run.js"];
self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(FILES); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener("fetch", function (e) {
  var r = e.request;
  var url = new URL(r.url);
  if (r.method !== "GET" || r.headers.has("authorization") || url.origin !== location.origin || !kept(url.pathname)) return;
  e.respondWith(fetch(r).then(function (res) {
    if (res.ok && !/private/i.test(res.headers.get("cache-control") || "")) { var copy = res.clone(); caches.open(CACHE).then(function (c) { return c.put(r, copy); }); }
    return res;
  }).catch(function () {
    return caches.match(r).then(function (hit) { return hit || Response.error(); });
  }));
});
`;

/**
 * The embed script. Put \`<div data-kvesto-survey="feedback"></div>\` and
 * \`<script src="https://your-server/api/s/embed.js" async></script>\` on any page;
 * \`data-mode\` is "inline" (default), "popup" (a button that opens it) or
 * "slide-in" (a panel in the corner). \`data-allow\` replaces what the frame may use of the device (default
 * "geolocation; camera; microphone"). \`window.KvestoEmbed\` does the same from script.
 */
export const EMBED_JS = `(function () {
  var script = document.currentScript;
  var base = new URL("..", script.src).href.replace(/\\/$/, "");
  var origin = new URL(base).origin;
  var frames = [];

  function frame(id, opts) {
    var f = document.createElement("iframe");
    var q = new URLSearchParams();
    ["lang", "layout", "theme"].forEach(function (k) { if (opts[k]) q.set(k, opts[k]); });
    Object.keys(opts.hidden || {}).forEach(function (k) { q.set(k, opts.hidden[k]); });
    f.src = base + "/s/" + encodeURIComponent(id) + (q.toString() ? "?" + q : "");
    f.title = opts.title || "Survey";
    if (opts.lazy) f.loading = "lazy";
    // A frame on another site gets no device access unless the page around it allows it: location and recording
    // questions need these. The browser still asks the respondent. opts.allow ("" for none) replaces the list.
    f.allow = opts.allow !== undefined ? opts.allow : "geolocation; camera; microphone";
    f.style.cssText = "width:100%;border:0;height:" + (opts.height || 480) + "px;display:block";
    frames.push({ el: f, id: id, opts: opts });
    return f;
  }

  // Messages are trusted only from a frame this script made, on the server's origin.
  window.addEventListener("message", function (e) {
    if (e.origin !== origin || !e.data || typeof e.data.type !== "string") return;
    frames.forEach(function (fr) {
      if (e.source !== fr.el.contentWindow) return;
      if (e.data.type === "kvesto:resize" && typeof e.data.height === "number" && !fr.opts.height) {
        fr.el.style.height = Math.min(Math.max(e.data.height, 120), 10000) + "px";
      }
      if (e.data.type === "kvesto:complete") {
        fr.el.dispatchEvent(new CustomEvent("kvesto-complete", { bubbles: true, detail: { surveyId: fr.id } }));
        if (fr.opts.onComplete) fr.opts.onComplete(fr.id);
      }
    });
  });

  function inline(el, id, opts) {
    opts = Object.assign({ lazy: true }, opts || {});
    var f = frame(id, opts);
    el.replaceChildren(f);
    return f;
  }

  function overlay(id, opts, slide, from) {
    opts = opts || {};
    // A <dialog> opened with showModal() keeps focus inside and makes the page behind it inert;
    // the slide-in panel is a non-modal dialog.
    var opener = from || document.activeElement;
    var box = document.createElement("dialog");
    box.setAttribute("aria-label", opts.title || "Survey");
    box.style.cssText = slide
      ? "position:fixed;left:auto;top:auto;right:1rem;bottom:1rem;margin:0;padding:0;border:0;width:min(26rem,calc(100vw - 2rem));max-height:80vh;overflow:auto;background:#fff;color:inherit;box-shadow:0 8px 30px rgba(0,0,0,.25);border-radius:.75rem;z-index:2147483000"
      : "position:fixed;inset:0;margin:0;padding:0;border:0;width:100%;height:100%;max-width:none;max-height:none;background:rgba(0,0,0,.45);color:inherit;display:grid;place-items:center;z-index:2147483000";
    var panel = slide ? box : document.createElement("div");
    if (!slide) {
      panel.style.cssText = "background:#fff;border-radius:.75rem;width:min(40rem,calc(100vw - 2rem));max-height:90vh;overflow:auto";
      box.appendChild(panel);
      box.addEventListener("click", function (e) { if (e.target === box) close(); });
    }
    var shut = document.createElement("button");
    shut.type = "button";
    shut.textContent = "×";
    shut.setAttribute("aria-label", opts.closeLabel || "Close");
    shut.style.cssText = "float:right;font-size:1.5rem;line-height:1;background:none;border:0;cursor:pointer;padding:.25rem .6rem";
    function close() {
      document.removeEventListener("keydown", onKey);
      box.removeEventListener("close", close);
      if (!box.isConnected) return;
      box.close();
      box.remove();
      if (opener && opener.isConnected && opener.focus) opener.focus();
    }
    // A modal dialog closes itself on Escape (and fires "close"); the slide-in needs the key handler.
    function onKey(e) { if (e.key === "Escape" && slide) close(); }
    shut.addEventListener("click", close);
    box.addEventListener("close", close);
    document.addEventListener("keydown", onKey);
    panel.appendChild(shut);
    panel.appendChild(frame(id, opts));
    document.body.appendChild(box);
    if (slide) box.show(); else box.showModal();
    shut.focus();
    return { close: close };
  }

  function popupButton(el, id, opts) {
    var b = document.createElement("button");
    b.type = "button";
    b.textContent = (opts && opts.label) || el.textContent.trim() || "Take the survey";
    b.addEventListener("click", function () { overlay(id, opts, false, b); });
    el.replaceChildren(b);
  }

  window.KvestoEmbed = {
    inline: inline,
    popup: function (id, opts) { return overlay(id, opts, false); },
    slideIn: function (id, opts) { return overlay(id, opts, true); }
  };

  document.querySelectorAll("[data-kvesto-survey]").forEach(function (el) {
    var id = el.getAttribute("data-kvesto-survey");
    var d = el.dataset;
    var opts = { lang: d.lang, layout: d.layout, theme: d.theme, title: d.title, label: d.label, allow: d.allow, height: d.height ? Number(d.height) : undefined };
    if (d.mode === "popup") popupButton(el, id, opts);
    else if (d.mode === "slide-in") window.KvestoEmbed.slideIn(id, opts);
    else inline(el, id, opts);
  });
})();
`;
