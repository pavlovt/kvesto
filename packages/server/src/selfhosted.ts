/**
 * The self-hosted app (M86): one page, served by the server at `/app`, that puts the survey list, the editor and
 * the results dashboard behind the sign-in the server already has, on the same origin as the API. The editor and
 * dashboard are the `@kvesto/editor` and `@kvesto/dashboard` standalone bundles (installed next to the server); the
 * rest is a small shell written here. No inline script, so the page runs under a strict Content Security Policy.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

/** No inline script, only this server's files; the editor and dashboard add their own styles at run time. */
export const APP_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; " +
  "connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'";

let bundles: { editor: string; dashboard: string } | null | undefined;
/** The editor and dashboard bundles, or null when those packages aren't installed. */
export function appBundles(): { editor: string; dashboard: string } | null {
  if (bundles === undefined) {
    try {
      bundles = {
        editor: readFileSync(require.resolve("@kvesto/editor/standalone"), "utf8"),
        dashboard: readFileSync(require.resolve("@kvesto/dashboard/standalone"), "utf8"),
      };
    } catch {
      bundles = null;
    }
  }
  return bundles;
}

export const APP_FILES = ["app.js", "app.css", "editor.js", "dashboard.js"] as const;

export function appPage(title: string): string {
  const safe = title.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${safe}</title>
<link rel="stylesheet" href="app/assets/app.css">
</head>
<body>
<div id="app"></div>
<script src="s/assets/kvesto.js"></script>
<script type="module" src="app/assets/app.js"></script>
</body>
</html>
`;
}

export const APP_CSS = `body { margin: 0; font: 15px/1.5 system-ui, sans-serif; color: #1a1a1a; background: #f6f6f7; }
.app-bar { display: flex; flex-wrap: wrap; gap: .75rem; align-items: center; padding: .6rem 1rem; background: #fff; border-bottom: 1px solid #ddd; }
.app-bar h1 { font-size: 1.1rem; margin: 0; margin-inline-end: auto; }
.app-main { max-width: 64rem; margin: 0 auto; padding: 1rem; }
.app-main.wide { max-width: none; }
.app-card { background: #fff; border: 1px solid #ddd; border-radius: .5rem; padding: 1rem; margin-block: 1rem; }
.app-table { width: 100%; border-collapse: collapse; }
.app-table th, .app-table td { text-align: start; padding: .4rem .5rem; border-bottom: 1px solid #eee; vertical-align: middle; }
.app-actions { display: flex; flex-wrap: wrap; gap: .4rem; }
button, select, input { font: inherit; }
button { padding: .3rem .7rem; border: 1px solid #bbb; border-radius: .35rem; background: #fff; cursor: pointer; }
button.primary { background: #2563eb; border-color: #2563eb; color: #fff; }
code { background: #eee; padding: .1rem .3rem; border-radius: .25rem; }
.app-error { color: #b91c1c; }
.app-muted { color: #666; }
`;

/**
 * The shell. It finds out who you are (a session, or an admin key you paste in), lists the surveys of the current
 * workspace, and opens the editor or the results of one. Everything it shows from the server goes in with
 * textContent, never as markup.
 */
export const APP_JS = String.raw`
import { mountEditor, starterSurvey } from "./editor.js";
import { mountDashboard, mountSharedReport } from "./dashboard.js";

var K = window.Kvesto;
var root = document.getElementById("app");
var KEY = "kvesto-admin-key";
var state = { workspace: "", me: null, workspaces: [], mounted: null };

function el(tag, props, children) {
  var node = document.createElement(tag);
  Object.keys(props || {}).forEach(function (k) {
    if (k === "text") node.textContent = props[k];
    else if (k.slice(0, 2) === "on") node.addEventListener(k.slice(2), props[k]);
    else node.setAttribute(k, props[k]);
  });
  (children || []).forEach(function (c) { if (c) node.append(c); });
  return node;
}

function headers() {
  var h = {};
  var key = sessionStorage.getItem(KEY);
  if (key) h.authorization = "Bearer " + key;
  if (state.workspace) h["x-kvesto-workspace"] = state.workspace;
  return h;
}
function api(method, path, body) {
  var h = headers();
  if (body !== undefined) h["content-type"] = "application/json";
  return fetch(path, { method: method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
}
function storage() { return K.httpStorage({ baseUrl: location.origin, headers: headers }); }

function clear() {
  if (state.mounted) { state.mounted.destroy(); state.mounted = null; }
  root.replaceChildren();
}

function signIn(message) {
  clear();
  var input = el("input", { type: "password", placeholder: "Admin key", autocomplete: "off" });
  var error = el("p", { class: "app-error", text: message || "" });
  var card = el("div", { class: "app-card" }, [
    el("h2", { text: "Sign in" }),
    el("p", {}, [el("a", { href: "auth/login", text: "Sign in with your account" })]),
    el("p", { class: "app-muted", text: "Or, for a server that uses an admin key:" }),
    el("p", {}, [input, document.createTextNode(" "), el("button", { class: "primary", text: "Use key", onclick: function () {
      sessionStorage.setItem(KEY, input.value.trim());
      start();
    } })]),
    error,
  ]);
  root.append(el("main", { class: "app-main" }, [card]));
}

function bar(extra) {
  var select = el("select", { "aria-label": "Workspace" }, [el("option", { value: "", text: "No workspace" })]);
  state.workspaces.forEach(function (w) {
    var o = el("option", { value: w.id, text: w.name + " (" + w.role + ")" });
    if (w.id === state.workspace) o.selected = true;
    select.append(o);
  });
  select.addEventListener("change", function () { state.workspace = select.value; list(); });
  var who = state.me ? (state.me.user.name || state.me.user.email || "You") : "Admin key";
  return el("header", { class: "app-bar" }, [
    el("h1", { text: "Kvesto" }),
    state.me ? select : null,
    state.me ? el("button", { text: "New workspace", onclick: newWorkspace }) : null,
    extra,
    el("span", { class: "app-muted", text: who }),
    el("button", { text: "Sign out", onclick: signOut }),
  ]);
}

function signOut() {
  sessionStorage.removeItem(KEY);
  api("POST", "auth/logout").finally(function () { location.reload(); });
}

function newWorkspace() {
  var name = prompt("Workspace name");
  if (!name) return;
  api("POST", "workspaces", { name: name }).then(function (r) {
    if (!r.ok) return r.json().then(function (e) { alert(e.error || "Could not create the workspace"); });
    return r.json().then(function (w) { state.workspace = w.id; return start(); });
  });
}

function shell(content, wide, extra) {
  clear();
  root.append(bar(extra), el("main", { class: wide ? "app-main wide" : "app-main" }, [content]));
}

function list() {
  api("GET", "surveys").then(function (r) {
    if (r.status === 401) return signIn("That key was not accepted.");
    if (!r.ok) return shell(el("p", { class: "app-error", text: "Could not load the surveys (HTTP " + r.status + ")." }));
    return r.json().then(function (data) {
      var table = el("table", { class: "app-table" }, [
        el("thead", {}, [el("tr", {}, ["Survey", "Responses", "Link", ""].map(function (t) { return el("th", { text: t }); }))]),
      ]);
      var body = el("tbody");
      data.items.forEach(function (s) {
        var link = location.origin + location.pathname.replace(/app\/?$/, "") + "s/" + encodeURIComponent(s.id);
        body.append(el("tr", {}, [
          el("td", { text: s.title }),
          el("td", { text: String(s.responseCount) }),
          el("td", {}, [el("a", { href: link, target: "_blank", rel: "noopener", text: link })]),
          el("td", {}, [el("div", { class: "app-actions" }, [
            el("button", { text: "Edit", onclick: function () { edit(s.id); } }),
            el("button", { text: "Publish", onclick: function () { publish(s.id); } }),
            el("button", { text: "Results", onclick: function () { results(s.id); } }),
          ])]),
        ]));
      });
      table.append(body);
      shell(el("div", { class: "app-card" }, [
        el("p", {}, [el("button", { class: "primary", text: "New survey", onclick: function () { editor(null); } })]),
        data.items.length ? table : el("p", { class: "app-muted", text: "No surveys yet." }),
      ]));
    });
  });
}

function publish(id) {
  api("POST", "surveys/" + encodeURIComponent(id) + "/publish", {}).then(function (r) {
    alert(r.ok ? "Published: respondents now see this version." : "Could not publish (HTTP " + r.status + ").");
  });
}

function back() { return el("button", { text: "Back to surveys", onclick: list }); }

function edit(id) {
  api("GET", "surveys/" + encodeURIComponent(id) + "?draft=true").then(function (r) {
    if (!r.ok) return alert("Could not open the survey (HTTP " + r.status + ").");
    return r.json().then(editor);
  });
}

function editor(survey) {
  shell(el("div", { id: "editor" }), true, back());
  state.mounted = mountEditor(document.getElementById("editor"), {
    survey: survey || starterSurvey,
    storage: storage(),
    library: storage(),
    publicUrl: location.origin + location.pathname.replace(/app\/?$/, "").replace(/\/$/, ""),
    onsave: function (saved) {
      // A new survey created inside a workspace stays in it: the server assigns it on first save.
      void saved;
    },
  });
}

function results(id) {
  shell(el("div", { id: "results" }), true, back());
  state.mounted = mountDashboard(document.getElementById("results"), { storage: storage(), surveyId: id, api: { baseUrl: location.origin, headers: headers } });
}

function start() {
  api("GET", "me").then(function (r) {
    if (r.status === 401 && !sessionStorage.getItem(KEY)) return signIn();
    if (r.ok) return r.json().then(function (me) {
      state.me = me;
      state.workspaces = me.workspaces;
      list();
    });
    // An admin key (or a server with no user records) has no "me".
    state.me = null;
    list();
  });
}

var shared = /^#report=([A-Za-z0-9_-]+)$/.exec(location.hash);
if (shared) {
  // A shared report: numbers only, opened with its own token, no sign-in.
  root.append(el("main", { class: "app-main" }, [el("div", { id: "report" })]));
  mountSharedReport(document.getElementById("report"), { baseUrl: location.origin, token: shared[1] });
} else {
  start();
}
`;
