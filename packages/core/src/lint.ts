/**
 * Lint: things the schema allows but people regret. The same rules run in the CLI (`kvesto lint`) and in the
 * editor's issues panel, so both report the same issues for the same survey. `severity` is `warning` for
 * something likely to be a mistake and `hint` for a survey-design suggestion.
 */
import { isQuestion, textOf, type Condition, type Page, type Survey } from "@kvesto/schema";
import { resolveChoiceLists } from "@kvesto/schema";

export interface LintIssue {
  /** The rule that found it: `image-alt`, `unreachable`, `never-true`, `required-hidden`, `long-survey`, `unbalanced-rating`, `no-none-option`, `wide-matrix`, `unknown-action`. */
  rule: LintRule;
  severity: "warning" | "hint";
  message: string;
  /** The element (question, panel or image) it is about. */
  elementId?: string;
  pageId?: string;
  /** Where it is in the survey JSON, for linking to it. */
  path: (string | number)[];
}

export type LintRule = "image-alt" | "unreachable" | "never-true" | "required-hidden" | "long-survey" | "unbalanced-rating" | "no-none-option" | "wide-matrix" | "unknown-action";

export interface LintOptions {
  /** A survey with more questions than this is "very long". Default 50. */
  maxQuestions?: number;
  /** A matrix with more columns than this is too wide for a phone. Default 5. */
  maxMatrixColumns?: number;
  /**
   * The host functions the page registers (`createSurvey({ actions })`). With it, a trigger that calls another name
   * is reported (the runner refuses to start such a survey). Without it nothing is known, so no name is checked.
   */
  actions?: readonly string[];
}

type Loose = Record<string, unknown>;

/** What a condition can say about a question: the values it can take. */
interface Domain {
  values?: Set<string>;
  range?: [number, number];
}

const eqKey = (v: unknown) => String(v);

/**
 * Can this condition never be true? Only the clear cases are found: a choice that the question doesn't offer, a
 * number outside a rating's scale, all-of two different values for one question, any-of conditions that are all
 * impossible. Expressions are left alone.
 */
function neverTrue(c: Condition, domains: Map<string, Domain>): boolean {
  if ("expr" in c) return false;
  if ("all" in c) {
    if (c.all.some((x) => neverTrue(x, domains))) return true;
    // Two different `eq` on the same question.
    const eqs = c.all.filter((x): x is Extract<Condition, { question: string }> => "question" in x && x.op === "eq" && !x.row && !x.scope);
    const seen = new Map<string, string>();
    for (const e of eqs) {
      const prev = seen.get(e.question);
      if (prev !== undefined && prev !== eqKey(e.value)) return true;
      seen.set(e.question, eqKey(e.value));
    }
    return false;
  }
  if ("any" in c) return c.any.every((x) => neverTrue(x, domains));
  if ("not" in c) return false;
  if (c.row || c.scope) return false;
  const d = domains.get(c.question);
  if (!d) return false;
  const given = c.value;
  if (d.values && (c.op === "eq" || c.op === "in")) {
    const wanted = (Array.isArray(given) ? given : [given]).map(eqKey);
    return wanted.length > 0 && wanted.every((w) => !d.values!.has(w));
  }
  if (d.range && typeof given === "number") {
    const [lo, hi] = d.range;
    if (c.op === "eq") return given < lo || given > hi;
    if (c.op === "gt") return given >= hi;
    if (c.op === "gte") return given > hi;
    if (c.op === "lt") return given <= lo;
    if (c.op === "lte") return given < lo;
  }
  return false;
}

/** The values each question can have, for the questions where that is known. */
function domainsOf(survey: Survey): Map<string, Domain> {
  const out = new Map<string, Domain>();
  const walk = (elements: readonly Loose[]) => {
    for (const el of elements) {
      if (Array.isArray(el.elements)) walk(el.elements as Loose[]);
      else if ((el.type === "single-choice" || el.type === "dropdown") && Array.isArray(el.choices) && !el.choicesFrom && !el.other) {
        out.set(el.id as string, { values: new Set((el.choices as { value: string }[]).map((c) => c.value)) });
      } else if (el.type === "rating") out.set(el.id as string, { range: [el.min as number, el.max as number] });
    }
  };
  for (const p of survey.pages) walk(p.elements as unknown as Loose[]);
  return out;
}

