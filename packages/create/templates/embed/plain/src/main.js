import { mountSurvey } from "kvesto";
{{#if server}}
import { httpStorage } from "kvesto";
{{/if}}
import "kvesto/styles.css";
import survey from "../surveys/{{surveyFile}}";
{{#if server}}

// Answers go to the Kvesto server through the /api proxy set in vite.config.js (run `{{run}} server`).
const storage = httpStorage({ baseUrl: "/api" });
{{/if}}

mountSurvey(document.getElementById("app"), {
  survey,
{{#if server}}
  storage,
{{/if}}
  onComplete: ({ response }) => console.log("answers", response.answers),
});
