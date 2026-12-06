import type { Choice, ChoiceListRef, ChoicesFrom } from "./schemas.js";

/** The choices of a question with a list reference replaced by the survey's list (none when it has no such list). */
export function resolvedChoices(choices: unknown, lists: Record<string, Choice[]> | undefined): Choice[] {
  if (Array.isArray(choices)) return choices as Choice[];
  const name = (choices as ChoiceListRef | undefined)?.list;
  return name !== undefined && lists && Object.hasOwn(lists, name) ? lists[name]! : [];
}

type Loose = Record<string, unknown>;

const usesFrom = (elements: Loose[]): boolean =>
  elements.some((el) => Boolean(el.choicesFrom) || (Array.isArray(el.elements) && usesFrom(el.elements as Loose[])));

/**
 * The survey with every `choices: { list }` replaced by the list's choices, and every `choicesFrom` by the
 * source question's choices, so the rest of the code can read `question.choices` as an array. A carried choice
 * keeps its place in the source's list and gets a `visibleIf` that asks whether the source picked it, which is
 * how "selected" and "unselected" work: the same rules as any choice with a condition. Returns the survey itself
 * when it uses neither.
 */
export function resolveChoiceLists<S extends { choiceLists?: Record<string, Choice[]> }>(survey: S): S {
  const pages = (survey as unknown as { pages: { elements: Loose[] }[] }).pages;
  const lists = survey.choiceLists;
  if (!lists && !pages.some((p) => usesFrom(p.elements))) return survey;

  /** Questions seen so far, with the repeating panels around each. */
  const sources = new Map<string, { el: Loose; chain: string[] }>();
  const carried = (from: Extract<ChoicesFrom, { question: string }>, chain: string[]): Choice[] => {
    const source = sources.get(from.question);
    if (!source) return [];
    const items = (source.el.type === "matrix" ? (source.el.rows as Choice[]) : resolvedChoices(source.el.choices, lists)) ?? [];
    const filter = from.filter ?? "selected";
    // The source in the same repeating panel compares the same item; in the panel around, the item around.
    const scope = chain.length === 0 || source.chain.length === 0 ? undefined : source.chain.length === chain.length ? "item" : "parent";
    return items.map((c) => {
      const { visibleIf: _v, enableIf: _e, exclusive: _x, score: _s, pinned: _p, ...rest } = c;
      if (filter === "all") return rest as Choice;
      const base = { question: from.question, ...(scope ? { scope } : {}) };
      const selected = filter === "selected";
      const visibleIf =
        source.el.type === "matrix"
          ? { ...base, row: c.value, op: selected ? "notEmpty" : "empty" }
          : { ...base, op: selected ? "in" : "notIn", value: [c.value] };
      return { ...rest, visibleIf } as Choice;
    });
  };

  const fix = (el: Loose, chain: string[]): Loose => {
    const out = { ...el };
    const c = out.choices;
    if (lists && c && !Array.isArray(c) && typeof c === "object") out.choices = resolvedChoices(c, lists);
    const from = out.choicesFrom as ChoicesFrom | undefined;
    // A remote source's choices arrive at runtime: until then the question has none.
    if (from) out.choices = "source" in from ? [] : carried(from, chain);
    if (Array.isArray(out.elements)) {
      const inner = out.repeat ? [...chain, out.id as string] : chain;
      out.elements = (out.elements as Loose[]).map((e) => fix(e, inner));
    } else {
      sources.set(out.id as string, { el: out, chain });
    }
    return out;
  };
  return { ...survey, pages: pages.map((p) => ({ ...p, elements: p.elements.map((e) => fix(e, [])) })) };
}
