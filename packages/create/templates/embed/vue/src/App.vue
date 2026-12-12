<script setup>
import { Survey } from "@kvesto/vue";
{{#if server}}
import { httpStorage } from "kvesto";
{{/if}}
import survey from "../surveys/{{surveyFile}}";
{{#if server}}

// Answers go to the Kvesto server through the /api proxy set in vite.config.js (run `{{run}} server`).
const storage = httpStorage({ baseUrl: "/api" });
{{/if}}

const done = ({ response }) => console.log("answers", response.answers);
</script>

<template>
{{#if server}}
  <Survey :survey="survey" :options="{ storage }" @complete="done" />
{{/if}}
{{#unless server}}
  <Survey :survey="survey" @complete="done" />
{{/unless}}
</template>
