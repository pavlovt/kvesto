// Checks the survey, then copies it and Kvesto's browser bundle next to the page.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { SurveySchema } from "kvesto";

const require = createRequire(import.meta.url);
const file = "surveys/{{surveyFile}}";
const result = SurveySchema.safeParse(JSON.parse(readFileSync(file, "utf8")));
if (!result.success) {
  for (const issue of result.error.issues) console.error(`${file}: ${issue.path.join(".") || "(survey)"}: ${issue.message}`);
  process.exit(1);
}

mkdirSync("public/vendor", { recursive: true });
writeFileSync("public/survey.json", JSON.stringify(result.data));
copyFileSync(require.resolve("kvesto/browser"), "public/vendor/kvesto.min.js");
copyFileSync(require.resolve("kvesto/styles.css"), "public/vendor/kvesto.css");
{{#if editor}}
copyFileSync(require.resolve("@kvesto/editor/standalone"), "public/vendor/kvesto-editor.js");
{{/if}}
{{#if dashboard}}
copyFileSync(require.resolve("@kvesto/dashboard/standalone"), "public/vendor/kvesto-dashboard.js");
{{/if}}
console.log(`Built public/ from ${file}`);
