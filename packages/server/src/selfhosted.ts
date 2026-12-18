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
<script src="app/assets/kvesto.js"></script>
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
.app-choices { list-style: none; margin: 0; padding: 0; display: grid; gap: .6rem; }
.app-form { max-width: 22rem; }
.app-form label { display: grid; gap: .2rem; margin-block: .6rem; }
.app-form input { padding: .3rem .5rem; border: 1px solid #bbb; border-radius: .35rem; }
.app-warning { background: #fef3c7; border: 1px solid #d97706; border-radius: .35rem; padding: .5rem .75rem; }
`;

/**
 * The shell. It finds out who you are (a session, or an admin key you paste in), lists the surveys of the current
 * workspace, and opens the editor or the results of one. Everything it shows from the server goes in with
 * textContent, never as markup.
 */
export const APP_JS = String.raw`
// Loaded when a screen needs them (the list and the sign-in need neither), and only once.
function editorBundle() { return import("./editor.js"); }
function dashboardBundle() { return import("./dashboard.js"); }

var K = window.Kvesto;
var root = document.getElementById("app");
var KEY = "kvesto-admin-key";
var INVITE = "kvesto-invitation";
var state = { workspace: "", me: null, workspaces: [], mounted: null, options: { password: false }, dirty: false, here: location.hash };
var LEAVE = "Leave without saving? The changes to this survey are lost.";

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

// Whether it is fine to leave the editor: a survey that is not on the server yet, or one edited with an admin key
// (no live editing there), is lost if not saved.
function okToLeave() { return !state.dirty || confirm(LEAVE); }
window.addEventListener("beforeunload", function (event) { if (state.dirty) event.preventDefault(); });

// Where a screen can be linked to: #/edit/{id} and #/results/{id}. Back and Forward go through popstate.
function at(hash) {
  if (location.hash !== hash) history.pushState(null, "", hash || location.pathname + location.search);
  state.here = hash;
}
function open(hash) {
  var m = /^#\/(edit|results)\/([^/]+)$/.exec(hash);
  if (!m) return false;
  (m[1] === "edit" ? edit : results)(decodeURIComponent(m[2]));
  return true;
}
window.addEventListener("popstate", function () {
  if (!okToLeave()) return history.pushState(null, "", state.here || location.pathname + location.search);
  state.dirty = false;
  state.here = location.hash;
  if (!document.querySelector(".app-bar")) return; // still on a sign-in screen
  if (!open(location.hash)) list();
});

function clear() {
  state.dirty = false;
  if (state.mounted) { state.mounted.destroy(); state.mounted = null; }
  root.replaceChildren();
}

function card(children) {
  clear();
  // A browser keeps the session cookie only over HTTPS (or on this computer), so a password sign-in can't last.
  var insecure = state.options.password && location.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].indexOf(location.hostname) < 0;
  var warning = insecure ? el("p", { class: "app-warning", role: "alert", text: "This address is not HTTPS, so signing in with a password will not work here." }) : null;
  root.append(el("main", { class: "app-main" }, [el("div", { class: "app-card" }, [warning].concat(children))]));
}

// fields: [name, label, type, autocomplete, optional]. The CSP forbids form submission, so the page sends it itself.
function form(fields, button, send, done) {
  var inputs = {};
  var error = el("p", { class: "app-error", role: "alert" });
  var rows = fields.map(function (f) {
    var input = el("input", { type: f[2], autocomplete: f[3] });
    if (!f[4]) input.required = true;
    inputs[f[0]] = input;
    return el("label", { text: f[1] }, [input]);
  });
  return el("form", { class: "app-form", onsubmit: function (event) {
    event.preventDefault();
    var values = {};
    fields.forEach(function (f) { if (inputs[f[0]].value) values[f[0]] = inputs[f[0]].value; });
    error.textContent = "";
    send(values).then(function (r) {
      if (r.ok) return done(r);
      return r.json().then(function (e) { error.textContent = e.error || "HTTP " + r.status; });
    }).catch(function () { error.textContent = UNREACHABLE; });
  } }, rows.concat([el("p", {}, [el("button", { class: "primary", type: "submit", text: button })]), error]));
}

// Signed in: back to the app's own address, so links built from it are right, and carry on.
function enter() {
  if (!/^#\/(edit|results)\//.test(location.hash)) history.replaceState(null, "", "app");
  start();
}

// A request that got no answer at all (no connection, the server is down).
var UNREACHABLE = "Could not reach the server.";
function unreachable() {
  card([el("p", { class: "app-error", role: "alert", text: UNREACHABLE }), el("p", {}, [el("button", { text: "Try again", onclick: start })])]);
}

var EMAIL = ["email", "Email", "email", "username"];
var NEW_PASSWORD = ["password", "New password", "password", "new-password"];
var NAME = ["name", "Your name", "text", "name", true];

function signIn(message) {
  var input = el("input", { type: "password", placeholder: "Admin key", autocomplete: "off" });
  var password = state.options.password;
  var external = !password || state.options.externalSignIn;
  card([
    el("h2", { text: "Sign in" }),
    password ? form([EMAIL, ["password", "Password", "password", "current-password"]], "Sign in", function (v) { return api("POST", "auth/local/login", v); }, enter) : null,
    password ? el("p", { class: "app-muted", text: "Lost your password? Ask an administrator for a reset link." }) : null,
    external ? el("p", {}, [el("a", { href: "auth/login", text: "Sign in with your account" })]) : null,
    el("p", { class: "app-muted", text: "Or, for a server that uses an admin key:" }),
    el("p", {}, [input, document.createTextNode(" "), el("button", { text: "Use key", onclick: function () {
      sessionStorage.setItem(KEY, input.value.trim());
      start();
    } })]),
    el("p", { class: "app-error", text: message || "" }),
  ]);
}

function setupScreen() {
  card([
    el("h2", { text: "Set up this server" }),
    el("p", { text: "Create the first account. The setup code is in the server's log." }),
    form([["code", "Setup code", "text", "off"], EMAIL, NAME, NEW_PASSWORD], "Create the account", function (v) { return api("POST", "setup", v); }, enter),
  ]);
}

function joinScreen() {
  card([
    el("h2", { text: "Join the workspace" }),
    el("p", { text: "Create an account for the email address the invitation was sent to." }),
    form([NAME, NEW_PASSWORD], "Create my account", function (v) {
      v.token = sessionStorage.getItem(INVITE);
      return api("POST", "invitations/register", v);
    }, function (r) {
      sessionStorage.removeItem(INVITE);
      return r.json().then(function (joined) { state.workspace = joined.workspace.id; enter(); });
    }),
    el("p", {}, [el("button", { text: "I already have an account", onclick: function () { signIn(); } })]),
  ]);
}

function resetScreen(token) {
  card([
    el("h2", { text: "Set a new password" }),
    form([NEW_PASSWORD], "Save the password", function (v) {
      v.token = token;
      return api("POST", "auth/local/reset", v);
    }, enter),
  ]);
}

// The invitation kept from the link, for a person who is signed in.
function acceptInvitation() {
  var token = sessionStorage.getItem(INVITE);
  sessionStorage.removeItem(INVITE);
  return api("POST", "invitations/accept", { token: token }).then(function (r) {
    return r.json().then(function (result) {
      if (r.ok) state.workspace = result.workspace.id;
      else alert(result.error || "Could not accept the invitation");
    });
  });
}

function bar(extra, noSelect) {
  // Someone with access only through workspaces always works in one.
  var none = state.me && state.me.workspaceOnly && state.workspaces.length ? null : el("option", { value: "", text: "No workspace" });
  var select = el("select", { "aria-label": "Workspace" }, [none]);
  state.workspaces.forEach(function (w) {
    var o = el("option", { value: w.id, text: w.name + " (" + w.role + ")" });
    if (w.id === state.workspace) o.selected = true;
    select.append(o);
  });
  select.addEventListener("change", function () {
    if (!okToLeave()) { select.value = state.workspace; return; }
    state.workspace = select.value;
    at("");
    list();
  });
  var who = state.me ? (state.me.user.name || state.me.user.email || "You") : "Admin key";
  return el("header", { class: "app-bar" }, [
    el("h1", { text: "Kvesto" }),
    state.me && !noSelect ? select : null,
    state.me && !noSelect ? el("button", { text: "New workspace", onclick: newWorkspace }) : null,
    state.me ? el("button", { text: "Team", onclick: function () { if (okToLeave()) { at(""); team(); } } }) : null,
    extra,
    el("span", { class: "app-muted", text: who }),
    el("button", { text: "Sign out", onclick: signOut }),
  ]);
}

function signOut() {
  if (!okToLeave()) return;
  state.dirty = false;
  sessionStorage.removeItem(KEY);
  // Whichever way they signed in; the one that isn't there answers 404.
  Promise.all([api("POST", "auth/logout"), api("POST", "auth/local/logout")]).finally(function () { location.reload(); });
}

function newWorkspace() {
  var name = prompt("Workspace name");
  if (!name) return;
  api("POST", "workspaces", { name: name }).then(function (r) {
    if (!r.ok) return r.json().then(function (e) { alert(e.error || "Could not create the workspace"); });
    return r.json().then(function (w) { state.workspace = w.id; return start(); });
  });
}

function shell(content, wide, extra, noSelect) {
  clear();
  root.append(bar(extra, noSelect), el("main", { class: wide ? "app-main wide" : "app-main" }, [content]));
}

function list() {
  api("GET", "surveys").then(function (r) {
    if (r.status === 401) return signIn(sessionStorage.getItem(KEY) ? "That key was not accepted." : "Please sign in again.");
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
        el("p", {}, [el("button", { class: "primary", text: "New survey", onclick: newSurvey })]),
        data.items.length ? table : el("p", { class: "app-muted", text: "No surveys yet." }),
      ]));
    });
  }).catch(unreachable);
}