export function lintSurvey(source: Survey, options: LintOptions = {}): LintIssue[] {
  const survey = resolveChoiceLists(source);
  const issues: LintIssue[] = [];
  const domains = domainsOf(survey);
  const never = (c: Condition | undefined) => c !== undefined && neverTrue(c, domains);
  const add = (issue: LintIssue) => issues.push(issue);

  let questions = 0;
  survey.pages.forEach((page: Page, pageIndex) => {
    const pagePath = ["pages", pageIndex];
    const pageHidden = never(page.visibleIf);
    if (pageHidden) {
      add({ rule: "unreachable", severity: "warning", pageId: page.id, path: [...pagePath, "visibleIf"], message: `Page "${page.id}" can never be shown: its condition can never be true.` });
    }
    const walk = (elements: readonly Loose[], path: (string | number)[], hidden: boolean) => {
      elements.forEach((el, i) => {
        const at = [...path, i];
        const id = el.id as string;
        const own = never(el.visibleIf as Condition | undefined);
        if (own) {
          add({ rule: "unreachable", severity: "warning", pageId: page.id, elementId: id, path: [...at, "visibleIf"], message: `"${id}" can never be shown: its condition can never be true.` });
        }
        const cannotShow = hidden || own;
        if (el.type === "image" && textOf(el.alt as Parameters<typeof textOf>[0]).trim() === "") {
          add({ rule: "image-alt", severity: "warning", pageId: page.id, elementId: id, path: [...at, "alt"], message: `Image "${id}" has no alt text. Describe it, or leave it empty only if it is purely decorative.` });
        }
        if (el.type === "panel") {
          walk(el.elements as Loose[], [...at, "elements"], cannotShow);
          return;
        }
        if (!isQuestion(el as never)) return;
        questions++;
        if (el.required === true && cannotShow) {
          add({ rule: "required-hidden", severity: "warning", pageId: page.id, elementId: id, path: [...at, "required"], message: `"${id}" is required, but it sits where it can never be shown.` });
        }
        for (const key of ["requiredIf", "enableIf", "resetIf"] as const) {
          if (never(el[key] as Condition | undefined)) {
            add({ rule: "never-true", severity: "warning", pageId: page.id, elementId: id, path: [...at, key], message: `The ${key} condition of "${id}" can never be true.` });
          }
        }
        if (el.type === "rating") {
          const points = (el.max as number) - (el.min as number) + 1;
          if (points % 2 === 0 && !(el.metric === "likert" || el.metric === "csat" || el.metric === "ces")) {
            add({ rule: "unbalanced-rating", severity: "hint", pageId: page.id, elementId: id, path: at, message: `"${id}" has ${points} points, so there is no neutral middle. Use an odd number unless you want to force a side.` });
          }
        }
        if (el.type === "multiple-choice" && Array.isArray(el.choices) && !el.choicesFrom) {
          const choices = el.choices as { exclusive?: boolean }[];
          if (choices.length > 1 && !el.other && !choices.some((c) => c.exclusive)) {
            add({ rule: "no-none-option", severity: "hint", pageId: page.id, elementId: id, path: at, message: `"${id}" is a multiple-choice question with no "None of the above" or "Other" option, so people who match none can't answer honestly.` });
          }
        }
        if (el.type === "matrix" && Array.isArray(el.columns) && el.columns.length > (options.maxMatrixColumns ?? 5)) {
          add({ rule: "wide-matrix", severity: "hint", pageId: page.id, elementId: id, path: [...at, "columns"], message: `"${id}" has ${el.columns.length} columns: it will not fit on a phone. Use fewer columns or separate questions.` });
        }
      });
    };
    walk(page.elements as unknown as Loose[], [...pagePath, "elements"], pageHidden);
  });

  // Conditions outside the pages.
  (survey.triggers ?? []).forEach((t, i) => {
    if (never(t.when)) add({ rule: "never-true", severity: "warning", path: ["triggers", i, "when"], message: `Trigger ${i + 1} can never run: its condition can never be true.` });
  });
  if (options.actions) {
    const known = new Set(options.actions);
    (survey.triggers ?? []).forEach((t, i) => {
      if (t.action.type === "call" && !known.has(t.action.name)) {
        const names = options.actions!.length ? `Registered: ${options.actions!.join(", ")}.` : "No actions are registered.";
        add({ rule: "unknown-action", severity: "warning", path: ["triggers", i, "action", "name"], message: `Trigger ${i + 1} calls "${t.action.name}", which the page doesn't register. ${names}` });
      }
    });
  }
  (survey.endScreens ?? []).forEach((s, i) => {
    if (s.when && never(s.when)) add({ rule: "never-true", severity: "warning", path: ["endScreens", i, "when"], message: `End screen "${s.id}" can never be shown: its condition can never be true.` });
  });

  const max = options.maxQuestions ?? 50;
  if (questions > max) {
    add({ rule: "long-survey", severity: "hint", path: ["pages"], message: `"${textOf(survey.title) || survey.id}" has ${questions} questions. Surveys that long lose respondents: aim for under ${max}, or split it.` });
  }
  return issues;
}
