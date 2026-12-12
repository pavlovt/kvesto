<script>
  import { survey as show } from "@kvesto/svelte";
{{#if server}}
  import { httpStorage } from "kvesto";
{{/if}}
  import survey from "../surveys/{{surveyFile}}";
{{#if server}}

  // Answers go to the Kvesto server through the /api proxy set in vite.config.js (run `{{run}} server`).
  const storage = httpStorage({ baseUrl: "/api" });
{{/if}}
</script>

{{#if server}}
<div use:show={{ survey, options: { storage }, oncomplete: ({ response }) => console.log("answers", response.answers) }}></div>
{{/if}}
{{#unless server}}
<div use:show={{ survey, oncomplete: ({ response }) => console.log("answers", response.answers) }}></div>
{{/unless}}
