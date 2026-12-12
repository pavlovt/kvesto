{{#if editor}}
import { mountEditor } from "./vendor/kvesto-editor.js";
{{/if}}
{{#if dashboard}}
import { mountDashboard } from "./vendor/kvesto-dashboard.js";
{{/if}}

const survey = await (await fetch("survey.json")).json();
{{#if editor}}

// Edit the survey, then copy its JSON (the JSON tab) into surveys/{{surveyFile}}.
mountEditor(document.getElementById("editor"), { survey });
{{/if}}
{{#if dashboard}}

// The page keeps its answers in this browser. Use httpStorage with a server to read real ones.
const storage = Kvesto.localStorageStorage();
await storage.saveSurvey(survey);
mountDashboard(document.getElementById("results"), { storage, surveyId: survey.id });
{{/if}}
