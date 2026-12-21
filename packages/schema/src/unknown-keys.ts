/**
 * Properties of a survey that the format doesn't have. Zod drops a key it doesn't know, so `"isRequired": true` is
 * accepted and does nothing. `findUnknownKeys` walks the raw document alongside `SurveySchema` and lists those keys,
 * with a did-you-mean, so `kvesto validate`, `validate_survey` and the editor can warn. It reads Zod's own
 * definitions (nothing is added to the schemas) and works on a document that isn't valid.
 *
 * It follows the schema's strictness: only plain objects report. A loose object (custom questions, `settings`)
 * accepts any key, and a strict one (conditions) already fails validation on an extra key.
 */
import type * as z from "zod";
import { closest } from "./explain.js";
import { SURVEY_LIMITS } from "./limits.js";
import { SurveySchema } from "./schemas.js";

export interface UnknownKey {
  path: (string | number)[];
  key: string;
  suggestion?: string;
  message: string;
}

type Schema = z.core.$ZodType;
/** The parts of a Zod definition read here (Zod types them per class; the `type` tells which are there). */
interface Def {
  type: string;
  innerType?: Schema;
  in?: Schema;
  out?: Schema;
  element?: Schema;
  valueType?: Schema;
  shape?: Record<string, Schema>;
  catchall?: unknown;
  options?: Schema[];
  values?: unknown[];
}
const defOf = (s: Schema) => s._zod.def as unknown as Def;

/** Names people (and models) use for the keys Kvesto calls something else. The first one allowed at that place wins. */
const KEY_ALIASES: Record<string, string[]> = {
  isRequired: ["required"],
  mandatory: ["required"],
  isAllRowRequired: ["required"],
  text: ["label", "title"],
  label: ["title"],
  title: ["label"],
  name: ["id", "value"],
  questions: ["elements"],
  options: ["choices"],
  answers: ["choices"],
  hasOther: ["other"],
  colCount: ["columns"],
  rateMin: ["min"],
  rateMax: ["max"],
  minRateDescription: ["lowLabel"],
  maxRateDescription: ["highLabel"],
  inputMask: ["mask"],
  completedHtml: ["completedText"],
  msg: ["message"],
};

function suggest(key: string, allowed: string[]): string | undefined {
  const alias = Object.hasOwn(KEY_ALIASES, key) ? KEY_ALIASES[key]!.find((a) => allowed.includes(a)) : undefined;
  if (alias) return alias;
  const same = allowed.find((a) => a.toLowerCase() === key.toLowerCase());
  if (same) return same;
  // Short keys are close to every other short key.
  return key.length > 3 ? closest(key, allowed) : undefined;
}

/** Look through optional, default, lazy and the like, to the schema that checks the value. */
function unwrap(s: Schema): Schema {
  for (;;) {
    const d = defOf(s);
    switch (d.type) {
      case "optional":
      case "nullable":
      case "default":
      case "prefault":
      case "readonly":
      case "catch":
      case "nonoptional":
        s = d.innerType!;
        break;
      // Read the cached schema: `def.getter()` would build a new one on every call.
      case "lazy":
        s = (s._zod as unknown as { innerType: Schema }).innerType;
        break;
      // `SurveySchema` is a preprocess (a transform) piped into the schema.
      case "pipe":
        s = defOf(d.in!).type === "transform" ? d.out! : d.in!;
        break;
      default:
        return s;
    }
  }
}

/** The fields of an object schema that must hold one value (`type: "text"`): what tells union options apart. Optional ones don't count. */
const literalFields = new WeakMap<Schema, [string, Schema][]>();
function literalsOf(object: Schema): [string, Schema][] {
  let list = literalFields.get(object);
  if (!list) {
    list = Object.entries(defOf(object).shape!)
      .filter(([, f]) => ["literal", "template_literal"].includes(defOf(f).type));
    literalFields.set(object, list);
  }
  return list;
}

function matchesLiteral(field: Schema, value: unknown): boolean {
  const d = defOf(field);
  if (d.type === "literal") return d.values!.includes(value);
  const pattern = (field._zod as unknown as { pattern?: RegExp }).pattern;
  return typeof value === "string" && (pattern?.test(value) ?? true);
}

/** The options of a union, with those of unions inside it. */
function flatten(options: Schema[]): Schema[] {
  return options.flatMap((o) => {
    const s = unwrap(o);
    return defOf(s).type === "union" ? flatten(defOf(s).options!) : [s];
  });
}

/**
 * The option a raw value was meant for, without parsing it (it may be invalid): of the right kind, not ruled out by
 * a `type` that names another option, and with the fewest keys it doesn't have. Undefined when none is left.
 */
function pickOption(options: Schema[], raw: object): Schema | undefined {
  let best: Schema | undefined;
  let bestScore = Infinity;
  for (const option of flatten(options)) {
    const d = defOf(option);
    let score: number;
    if (Array.isArray(raw)) {
      if (d.type !== "array") continue;
      score = 0;
    } else if (d.type === "record") score = 0;
    else if (d.type === "object") {
      const values = raw as Record<string, unknown>;
      if (literalsOf(option).some(([k, f]) => !matchesLiteral(f, values[k]))) continue;
      score = Object.keys(values).filter((k) => !Object.hasOwn(d.shape!, k)).length;
    } else continue;
    if (score < bestScore) [best, bestScore] = [option, score];
  }
  return best;
}

function walk(schema: Schema, raw: unknown, path: (string | number)[], out: UnknownKey[]): void {
  if (typeof raw !== "object" || raw === null || path.length > SURVEY_LIMITS.jsonDepth) return;
  const s = unwrap(schema);
  const d = defOf(s);
  switch (d.type) {
    case "array":
      if (Array.isArray(raw)) raw.forEach((v, i) => walk(d.element!, v, [...path, i], out));
      break;
    case "record":
      if (!Array.isArray(raw)) for (const [k, v] of Object.entries(raw)) walk(d.valueType!, v, [...path, k], out);
      break;
    case "object": {
      if (Array.isArray(raw)) break;
      const shape = d.shape!;
      for (const [key, value] of Object.entries(raw)) {
        if (Object.hasOwn(shape, key)) walk(shape[key]!, value, [...path, key], out);
        else if (d.catchall === undefined) {
          const suggestion = suggest(key, Object.keys(shape));
          out.push({
            path: [...path, key],
            key,
            ...(suggestion ? { suggestion } : {}),
            message: `unknown property "${key}" (ignored)${suggestion ? `: did you mean "${suggestion}"?` : ""}`,
          });
        }
      }
      break;
    }
    case "union": {
      const option = pickOption(d.options!, raw);
      if (option) walk(option, raw, path, out);
      break;
    }
  }
}

/** The properties of a survey document that the format doesn't have and that are therefore ignored. */
export function findUnknownKeys(raw: unknown): UnknownKey[] {
  const out: UnknownKey[] = [];
  walk(SurveySchema, raw, [], out);
  return out;
}
