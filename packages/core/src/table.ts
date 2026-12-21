/**
 * Responses as a table: one column per answer part (matrix rows, grid cells,
 * multi-text fields and repeat items get their own columns), and filters over
 * responses. Used by the dashboard's table view and by exports.
 */
import { labelsFor } from "./i18n.js";
import { own, setOwn, OTHER_SUFFIX, otherKey, allQuestions, localizeSurvey, textOf, walkElements, type Condition, type Question, type Survey, type SurveyResponse } from "@kvesto/schema";
import { evaluateCondition, repeatItems } from "./logic.js";
import { formatAnswer } from "./piping.js";

export interface ResponseColumn {
  /** Stable key: `q`, `matrix.row`, `grid.row.column`, `multi.field`, `panel.1.q` (repeat items count from 1). */
  key: string;
  /** Header text: the question title, with the part after it. */
  label: string;
  questionId: string;
  /** For answers inside a repeating panel: the panel (the outermost one, when they are nested) and the item. */
  repeat?: { panelId: string; index: number };
  /** For answers inside a repeating panel that is inside another: the inner panel and its item. */
  inner?: { panelId: string; index: number };
}

/**
 * The answer columns of a survey. Repeating panels get one set of columns per
 * item, up to the most items any of `responses` has.
 */
export function responseColumns(survey: Survey, responses: SurveyResponse[] = [], locale?: string): ResponseColumn[] {
  const s = localizeSurvey(survey, locale);
  /** The repeating panels around each question, outermost first. */
  const chainOf = new Map<string, string[]>();
  walkElements(s, (el, at) => {
    if (at.repeats) chainOf.set(el.id, at.repeats);
  });
  const labels = labelsFor(locale);
  const partsOf = (q: Question): { key: string; label: string }[] => {
    const title = textOf(q.title);
    switch (q.type) {
      case "matrix":
        return q.rows.map((r) => ({ key: r.value, label: `${title}: ${textOf(r.label)}` }));
      case "grid": {
        // Rows respondents added: one set of columns for each row key found in the responses.
        const declared = new Set(q.rows.map((r) => r.value));
        const added = q.addRows
          ? [...new Set(responses.flatMap((r) => { const v = own(r.answers, q.id); return v && typeof v === "object" && !Array.isArray(v) ? Object.keys(v).filter((k) => !declared.has(k)) : []; }))]
          : [];
        const rows = [...q.rows.map((r) => ({ value: r.value, label: textOf(r.label) })), ...added.map((k, i) => ({ value: k, label: labels.gridRow.replace("{n}", String(i + 1)) }))];
        return rows.flatMap((r) => q.columns.map((c) => ({ key: `${r.value}.${c.value}`, label: `${title}: ${r.label} / ${textOf(c.label)}` })));
      }
      case "multi-text":
        return q.items.map((i) => ({ key: i.value, label: `${title}: ${textOf(i.label)}` }));
      case "constant-sum":
        return q.choices.map((c) => ({ key: c.value, label: `${title}: ${textOf(c.label)}` }));
      case "card-sort":
        return q.cards.map((c) => ({ key: c.value, label: `${title}: ${textOf(c.label)}` }));
      case "maxdiff":
        // One column a set: the best and the worst pick, in that order.
        return Array.from({ length: q.sets }, (_, i) => ({ key: String(i + 1), label: `${title}: set ${i + 1} (best / worst)` }));
      case "single-choice":
      case "multiple-choice":
      case "dropdown":
        // The text typed into "Other" gets a column of its own.
        return q.other
          ? [{ key: "", label: title }, { key: OTHER_SUFFIX.slice(1), label: `${title}: ${textOf(q.other.label) || "Other"}` }]
          : [{ key: "", label: title }];
      default:
        return [{ key: "", label: title }];
    }
  };
  // The most items any response has: of each outer panel, and of each panel inside an outer one.
  const maxItems = new Map<string, number>();
  const bump = (panel: string, n: number) => maxItems.set(panel, Math.max(maxItems.get(panel) ?? 0, n));
  for (const chain of new Set([...chainOf.values()].map((c) => c.join(">")))) {
    const [outer, inner] = chain.split(">") as [string, string | undefined];
    for (const r of responses) {
      const items = repeatItems(own(r.answers, outer));
      bump(outer, items.length);
      if (inner) for (const item of items) bump(inner, repeatItems(own(item, inner)).length);
    }
  }
  const out: ResponseColumn[] = [];
  for (const q of allQuestions(s)) {
    const chain = chainOf.get(q.id);
    const parts = partsOf(q);
    if (!chain) {
      for (const p of parts) out.push({ key: p.key ? `${q.id}.${p.key}` : q.id, label: p.label, questionId: q.id });
      continue;
    }
    const [outer, inner] = chain;
    for (let i = 1; i <= (maxItems.get(outer!) ?? 0); i++) {
      for (let j = 1; j <= (inner ? (maxItems.get(inner) ?? 0) : 1); j++) {
        for (const p of parts) {
          out.push({
            key: `${outer}.${i}.${inner ? `${inner}.${j}.` : ""}${q.id}${p.key ? `.${p.key}` : ""}`,
            label: `${p.label} (${inner ? `${i}.${j}` : i})`,
            questionId: q.id,
            repeat: { panelId: outer!, index: i - 1 },
            ...(inner ? { inner: { panelId: inner, index: j - 1 } } : {}),
          });
        }
      }
    }
  }
  return out;
}

