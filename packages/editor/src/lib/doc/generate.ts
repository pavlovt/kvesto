/**
 * AI-assisted authoring (M65). The host supplies `generate` (usually a call to a language model); the editor never
 * trusts what comes back: it is parsed as JSON and checked by the survey schema before it enters the document, and it
 * enters as one command, so one undo takes it out again.
 */
import { SURVEY_SCHEMA_VERSION, surveyJsonSchema, SurveySchema, type ElementInput, type SurveyInput } from "@kvesto/core";
import type { SurveyDocument } from "./document.js";
import { translate, type Translate } from "../labels.js";

export interface GenerateRequest {
  /** `survey`: write a whole survey from the description. `questions`: suggest questions to add to this one. */
  kind: "survey" | "questions";
  /** What the author typed (may be empty for `questions`). */
  prompt: string;
  /** The survey being edited, for context. Suggested questions should fit it and not repeat what it asks. */
  survey: SurveyInput;
  /** The JSON Schema of a survey document, for the model's instructions. */
  schema: Record<string, unknown>;
  /** What to return, in a sentence, for a model prompt. */
  expects: string;
}

/**
 * Turns a request into a survey (for `survey`) or a list of elements (for `questions`): as JSON text, such as a model's
 * reply (a fenced code block is fine), or as an already parsed value.
 */
export type GenerateFn = (request: GenerateRequest) => Promise<unknown> | unknown;

export type GenerateResult = { ok: true; ids: string[] } | { ok: false; errors: string[] };

const EXPECTS = {
  survey: "One JSON object: a complete survey document that matches the schema.",
  questions: 'A JSON array of question elements (or { "elements": [...] }) that match the schema\'s element definitions, with ids not used in the survey.',
};

/** The JSON in a model's reply: the whole text, the first fenced code block, or from the first `{` or `[`. */
export function readGenerated(output: unknown, t: Translate = translate): unknown {
  if (typeof output !== "string") return output;
  const fenced = /```(?:json)?\s*\n([\s\S]*?)```/i.exec(output);
  const text = (fenced ? fenced[1]! : output).trim();
  try {
    return JSON.parse(text);
  } catch (e) {
    const start = text.search(/[[{]/);
    if (start > 0) {
      try {
        return JSON.parse(text.slice(start));
      } catch {
        // fall through to the first error
      }
    }
    throw new Error(t("generate.notJson", { message: (e as Error).message }));
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function elementsOf(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (isObject(value)) {
    for (const key of ["elements", "questions"]) if (Array.isArray(value[key])) return value[key] as unknown[];
    if (typeof value.type === "string") return [value];
  }
  return null;
}

const issues = (error: { issues: { path: PropertyKey[]; message: string }[] }, t: Translate) =>
  error.issues.slice(0, 20).map((i) => `${i.path.map(String).join(".") || t("generate.rootPath")}: ${i.message}`);

/** Ask `generate`, check the answer and apply it to `doc` as one undoable command. The document is untouched on any error. */
export async function generateInto(doc: SurveyDocument, generate: GenerateFn, kind: GenerateRequest["kind"], prompt: string, t: Translate = translate): Promise<GenerateResult> {
  let value: unknown;
  try {
    value = readGenerated(await generate({ kind, prompt, survey: doc.survey, schema: surveyJsonSchema(), expects: EXPECTS[kind] }), t);
  } catch (e) {
    return { ok: false, errors: [e instanceof Error ? e.message : String(e)] };
  }

  if (kind === "survey") {
    if (!isObject(value) || !Array.isArray(value.pages)) return { ok: false, errors: [t("generate.notSurvey")] };
    // The survey keeps its id, as with a template, so saving doesn't write over another survey.
    const survey = { schemaVersion: SURVEY_SCHEMA_VERSION, ...value, id: doc.survey.id } as SurveyInput;
    const parsed = SurveySchema.safeParse(survey);
    if (!parsed.success) return { ok: false, errors: issues(parsed.error, t) };
    doc.run("Generate survey", () => structuredClone(survey));
    doc.select(null);
    return { ok: true, ids: [] };
  }

  const list = elementsOf(value);
  if (!list?.length) return { ok: false, errors: [t("generate.noQuestions")] };
  if (!list.every((el) => isObject(el) && typeof el.type === "string")) return { ok: false, errors: [t("generate.needType")] };
  // A model may leave ids out; fresh ones are made from the type.
  const elements = list.map((el, i) => {
    const e = el as Record<string, unknown>;
    return { ...e, id: typeof e.id === "string" && e.id ? e.id : `${e.type}${i + 1}` } as ElementInput;
  });
  let errors: string[] = [];
  const ids = doc.addElements(elements, {
    label: elements.length === 1 ? "Add suggested question" : "Add suggested questions",
    check: (survey) => {
      const parsed = SurveySchema.safeParse(survey);
      if (!parsed.success) errors = issues(parsed.error, t);
      return parsed.success;
    },
  });
  if (!ids) return { ok: false, errors: errors.length ? errors : [t("generate.noPage")] };
  return { ok: true, ids };
}
