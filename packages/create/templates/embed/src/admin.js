{{#if editor}}
import { mountEditor } from "@kvesto/editor/standalone";
{{/if}}
{{#if dashboard}}
import { mountDashboard } from "@kvesto/dashboard/standalone";
{{/if}}
import { {{#if server}}httpStorage{{/if}}{{#unless server}}localStorageStorage{{/unless}} } from "kvesto";
import survey from "../surveys/{{surveyFile}}";
{{#if editor}}

// Edit the survey, then copy its JSON (the JSON tab) into surveys/{{surveyFile}}.
mountEditor(document.getElementById("editor"), { survey });
{{/if}}
{{#if dashboard}}

{{#if server}}
// Results come from the server, and reading them needs the admin key from server/.env. It is asked for once and kept in
// this tab only (sessionStorage), never in a file.
const key = sessionStorage.getItem("kvesto-admin-key") ?? prompt("Admin key (from server/.env)");
if (key) sessionStorage.setItem("kvesto-admin-key", key);
const storage = httpStorage({ baseUrl: "/api", headers: key ? { authorization: `Bearer ${key}` } : {} });
{{/if}}
{{#unless server}}
// With no server there is nothing stored; the dashboard reads this browser's storage.
const storage = localStorageStorage();
{{/unless}}
mountDashboard(document.getElementById("results"), { storage, surveyId: survey.id });
{{/if}}