/**
 * One response as `column key → text` (choice values shown as labels, or
 * kept as values with `values: true`). Missing answers are "".
 */
export function responseRow(
  survey: Survey,
  columns: ResponseColumn[],
  response: SurveyResponse,
  { values = false, locale }: { values?: boolean; locale?: string } = {},
): Record<string, string> {
  const s = localizeSurvey(survey, locale);
  const questions = new Map(allQuestions(s).map((q) => [q.id, q]));
  const row: Record<string, string> = {};
  for (const col of columns) {
    const q = questions.get(col.questionId);
    const outerItem = col.repeat ? (repeatItems(own(response.answers, col.repeat.panelId))[col.repeat.index] ?? {}) : undefined;
    const source = col.inner ? (repeatItems(own(outerItem, col.inner.panelId))[col.inner.index] ?? {}) : (outerItem ?? response.answers);
    const prefix = col.repeat
      ? `${col.repeat.panelId}.${col.repeat.index + 1}.${col.inner ? `${col.inner.panelId}.${col.inner.index + 1}.` : ""}${col.questionId}`
      : col.questionId;
    const path = col.key === prefix ? [] : col.key.slice(prefix.length + 1).split(".");
    if (q && "other" in q && q.other && path.length === 1 && path[0] === OTHER_SUFFIX.slice(1)) {
      const text = source[otherKey(q.id)];
      setOwn(row, col.key, typeof text === "string" ? text : "");
      continue;
    }
    const value = own(source, col.questionId);
    if (values) {
      let v: unknown = value;
      for (const p of path) v = v && typeof v === "object" && !Array.isArray(v) ? own(v as Record<string, unknown>, p) : undefined;
      setOwn(row, col.key, v === undefined || v === null ? "" : Array.isArray(v) ? v.map((x) => (typeof x === "object" ? (x as { name?: string }).name ?? "" : String(x))).join(", ") : typeof v === "object" ? JSON.stringify(v) : String(v));
    } else {
      setOwn(row, col.key, formatAnswer(q, value, path));
    }
  }
  return row;
}

/** What to keep when filtering responses. Everything is optional; all given parts must hold. */
export interface ResponseFilter {
  /** "complete" (default), "partial" or "all". */
  status?: "complete" | "partial" | "all";
  /** Created on or after this ISO date or date-time. */
  from?: string;
  /** Created on or before this ISO date (the whole day) or date-time. */
  to?: string;
  /** Hidden field values that must match. */
  hidden?: Record<string, string>;
  /** A condition over the answers, in the survey's own condition format. */
  where?: Condition;
}

/** The responses that match a filter. */
export function filterResponses(responses: SurveyResponse[], filter: ResponseFilter = {}): SurveyResponse[] {
  const matches = responseMatcher(filter);
  return responses.filter((r) => matches(r));
}

/** Whether one response matches a filter: what `filterResponses` keeps. */
export function responseMatches(response: SurveyResponse, filter: ResponseFilter = {}): boolean {
  return responseMatcher(filter)(response);
}

/** The test `filterResponses` applies to each response, worked out once for a filter. */
export function responseMatcher(filter: ResponseFilter = {}): (response: SurveyResponse) => boolean {
  const { status = "complete", from, to, hidden = {}, where } = filter;
  // A bare date for `to` means the end of that day.
  const until = to && /^\d{4}-\d{2}-\d{2}$/.test(to) ? `${to}T23:59:59.999Z` : to;
  return (r) => {
    const st = r.status ?? "complete";
    if (status !== "all" && st !== status) return false;
    if (from && r.createdAt < from) return false;
    if (until && r.createdAt > until) return false;
    const h = (r.meta?.hidden ?? {}) as Record<string, unknown>;
    if (Object.entries(hidden).some(([k, v]) => v !== "" && own(h, k) !== v)) return false;
    if (where && !evaluateCondition(where, r.answers)) return false;
    return true;
  };
}
