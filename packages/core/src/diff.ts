/**
 * What changed between two versions of a survey: pages and elements added, removed, moved or edited (with the
 * fields that differ), and the survey-level fields that differ. Panels are compared without their children,
 * which are compared as elements of their own.
 */
import type { Survey } from "@kvesto/schema";

export interface ElementChange {
  id: string;
  kind: "added" | "removed" | "changed" | "moved";
  /** For `changed`: the fields whose value differs. */
  fields?: string[];
  /** The page it is on in the later version (and in the earlier one, for `moved`). */
  page?: string;
  from?: string;
}

export interface SurveyDiff {
  /** Survey-level fields that differ (`title`, `settings`, `triggers`…), other than the pages. */
  survey: string[];
  pagesAdded: string[];
  pagesRemoved: string[];
  /** Pages in both versions whose own fields (title, condition…) differ. */
  pagesChanged: { id: string; fields: string[] }[];
  elements: ElementChange[];
  /** True when nothing differs. */
  same: boolean;
}

type Loose = Record<string, unknown>;

/** JSON with sorted keys, so equal values compare equal whatever the order they were written in. */
export const canon = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Loose).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x));

const differing = (a: Loose, b: Loose, skip: string[] = []): string[] =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !skip.includes(k) && canon(a[k]) !== canon(b[k])).sort();

/** Every element by id, with the page it is on (panels' children too), in document order. */
function index(survey: Survey): Map<string, { el: Loose; page: string }> {
  const out = new Map<string, { el: Loose; page: string }>();
  const walk = (elements: readonly Loose[], page: string) => {
    for (const el of elements) {
      out.set(el.id as string, { el, page });
      if (Array.isArray(el.elements)) walk(el.elements as Loose[], page);
    }
  };
  for (const p of survey.pages) walk(p.elements as unknown as Loose[], p.id);
  return out;
}

export function diffSurveys(before: Survey, after: Survey): SurveyDiff {
  const a = before as unknown as Loose;
  const b = after as unknown as Loose;
  const survey = differing(a, b, ["pages"]);
  const pagesBefore = new Map(before.pages.map((p) => [p.id, p as unknown as Loose]));
  const pagesAfter = new Map(after.pages.map((p) => [p.id, p as unknown as Loose]));
  const pagesAdded = [...pagesAfter.keys()].filter((id) => !pagesBefore.has(id));
  const pagesRemoved = [...pagesBefore.keys()].filter((id) => !pagesAfter.has(id));
  const pagesChanged = [...pagesAfter]
    .filter(([id]) => pagesBefore.has(id))
    .map(([id, page]) => ({ id, fields: differing(pagesBefore.get(id)!, page, ["elements"]) }))
    .filter((p) => p.fields.length);

  const was = index(before);
  const now = index(after);
  const elements: ElementChange[] = [];
  for (const [id, { el, page }] of now) {
    const old = was.get(id);
    if (!old) {
      elements.push({ id, kind: "added", page });
      continue;
    }
    const fields = differing(old.el, el, ["elements"]);
    if (fields.length) elements.push({ id, kind: "changed", fields, page });
    if (old.page !== page) elements.push({ id, kind: "moved", from: old.page, page });
  }
  for (const [id, { page }] of was) if (!now.has(id)) elements.push({ id, kind: "removed", page });
  return { survey, pagesAdded, pagesRemoved, pagesChanged, elements, same: !survey.length && !pagesAdded.length && !pagesRemoved.length && !pagesChanged.length && !elements.length };
}
