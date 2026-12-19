import { toJSONSchema } from "zod";
import { SURVEY_SCHEMA_VERSION, SurveySchema } from "./schemas.js";

type Json = Record<string, unknown>;
const DEFS = "#/$defs/";
/** A generated definition (`__schema12`) shorter than this, or used once, is written in place of its references: a name costs more than it saves. */
const INLINE_BELOW = 60;

const refOf = (node: unknown): string | undefined => {
  const ref = (node as Json | null)?.$ref;
  return typeof ref === "string" && ref.startsWith(DEFS) ? ref.slice(DEFS.length) : undefined;
};

/** The names of the definitions that `node` refers to, and how often. */
function countRefs(node: unknown, counts = new Map<string, number>()): Map<string, number> {
  const name = refOf(node);
  if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  if (node && typeof node === "object") for (const v of Object.values(node)) countRefs(v, counts);
  return counts;
}

/**
 * Zod names the definitions it makes for reused schemas `__schema0`, `__schema1`… (the ones with an `id` keep it). Those
 * that are a few bytes, or used once, are written in place, and the definitions nothing refers to any more are dropped.
 */
function tidyDefinitions(schema: Json): Json {
  const defs = schema.$defs as Record<string, Json> | undefined;
  if (!defs) return schema;
  const refs = countRefs(schema);
  const small = new Set(Object.keys(defs).filter((name) => name.startsWith("__schema") && (JSON.stringify(defs[name]).length < INLINE_BELOW || refs.get(name) === 1)));
  const inline = (node: unknown, open: Set<string>): unknown => {
    if (Array.isArray(node)) return node.map((n) => inline(n, open));
    if (!node || typeof node !== "object") return node;
    const name = refOf(node);
    const { $ref: _ref, ...rest } = node as Json;
    if (name && small.has(name) && !open.has(name)) return { ...(inline(defs[name], new Set(open).add(name)) as Json), ...(inline(rest, open) as Json) };
    return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, inline(v, open)]));
  };
  const inlined = inline(schema, new Set()) as Json;
  const out = inlined.$defs as Record<string, Json>;
  // Keep only what the schema reaches from its root.
  const reached = new Set<string>();
  const visit = (node: unknown) => {
    for (const name of countRefs(node).keys()) {
      if (reached.has(name) || !out[name]) continue;
      reached.add(name);
      visit(out[name]);
    }
  };
  visit({ ...inlined, $defs: undefined });
  for (const name of Object.keys(out)) if (!reached.has(name)) delete out[name];
  return inlined;
}

/** Where the published JSON Schema can be fetched (use it as `"$schema"` in survey files). */
export const SURVEY_JSON_SCHEMA_URL = "https://cdn.jsdelivr.net/npm/@kvesto/schema/dist/survey.schema.json";

/**
 * The survey JSON format as a JSON Schema (draft 2020-12), generated from the
 * Zod schemas. It describes survey JSON as authored, so fields with defaults
 * are optional.
 *
 * It checks structure and types. Cross-field rules (unique ids, conditions
 * that refer only to earlier questions, min <= max) are only enforced by
 * `SurveySchema` and `migrateSurvey`.
 */
export function surveyJsonSchema(): Record<string, unknown> {
  // `reused: "ref"` writes a schema that is used in several places once, under `$defs`, instead of in each place.
  const schema = tidyDefinitions(toJSONSchema(SurveySchema, { io: "input", target: "draft-2020-12", reused: "ref" }) as Json);
  return {
    $schema: schema.$schema,
    $id: SURVEY_JSON_SCHEMA_URL,
    title: `Kvesto survey (schemaVersion ${SURVEY_SCHEMA_VERSION})`,
    ...schema,
  };
}
