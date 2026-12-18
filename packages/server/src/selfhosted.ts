/**
 * The self-hosted app (M86): one page, served by the server at `/app`, that puts the survey list, the editor and
 * the results dashboard behind the sign-in the server already has, on the same origin as the API. The editor and
 * dashboard are the `@kvesto/editor` and `@kvesto/dashboard` standalone bundles (installed next to the server); the
 * rest is a small shell written here. No inline script, so the page runs under a strict Content Security Policy.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fullBundle, hostedAssets } from "./hosted.js";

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

/** One file of the app page: its body, its type and the name it is served under (the plain name with a hash of the body). */
export interface AppFile {
  body: string;
  type: string;
  name: string;
}

let appFileList: Map<string, AppFile> | undefined;
/**
 * Every file the app page loads, by plain name (`app.js`). Each is also served under a name that carries a hash of its
 * body (`app.1a2b3c4d5e.js`), which a browser can keep for ever; the page names the hashed files, and `app.js` names
 * the hashed editor and dashboard, so a new server version never meets a stale file.
 */
export function appFiles(): Map<string, AppFile> | null {
  const bundles = appBundles();
  if (!bundles) return null;
  if (!appFileList) {
    const list = new Map<string, AppFile>();
    const add = (plain: string, body: string, type: string) => {
      const dot = plain.lastIndexOf(".");
      const hash = createHash("sha256").update(body).digest("hex").slice(0, 10);
      list.set(plain, { body, type, name: `${plain.slice(0, dot)}.${hash}${plain.slice(dot)}` });
    };
    add("editor.js", bundles.editor, "text/javascript");
    add("dashboard.js", bundles.dashboard, "text/javascript");
    add("kvesto.js", fullBundle(), "text/javascript");
    add("kvesto.css", hostedAssets().css, "text/css");
    add("app.css", APP_CSS, "text/css");
    add("app.js", APP_JS.replace('"./editor.js"', `"./${list.get("editor.js")!.name}"`).replace('"./dashboard.js"', `"./${list.get("dashboard.js")!.name}"`), "text/javascript");
    appFileList = list;
  }
  return appFileList;
}

/** The file of a request: by plain name, or by the hashed name the page uses (a hash that is not the current one finds nothing). */
export function appFile(file: string): { file: AppFile; hashed: boolean } | undefined {
  for (const [plain, f] of appFiles() ?? []) {
    if (file === plain) return { file: f, hashed: false };
    if (file === f.name) return { file: f, hashed: true };
  }
  return undefined;
}