function publish(id) {
  api("POST", "surveys/" + encodeURIComponent(id) + "/publish", {}).then(function (r) {
    alert(r.ok ? "Published: respondents now see this version." : "Could not publish (HTTP " + r.status + ").");
  });
}

// Through start(), so workspaces made or left on the way are up to date.
function back() {
  return el("button", { text: "Back to surveys", onclick: function () {
    if (!okToLeave()) return;
    at("");
    start();
  } });
}

// The draft, edited live with the other editors of the survey (M67); when the server says this editor fell behind, the
// draft is loaded again into a fresh editor.
function edit(id) {
  at("#/edit/" + encodeURIComponent(id));
  storage().loadDraft(id).then(function (survey) {
    if (!survey) return alert("This survey doesn't exist any more.");
    editor(survey, true);
  }, function (e) { alert("Could not open the survey (" + e.message + ")."); });
}

// A blank survey or one of the starter templates (M64), each with an id of its own: saving writes to that id.
function newSurvey() {
  var blank = { id: "survey", name: "Blank survey", description: "One empty page.", survey: { schemaVersion: 1, title: "Untitled survey", pages: [{ id: "page-1", elements: [] }] } };
  var choices = [blank].concat(K.surveyTemplates).map(function (t) {
    return el("li", {}, [
      el("button", { text: t.name, onclick: function () {
        var survey = structuredClone(t.survey);
        survey.id = t.id + "-" + Math.random().toString(36).slice(2, 8);
        editor(survey);
      } }),
      el("span", { class: "app-muted", text: " " + t.description }),
    ]);
  });
  shell(el("div", { class: "app-card" }, [el("h2", { text: "New survey" }), el("ul", { class: "app-choices" }, choices)]), false, back());
}

