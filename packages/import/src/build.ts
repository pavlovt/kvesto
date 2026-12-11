import { SurveySchema, type Survey, type SurveyInput } from "@kvesto/core";

/** Something the import couldn't take over as it was: where it is in the file, and what happened to it. */
export interface ImportIssue {
  /** The sheet it is on (an `.xlsx` file). */
  sheet?: string;
  /** The row number as the spreadsheet shows it (the header is row 1). */
  row?: number;
  message: string;
}

export interface ImportResult {
  /** A valid survey, ready for the editor. */
  survey: Survey;
  /** What the file was read as. */
  format: "xlsform" | "questions";
  issues: ImportIssue[];
}

/** Where each element came from, for issues found once the survey is put together. */
export type Origins = Map<string, { sheet?: string; row?: number }>;

/** A readable id from any text: `How old are you?` → `how-old-are-you`. */
export function slug(text: string, fallback = "q"): string {
  const s = text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return s || fallback;
}

/** Hands out ids that are valid and not used yet. */
export class Ids {
  private used = new Set<string>();
  take(wanted: string, fallback = "q"): string {
    const base = /^[A-Za-z0-9_-]{1,100}$/.test(wanted) ? wanted : slug(wanted, fallback);
    let id = base;
    for (let n = 2; this.used.has(id); n++) id = `${base}${n}`;
    this.used.add(id);
    return id;
  }
}

/** Yes, true, 1, x (and XLSForm's `true()`). */
export const truthy = (s: string | undefined) => /^(yes|y|true|true\(\)|1|x|✓)$/i.test((s ?? "").trim());

/** Keys that can be left out of an element without losing the element itself. */
const DROPPABLE = new Set(["visibleIf", "requiredIf", "enableIf", "validators", "defaultValue", "defaultExpr", "count", "readOnly"]);

/**
 * Checks the survey and, where the schema refuses a condition, rule or default (one that refers to a later question,
 * say), leaves that part out and reports it. Throws when the survey still isn't valid.
 */
export function finish(input: SurveyInput, origins: Origins, issues: ImportIssue[]): Survey {
  const survey = structuredClone(input) as unknown as Record<string, unknown>;
  for (let round = 0; round < 50; round++) {
    const parsed = SurveySchema.safeParse(survey);
    if (parsed.success) return parsed.data;
    let dropped = false;
    for (const issue of parsed.error.issues) {
      const path = issue.path as (string | number)[];
      // The deepest key on the path that can be dropped, and the element that holds it.
      let holder: Record<string, unknown> | null = null;
      let key: string | number | null = null;
      let element: Record<string, unknown> | null = null;
      let node: unknown = survey;
      for (let i = 0; i < path.length && node && typeof node === "object"; i++) {
        const k = path[i]!;
        const obj = node as Record<string, unknown>;
        if (typeof obj.type === "string" && typeof obj.id === "string") element = obj;
        if (typeof k === "string" && DROPPABLE.has(k)) {
          holder = obj;
          key = k;
          break;
        }
        if (k === "variables" && typeof path[i + 1] === "number") {
          holder = obj;
          key = path[i + 1]!;
          break;
        }
        node = obj[k as string];
      }
      if (holder === null || key === null) continue;
      if (typeof key === "number") {
        const variables = holder.variables as { name: string }[];
        const removed = variables.splice(key, 1)[0];
        if (!variables.length) delete holder.variables;
        issues.push({ ...origins.get(`$${removed?.name}`), message: `The calculation "${removed?.name}" was left out: ${issue.message}` });
      } else {
        delete holder[key];
        const id = element ? String(element.id) : "";
        const what = key === "visibleIf" || key === "requiredIf" || key === "enableIf" ? "condition" : key === "validators" ? "constraint" : key === "count" ? "repeat count" : key === "readOnly" ? "read-only setting" : "default";
        issues.push({ ...origins.get(id), message: `The ${what} of "${id}" was left out: ${issue.message}` });
      }
      dropped = true;
      break; // paths after this one may have moved
    }
    if (!dropped) {
      const first = parsed.error.issues[0]!;
      throw new Error(`The imported survey isn't valid: ${first.path.join(".") || "(survey)"}: ${first.message}`);
    }
  }
  throw new Error("The imported survey isn't valid");
}