export function appPage(title: string, names: Record<string, string> = {}): string {
  const n = (plain: string) => names[plain] ?? plain;
  const safe = title.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${safe}</title>
<link rel="stylesheet" href="app/assets/${n("kvesto.css")}">
<link rel="stylesheet" href="app/assets/${n("app.css")}">
</head>
<body>
<div id="app"></div>
<script src="app/assets/${n("kvesto.js")}"></script>
<script type="module" src="app/assets/${n("app.js")}"></script>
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
.app-code { font-family: ui-monospace, monospace; overflow-wrap: anywhere; }
.app-muted { color: #666; }
.app-toolbar { display: flex; flex-wrap: wrap; gap: .6rem; align-items: center; }
.app-search { padding: .3rem .5rem; border: 1px solid #bbb; border-radius: .35rem; min-width: 14rem; }
.app-changed { color: #b45309; }
button.danger { color: #b91c1c; border-color: #e5b4b4; }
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
// The language of this page: the one chosen in the bar (kept in this browser), else the browser's, else English. The
// editor and the dashboard have their own German texts; English is what a text without a translation shows.
var LANGS = { en: "English", de: "Deutsch" };
var DE = {
  "Leave without saving? The changes to this survey are lost.": "Ohne Speichern verlassen? Die Änderungen an dieser Umfrage gehen verloren.",
  "This address is not HTTPS, so signing in with a password will not work here.": "Diese Adresse nutzt kein HTTPS, daher funktioniert die Anmeldung mit Passwort hier nicht.",
  "Could not reach the server.": "Der Server ist nicht erreichbar.",
  "Try again": "Erneut versuchen",
  "Email": "E-Mail",
  "New password": "Neues Passwort",
  "Your name": "Ihr Name",
  "Admin key": "Admin-Schlüssel",
  "Password": "Passwort",
  "Setup code": "Einrichtungscode",
  "Sign in": "Anmelden",
  "Lost your password? Ask an administrator for a reset link.": "Passwort vergessen? Bitten Sie die Administration um einen Link zum Zurücksetzen.",
  "Sign in with your account": "Mit Ihrem Konto anmelden",
  "Or, for a server that uses an admin key:": "Oder, bei einem Server mit Admin-Schlüssel:",
  "Use key": "Schlüssel verwenden",
  "Set up this server": "Diesen Server einrichten",
  "Create the first account. The setup code is in the server's log.": "Legen Sie das erste Konto an. Der Einrichtungscode steht im Log des Servers.",
  "Create the account": "Konto anlegen",
  "Join the workspace": "Dem Arbeitsbereich beitreten",
  "Create an account for the email address the invitation was sent to.": "Legen Sie ein Konto für die E-Mail-Adresse an, an die die Einladung gesendet wurde.",
  "Create my account": "Mein Konto anlegen",
  "I already have an account": "Ich habe bereits ein Konto",
  "Set a new password": "Neues Passwort festlegen",
  "Save the password": "Passwort speichern",
  "Could not accept the invitation": "Die Einladung konnte nicht angenommen werden",
  "No workspace": "Kein Arbeitsbereich",
  "Workspace": "Arbeitsbereich",
  "You": "Sie",
  "New workspace": "Neuer Arbeitsbereich",
  "Team": "Team",
  "Sign out": "Abmelden",
  "Language": "Sprache",
  "Workspace name": "Name des Arbeitsbereichs",
  "Could not create the workspace": "Der Arbeitsbereich konnte nicht angelegt werden",
  "That key was not accepted.": "Dieser Schlüssel wurde nicht akzeptiert.",
  "Please sign in again.": "Bitte melden Sie sich erneut an.",
  "Could not load the surveys (HTTP {n}).": "Die Umfragen konnten nicht geladen werden (HTTP {n}).",
  "Survey": "Umfrage",
  "Status": "Status",
  "Responses": "Antworten",
  "Link": "Link",
  "Edit": "Bearbeiten",
  "Publish": "Veröffentlichen",
  "Results": "Ergebnisse",
  "Delete": "Löschen",
  "New survey": "Neue Umfrage",
  "No surveys yet.": "Noch keine Umfragen.",
  "Search surveys": "Umfragen suchen",
  "No survey matches.": "Keine Umfrage gefunden.",
  "Draft only": "Nur Entwurf",
  "Version {n}": "Version {n}",
  "Version {n}, changes not published": "Version {n}, Änderungen nicht veröffentlicht",
  "Published: respondents now see this version.": "Veröffentlicht: Teilnehmende sehen jetzt diese Version.",
  "Could not publish (HTTP {n}).": "Veröffentlichen fehlgeschlagen (HTTP {n}).",
  "Delete the survey \u201C{title}\u201D and all its responses? This cannot be undone.": "Die Umfrage \u201E{title}\u201C und alle Antworten löschen? Das lässt sich nicht rückgängig machen.",
  "Could not delete the survey (HTTP {n}).": "Die Umfrage konnte nicht gelöscht werden (HTTP {n}).",
  "Back to surveys": "Zurück zu den Umfragen",
  "This survey doesn't exist any more.": "Diese Umfrage gibt es nicht mehr.",
  "Could not open the survey ({m}).": "Die Umfrage konnte nicht geöffnet werden ({m}).",
  "Blank survey": "Leere Umfrage",
  "One empty page.": "Eine leere Seite.",
  "Untitled survey": "Umfrage ohne Titel",
  "Authenticator code (only if you set one up)": "Code der Authenticator-App (nur wenn eingerichtet)",
  "Account": "Konto",
  "Your account": "Ihr Konto",
  "Two-step sign-in is on: signing in needs a code from your authenticator app as well as the password.": "Die Anmeldung in zwei Schritten ist aktiv: Neben dem Passwort braucht die Anmeldung einen Code Ihrer Authenticator-App.",
  "Two-step sign-in is off.": "Die Anmeldung in zwei Schritten ist aus.",
  "Set up two-step sign-in": "Anmeldung in zwei Schritten einrichten",
  "Turn it off": "Ausschalten",
  "Code or recovery code": "Code oder Wiederherstellungscode",
  "Continue": "Weiter",
  "Add this account to your authenticator app (scan it from the address, or type the key in):": "F\u00FCgen Sie dieses Konto Ihrer Authenticator-App hinzu (Adresse scannen oder den Schl\u00FCssel eingeben):",
  "Key": "Schl\u00FCssel",
  "Code from the app": "Code aus der App",
  "Turn on": "Einschalten",
  "Recovery codes": "Wiederherstellungscodes",
  "Keep these somewhere safe. Each one signs you in once if you lose your phone. They are not shown again.": "Bewahren Sie diese sicher auf. Jeder meldet Sie einmal an, falls Sie Ihr Telefon verlieren. Sie werden nicht noch einmal angezeigt.",
  "Done": "Fertig",
  "Two-step sign-in is only for accounts kept by this server.": "Die Anmeldung in zwei Schritten gibt es nur f\u00FCr Konten, die dieser Server verwaltet."
};
var lang = (function () {
  try { var chosen = localStorage.getItem("kvesto-app-language"); if (chosen && LANGS[chosen]) return chosen; } catch (e) {}
  return /^de\b/i.test(navigator.language || "") ? "de" : "en";
})();
document.documentElement.lang = lang;
function t(text, values) {
  var out = lang === "de" && DE[text] ? DE[text] : text;
  Object.keys(values || {}).forEach(function (k) { out = out.split("{" + k + "}").join(String(values[k])); });
  return out;
}
var LEAVE = t("Leave without saving? The changes to this survey are lost.");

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
  var warning = insecure ? el("p", { class: "app-warning", role: "alert", text: t("This address is not HTTPS, so signing in with a password will not work here.") }) : null;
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
var UNREACHABLE = t("Could not reach the server.");
function unreachable() {
  card([el("p", { class: "app-error", role: "alert", text: UNREACHABLE }), el("p", {}, [el("button", { text: t("Try again"), onclick: start })])]);
}

var EMAIL = ["email", t("Email"), "email", "username"];
var NEW_PASSWORD = ["password", t("New password"), "password", "new-password"];
var NAME = ["name", t("Your name"), "text", "name", true];
var CODE = ["code", t("Authenticator code (only if you set one up)"), "text", "one-time-code", true];

function signIn(message) {
  var input = el("input", { type: "password", placeholder: t("Admin key"), autocomplete: "off" });
  var password = state.options.password;
  var external = !password || state.options.externalSignIn;
  card([
    el("h2", { text: t("Sign in") }),
    password ? form([EMAIL, ["password", t("Password"), "password", "current-password"], CODE], t("Sign in"), function (v) { return api("POST", "auth/local/login", v); }, enter) : null,
    password ? el("p", { class: "app-muted", text: t("Lost your password? Ask an administrator for a reset link.") }) : null,
    external ? el("p", {}, [el("a", { href: "auth/login", text: t("Sign in with your account") })]) : null,
    el("p", { class: "app-muted", text: t("Or, for a server that uses an admin key:") }),
    el("p", {}, [input, document.createTextNode(" "), el("button", { text: t("Use key"), onclick: function () {
      sessionStorage.setItem(KEY, input.value.trim());
      start();
    } })]),
    el("p", { class: "app-error", text: message || "" }),
  ]);
}

function setupScreen() {
  card([
    el("h2", { text: t("Set up this server") }),
    el("p", { text: t("Create the first account. The setup code is in the server's log.") }),
    form([["code", t("Setup code"), "text", "off"], EMAIL, NAME, NEW_PASSWORD], t("Create the account"), function (v) { return api("POST", "setup", v); }, enter),
  ]);
}

function joinScreen() {
  card([
    el("h2", { text: t("Join the workspace") }),
    el("p", { text: t("Create an account for the email address the invitation was sent to.") }),
    form([NAME, NEW_PASSWORD], t("Create my account"), function (v) {
      v.token = sessionStorage.getItem(INVITE);
      return api("POST", "invitations/register", v);
    }, function (r) {
      sessionStorage.removeItem(INVITE);
      return r.json().then(function (joined) { state.workspace = joined.workspace.id; enter(); });
    }),
    el("p", {}, [el("button", { text: t("I already have an account"), onclick: function () { signIn(); } })]),
  ]);
}

function resetScreen(token) {
  card([
    el("h2", { text: t("Set a new password") }),
    form([NEW_PASSWORD], t("Save the password"), function (v) {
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
      else alert(result.error || t("Could not accept the invitation"));
    });
  });
}

function bar(extra, noSelect) {
  // Someone with access only through workspaces always works in one.
  var none = state.me && state.me.workspaceOnly && state.workspaces.length ? null : el("option", { value: "", text: t("No workspace") });
  var select = el("select", { "aria-label": t("Workspace") }, [none]);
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
  var language = el("select", { "aria-label": t("Language") }, Object.keys(LANGS).map(function (code) {
    var o = el("option", { value: code, text: LANGS[code] });
    if (code === lang) o.selected = true;
    return o;
  }));
  language.addEventListener("change", function () {
    if (!okToLeave()) { language.value = lang; return; }
    state.dirty = false;
    try { localStorage.setItem("kvesto-app-language", language.value); } catch (e) {}
    location.reload();
  });
  var who = state.me ? (state.me.user.name || state.me.user.email || t("You")) : t("Admin key");
  return el("header", { class: "app-bar" }, [
    el("h1", { text: "Kvesto" }),
    state.me && !noSelect ? select : null,
    state.me && !noSelect ? el("button", { text: t("New workspace"), onclick: newWorkspace }) : null,
    state.me ? el("button", { text: t("Team"), onclick: function () { if (okToLeave()) { at(""); team(); } } }) : null,
    state.me && state.options.password ? el("button", { text: t("Account"), onclick: function () { if (okToLeave()) { at(""); account(); } } }) : null,
    extra,
    language,
    el("span", { class: "app-muted", text: who }),
    el("button", { text: t("Sign out"), onclick: signOut }),
  ]);
}

function signOut() {
  if (!okToLeave()) return;
  state.dirty = false;
  sessionStorage.removeItem(KEY);
  // Whichever way they signed in; the one that isn't there answers 404.
  Promise.all([api("POST", "auth/logout"), api("POST", "auth/local/logout")]).finally(function () { location.reload(); });
}

// The second factor of a local account: set up with a code from an authenticator app, turned off with the password
// and a code. The recovery codes are shown once, when it is turned on.
function account() {
  var on = state.me.user.twoFactor;
  var out = el("div");
  var back = function () { return api("GET", "me").then(function (r) { return r.json(); }).then(function (me) { state.me = me; account(); }); };
  var content = [el("h2", { text: t("Your account") })];
  if (on) {
    content.push(el("p", { text: t("Two-step sign-in is on: signing in needs a code from your authenticator app as well as the password.") }));
    content.push(form([["password", t("Password"), "password", "current-password"], ["code", t("Code or recovery code"), "text", "one-time-code"]], t("Turn it off"), function (v) { return api("POST", "auth/local/two-factor/disable", v); }, back));
  } else {
    content.push(el("p", { text: t("Two-step sign-in is off.") }));
    content.push(form([["password", t("Password"), "password", "current-password"]], t("Set up two-step sign-in"), function (v) { return api("POST", "auth/local/two-factor", v); }, function (r) {
      return r.json().then(function (started) {
        out.replaceChildren(
          el("p", { text: t("Add this account to your authenticator app (scan it from the address, or type the key in):") }),
          el("p", {}, [el("a", { href: started.uri, text: started.uri })]),
          el("p", {}, [el("strong", { text: t("Key") + ": " }), el("code", { class: "app-code", text: started.secret })]),
          form([["code", t("Code from the app"), "text", "one-time-code"]], t("Turn on"), function (v) { return api("POST", "auth/local/two-factor/confirm", { enrollment: started.enrollment, code: v.code }); }, function (done) {
            return done.json().then(function (result) {
              out.replaceChildren(
                el("h3", { text: t("Recovery codes") }),
                el("p", { text: t("Keep these somewhere safe. Each one signs you in once if you lose your phone. They are not shown again.") }),
                el("pre", { class: "app-code", text: result.recoveryCodes.join("\n") }),
                el("p", {}, [el("button", { class: "primary", text: t("Done"), onclick: back })]),
              );
            });
          }),
        );
      });
    }));
  }
  content.push(out);
  shell(el("div", { class: "app-card" }, content));
}

function newWorkspace() {
  var name = prompt(t("Workspace name"));
  if (!name) return;
  api("POST", "workspaces", { name: name }).then(function (r) {
    if (!r.ok) return r.json().then(function (e) { alert(e.error || t("Could not create the workspace")); });
    return r.json().then(function (w) { state.workspace = w.id; return start(); });
  });
}

function shell(content, wide, extra, noSelect) {
  clear();
  root.append(bar(extra, noSelect), el("main", { class: wide ? "app-main wide" : "app-main" }, [content]));
}

function list() {
  api("GET", "surveys").then(function (r) {
    if (r.status === 401) return signIn(sessionStorage.getItem(KEY) ? t("That key was not accepted.") : t("Please sign in again."));
    if (!r.ok) return shell(el("p", { class: "app-error", text: t("Could not load the surveys (HTTP {n}).", { n: r.status }) }));
    return r.json().then(function (data) {
      var table = el("table", { class: "app-table" }, [
        el("thead", {}, [el("tr", {}, [t("Survey"), t("Status"), t("Responses"), t("Link"), ""].map(function (h) { return el("th", { text: h }); }))]),
      ]);
      var body = el("tbody");
      var rows = [];
      data.items.forEach(function (s) {
        var link = location.origin + location.pathname.replace(/app\/?$/, "") + "s/" + encodeURIComponent(s.id);
        // A draft saved after the published version has changes that respondents do not see yet.
        var changed = s.publishedVersion && s.publishedAt && s.updatedAt > s.publishedAt;
        var status = !s.publishedVersion ? t("Draft only") : changed ? t("Version {n}, changes not published", { n: s.publishedVersion }) : t("Version {n}", { n: s.publishedVersion });
        var row = el("tr", { "data-survey": s.id }, [
          el("td", { text: s.title }),
          el("td", { class: changed ? "app-changed" : "", text: status }),
          el("td", { text: String(s.responseCount) }),
          el("td", {}, [el("a", { href: link, target: "_blank", rel: "noopener", text: link })]),
          el("td", {}, [el("div", { class: "app-actions" }, [
            el("button", { text: t("Edit"), onclick: function () { edit(s.id); } }),
            el("button", { text: t("Publish"), onclick: function () { publish(s.id); } }),
            el("button", { text: t("Results"), onclick: function () { results(s.id); } }),
            el("button", { class: "danger", text: t("Delete"), onclick: function () { remove(s); } }),
          ])]),
        ]);
        rows.push({ node: row, text: (s.title + " " + s.id).toLowerCase() });
        body.append(row);
      });
      table.append(body);
      var none = el("p", { class: "app-muted", hidden: "", text: t("No survey matches.") });
      var search = el("input", { type: "search", class: "app-search", placeholder: t("Search surveys"), "aria-label": t("Search surveys") });
      search.addEventListener("input", function () {
        var q = search.value.trim().toLowerCase();
        var shown = 0;
        rows.forEach(function (r) { var hit = !q || r.text.indexOf(q) >= 0; r.node.hidden = !hit; if (hit) shown += 1; });
        table.hidden = !shown;
        none.hidden = shown > 0;
      });
      shell(el("div", { class: "app-card" }, [
        el("p", { class: "app-toolbar" }, [el("button", { class: "primary", text: t("New survey"), onclick: newSurvey }), data.items.length ? search : null]),
        data.items.length ? table : el("p", { class: "app-muted", text: t("No surveys yet.") }),
        none,
      ]));
    });
  }).catch(unreachable);
}

// Deleting takes the responses with it, so it asks first.
function remove(survey) {
  if (!confirm(t("Delete the survey \u201C{title}\u201D and all its responses? This cannot be undone.", { title: survey.title }))) return;
  api("DELETE", "surveys/" + encodeURIComponent(survey.id)).then(function (r) {
    if (r.ok) return list();
    return r.json().catch(function () { return {}; }).then(function (e) { alert(e.error || t("Could not delete the survey (HTTP {n}).", { n: r.status })); });
  }).catch(unreachable);
}

function publish(id) {
  api("POST", "surveys/" + encodeURIComponent(id) + "/publish", {}).then(function (r) {
    alert(r.ok ? t("Published: respondents now see this version.") : t("Could not publish (HTTP {n}).", { n: r.status }));
  });
}

// Through start(), so workspaces made or left on the way are up to date.
function back() {
  return el("button", { text: t("Back to surveys"), onclick: function () {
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
    if (!survey) return alert(t("This survey doesn't exist any more."));
    editor(survey, true);
  }, function (e) { alert(t("Could not open the survey ({m}).", { m: e.message })); });
}

// A blank survey or one of the starter templates (M64), each with an id of its own: saving writes to that id.
function newSurvey() {
  var blank = { id: "survey", name: t("Blank survey"), description: t("One empty page."), survey: { schemaVersion: 1, title: t("Untitled survey"), pages: [{ id: "page-1", elements: [] }] } };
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
  shell(el("div", { class: "app-card" }, [el("h2", { text: t("New survey") }), el("ul", { class: "app-choices" }, choices)]), false, back());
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
      if (document.getElementById("editor") === host) mountIn(m.mountEditor, lang === "de" ? m.labelsDe : undefined, survey, stored, caps);
    });
  });
}
function mountIn(mountEditor, labels, survey, stored, caps) {
  var live = stored && !sessionStorage.getItem(KEY) ? K.liveSync({ baseUrl: location.origin, surveyId: survey.id, headers: headers }) : undefined;
  state.mounted = mountEditor(document.getElementById("editor"), {
    survey: survey,
    labels: labels,
    capabilities: caps,
    storage: storage(),
    library: storage(),
    comments: stored ? storage() : undefined,
    versions: stored ? storage() : undefined,
    live: live && {
      send: function (change) { return live.send(change); },
      subscribe: function (listener, onReset, onConnection) {
        return live.subscribe(listener, function () { if (onReset) onReset(); edit(survey.id); }, onConnection);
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
    if (document.getElementById("results") === host) state.mounted = m.mountDashboard(host, Object.assign(props, { labels: lang === "de" ? m.labelsDe : undefined }, extra));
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
