import { createRoot } from "react-dom/client";
import { Survey } from "@kvesto/react";
{{#if server}}
import { httpStorage } from "kvesto";
{{/if}}
import "kvesto/styles.css";
import survey from "../surveys/{{surveyFile}}";
{{#if server}}

// Answers go to the Kvesto server through the /api proxy set in vite.config.js (run `{{run}} server`).
const storage = httpStorage({ baseUrl: "/api" });
{{/if}}

createRoot(document.getElementById("app")).render(
  <Survey
    survey={survey}
{{#if server}}
    storage={storage}
{{/if}}
    onComplete={({ response }) => console.log("answers", response.answers)}
  />,
);