// "stored": the survey is on the server (a draft from edit()), so it has comments and is edited live. Not with an
// admin key: the live event stream is an EventSource, which sends the session cookie but no key.
function editor(survey, stored) {
  var host = el("div", { id: "editor" });
  shell(host, true, back());
  // What the server can honour (CAPTCHA, email), so the editor greys out the settings that would not work; when it
  // can't be asked, nothing is greyed out.
  api("GET", "capabilities").then(function (r) { return r.ok ? r.json() : undefined; }, function () {}).then(function (caps) {
    return editorBundle().then(function (m) {
      if (document.getElementById("editor") === host) mountIn(m.mountEditor, survey, stored, caps);
    });
  });
}
function mountIn(mountEditor, survey, stored, caps) {
  var live = stored && !sessionStorage.getItem(KEY) ? K.liveSync({ baseUrl: location.origin, surveyId: survey.id, headers: headers }) : undefined;
  state.mounted = mountEditor(document.getElementById("editor"), {
    survey: survey,
    capabilities: caps,
    storage: storage(),
    library: storage(),
    comments: stored ? storage() : undefined,
    versions: stored ? storage() : undefined,
    live: live && {
      send: function (change) { return live.send(change); },
      subscribe: function (listener, onReset) {
        return live.subscribe(listener, function () { if (onReset) onReset(); edit(survey.id); });
      },
    },
    publicUrl: location.origin + location.pathname.replace(/app\/?$/, "").replace(/\/$/, ""),
    onchange: function () { state.dirty = !stored || Boolean(sessionStorage.getItem(KEY)); },
    onsave: function (saved) {
      state.dirty = false;
      // A new survey created inside a workspace stays in it: the server assigns it on first save. Once there, it is
      // opened again from the server, to edit it live.
      if (!stored) edit(saved.id);
    },
  });
}

