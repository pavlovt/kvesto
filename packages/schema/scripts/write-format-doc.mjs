// Writes docs/guide/format.md from the built schema and format-examples.mjs. Runs after write-json-schema.mjs.
import { writeFileSync } from "node:fs";
import { surveyJsonSchema } from "../dist/index.js";
import { formatDoc } from "./format-doc.mjs";

writeFileSync(new URL("../../../docs/guide/format.md", import.meta.url), formatDoc(surveyJsonSchema()));