// The dashboard has its own workspace switcher, so the bar's is left out there.
function dashboard(extra) {
  shell(el("div", { id: "results" }), true, back(), true);
  var props = {
    storage: storage(),
    api: { baseUrl: location.origin, headers: headers },
    workspaceId: state.workspace,
    onworkspace: function (id) { state.workspace = id; },
  };
  var host = document.getElementById("results");
  dashboardBundle().then(function (m) {
    if (document.getElementById("results") === host) state.mounted = m.mountDashboard(host, Object.assign(props, extra));
  });
}

function results(id) { at("#/results/" + encodeURIComponent(id)); dashboard({ surveyId: id }); }
function team() { dashboard({ section: "workspaces" }); }

function start() {
  // How people sign in here: 404 on a server without local accounts.
  fetch("auth/options").then(function (r) { return r.ok ? r.json() : { password: false }; }).then(function (options) {
    state.options = options;
    if (options.setupNeeded && !sessionStorage.getItem(KEY)) return setupScreen();
    return who();
  }).catch(unreachable);
}

// The first screen after signing in: the one the address names (a reload, a link), else the list.
function landing() {
  var hash = state.here;
  state.here = "";
  if (!hash || !open(hash)) list();
}

function who() {
  return api("GET", "me").then(function (r) {
    if (r.status === 401 && !sessionStorage.getItem(KEY)) {
      return state.options.password && sessionStorage.getItem(INVITE) ? joinScreen() : signIn();
    }
    if (r.ok) return r.json().then(function (me) {
      if (sessionStorage.getItem(INVITE)) return acceptInvitation().then(who);
      state.me = me;
      state.workspaces = me.workspaces;
      if (!me.workspaces.some(function (w) { return w.id === state.workspace; })) state.workspace = "";
      if (!state.workspace && me.workspaceOnly && me.workspaces.length) state.workspace = me.workspaces[0].id;
      landing();
    });
    // An admin key (or a server with no user records) has no "me".
    state.me = null;
    landing();
  });
}

var shared = /^#report=([A-Za-z0-9_-]+)$/.exec(location.hash);
var invited = /\/accept-invitation\/?$/.test(location.pathname) && /^#token=([^&]+)$/.exec(location.hash);
var reset = /^#reset=([^&]+)$/.exec(location.hash);
// Kept for this tab, so it survives signing in, also through another site; and taken out of the address bar.
if (invited) {
  sessionStorage.setItem(INVITE, decodeURIComponent(invited[1]));
  history.replaceState(null, "", "app");
}
if (shared) {
  // A shared report: numbers only, opened with its own token, no sign-in.
  root.append(el("main", { class: "app-main" }, [el("div", { id: "report" })]));
  dashboardBundle().then(function (m) { m.mountSharedReport(document.getElementById("report"), { baseUrl: location.origin, token: shared[1] }); });
} else if (reset) {
  state.options = { password: true };
  history.replaceState(null, "", "app");
  resetScreen(decodeURIComponent(reset[1]));
} else {
  start();
}
`;
