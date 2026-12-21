/**
 * Random order and A/B groups (`choicesOrder`, `randomize`, `randomGroup`, `settings.randomizePages`).
 *
 * Every random choice comes from a seed, so the same seed always gives the same survey: the runner stores it in
 * the response's `meta.seed`, the server uses it to check the answers against what that respondent saw, and
 * analysis can rebuild what each person was shown. Each shuffle has its own stream (seed plus the id of what is
 * shuffled), so adding a question elsewhere does not reorder the rest. A random page or element order never puts
 * a question before one whose answer it reads (in a condition, piping or an expression), or it would never show.
 */
import type { Choice, Element, Page, Panel, Question, Survey } from "@kvesto/schema";
import { isQuestion, safeExpressionRefs, textPlaceholders } from "@kvesto/schema";

/** A seed is a short string of letters, digits, `_` and `-`. */
export const SEED_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** A new random seed for a response. */
export function newSeed(): string {
  const bytes = new Uint8Array(12);
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (c?.getRandomValues) c.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** FNV-1a, then mulberry32: a small seeded generator that returns numbers in [0, 1). */
function stream(text: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher–Yates with the given generator. */
function shuffled<T>(items: readonly T[], next: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/**
 * Shuffle the items that `movable` accepts among the places they already take; the others stay where they are.
 */
function shuffleSome<T>(items: readonly T[], movable: (item: T, index: number) => boolean, next: () => number): T[] {
  const places = items.flatMap((item, i) => (movable(item, i) ? [i] : []));
  const moved = shuffled(
    places.map((i) => items[i]!),
    next,
  );
  const out = [...items];
  places.forEach((place, i) => (out[place] = moved[i]!));
  return out;
}

/** What an item of a shuffled list answers (its questions) and which answers it reads. */
interface Reach {
  provides: Set<string>;
  reads: Set<string>;
}

/**
 * `shuffleSome`, but an item never lands before an item it reads an answer of (a condition, piping, an
 * expression, choices taken from it): the logic only looks back, so it would never show. The shuffle is the
 * same as `shuffleSome`'s, and when it already keeps every source first it is kept as it is. Otherwise the
 * movable places are filled one by one with the earliest item of the shuffle whose sources are all placed;
 * an item that stays in place (a content block) gets the sources it reads placed before it.
 *
 * Only an item that comes earlier in `items` counts as a source (the schema only lets conditions look back), so
 * the order as written always fits and the repair always finds an order. An item that stays in place is never
 * waited for as a source: a content block answers nothing, and nothing can move before the first page.
 */
function shuffleAfterSources<T>(
  items: readonly T[],
  movable: (item: T, index: number) => boolean,
  next: () => number,
  reachOf: (item: T) => Reach,
): T[] {
  const indices = items.map((_, i) => i);
  const fixed = items.map((item, i) => !movable(item, i));
  const shuffledIndices = shuffleSome(indices, (i) => !fixed[i], next);
  const reach = items.map(reachOf);
  const sources = reach.map(({ reads }, i) => indices.slice(0, i).filter((j) => [...reach[j]!.provides].some((id) => reads.has(id))));
  const place = new Array<number>(items.length);
  shuffledIndices.forEach((item, at) => (place[item] = at));
  if (sources.every((from, i) => from.every((j) => place[j]! < place[i]!))) return shuffledIndices.map((i) => items[i]!);

  // The places that items move between, and each movable item's rank in the shuffle.
  const places = indices.filter((i) => !fixed[i]);
  const rank = new Map(places.map((p, k) => [shuffledIndices[p]!, k]));
  // The last movable place an item may take: before the content blocks that read it, and before what reads it.
  const deadline = new Map(places.map((i) => [i, places.length - 1]));
  indices.forEach((i) => {
    if (!fixed[i]) return;
    const before = places.filter((p) => p < i).length;
    for (const j of sources[i]!) if (!fixed[j]) deadline.set(j, Math.min(deadline.get(j)!, before - 1));
  });
  // Items come after their sources in `items`, so going backwards each item's own deadline is final.
  for (let i = items.length - 1; i >= 0; i--) {
    if (fixed[i]) continue;
    for (const j of sources[i]!) if (!fixed[j]) deadline.set(j, Math.min(deadline.get(j)!, deadline.get(i)! - 1));
  }
  const left = new Set(places);
  const fits = (at: number) => {
    // After filling place `at`, every deadline must still leave room for the items that have it.
    const due = [...left].map((i) => deadline.get(i)!).sort((a, b) => a - b);
    return due.every((d, n) => n < d - at);
  };
  const out = [...items];
  places.forEach((p, at) => {
    const ready = [...left].filter((i) => sources[i]!.every((j) => !left.has(j))).sort((a, b) => rank.get(a)! - rank.get(b)!);
    const chosen =
      ready.find((i) => {
        if (deadline.get(i)! < at) return false;
        left.delete(i);
        const ok = fits(at);
        left.add(i);
        return ok;
      }) ?? ready.reduce((a, b) => (deadline.get(b)! < deadline.get(a)! ? b : a));
    left.delete(chosen);
    out[p] = items[chosen]!;
  });
  return out;
}

/** The question ids (and variable names) that a piece of the survey reads: in conditions, expressions and texts. */
function readsOf(value: unknown, into: Set<string>, key?: string): Set<string> {
  if (typeof value === "string") {
    if (key === "question" || key === "from") into.add(value);
    if (value.includes("{")) {
      for (const p of textPlaceholders(value)) into.add(p.name);
      if (key === "expr" || key === "defaultExpr" || key === "count") for (const r of safeExpressionRefs(value)) into.add(r.name);
    }
  } else if (Array.isArray(value)) {
    for (const v of value) readsOf(v, into, key === "dependsOn" ? "question" : undefined);
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) readsOf(v, into, k);
  }
  return into;
}

/** The ids answered inside elements: questions, and panels (a repeating panel's answer is its items). */
function providedBy(elements: readonly Element[], into: Set<string>): Set<string> {
  for (const el of elements) {
    if (isQuestion(el) || el.type === "panel") into.add(el.id);
    if (el.type === "panel") providedBy(el.elements, into);
  }
  return into;
}

/** Works out the reach of an element or page, with a variable read counting as reading the questions it uses. */
function reachFinder(survey: Survey): (item: Element | Page) => Reach {
  const exprs = new Map((survey.variables ?? []).map((v) => [v.name, v.expr]));
  const known = new Map<string, Set<string>>();
  const questionsOf = (name: string, seen: Set<string>): Set<string> => {
    const done = known.get(name);
    if (done) return done;
    const out = new Set<string>();
    if (seen.has(name)) return out;
    seen.add(name);
    for (const r of readsOf(exprs.get(name), new Set(), "expr")) {
      if (exprs.has(r)) for (const q of questionsOf(r, seen)) out.add(q);
      else out.add(r);
    }
    known.set(name, out);
    return out;
  };
  return (item) => {
    const reads = readsOf(item, new Set());
    for (const name of [...reads]) if (exprs.has(name)) for (const q of questionsOf(name, new Set())) reads.add(q);
    const provides = "type" in item ? providedBy([item], new Set()) : providedBy(item.elements, new Set());
    return { provides, reads };
  };
}

/**
 * Keep one member of each run of neighbours that share a `randomGroup`, picked by the seed.
 */
function pickGroups<T extends { id: string; randomGroup?: string }>(items: readonly T[], seed: string): T[] {
  const out: T[] = [];
  for (let i = 0; i < items.length; ) {
    const group = items[i]!.randomGroup;
    let end = i + 1;
    if (group) while (end < items.length && items[end]!.randomGroup === group) end++;
    if (!group || end === i + 1) {
      out.push(items[i]!);
    } else {
      const run = items.slice(i, end);
      out.push(run[Math.floor(stream(`${seed}:group:${group}:${run[0]!.id}`)() * run.length)]!);
    }
    i = end;
  }
  return out;
}

const labelOf = (c: Choice): string => (typeof c.label === "string" ? c.label : "");

/** The choices of a question in the order `choicesOrder` asks for (pinned and exclusive choices stay in place). */
function orderChoices(q: Question, seed: string, locale: string | undefined): Question {
  const order = (q as { choicesOrder?: "random" | "asc" | "desc" }).choicesOrder;
  const choices = (q as { choices?: unknown }).choices;
  if (!order || !Array.isArray(choices) || choices.length < 2) return q;
  const list = choices as Choice[];
  const fixed = (c: Choice) => Boolean(c.pinned || c.exclusive);
  let next: Choice[];
  if (order === "random") {
    next = shuffleSome(list, (c) => !fixed(c), stream(`${seed}:choices:${q.id}`));
  } else {
    const sign = order === "asc" ? 1 : -1;
    const sorted = list.filter((c) => !fixed(c)).sort((a, b) => sign * labelOf(a).localeCompare(labelOf(b), locale));
    let n = 0;
    next = list.map((c) => (fixed(c) ? c : sorted[n++]!));
  }
  return { ...q, choices: next } as Question;
}

const isMovable = (el: Element) => el.type !== "content" && el.type !== "image";

/** What every shuffle of one survey shares. */
interface Shuffle {
  seed: string;
  locale: string | undefined;
  reach: (item: Element | Page) => Reach;
}

function order(elements: readonly Element[], at: Shuffle, shuffleHere: boolean, scope: string): Element[] {
  let list = pickGroups(elements as (Element & { randomGroup?: string })[], at.seed) as Element[];
  if (shuffleHere) list = shuffleAfterSources(list, isMovable, stream(`${at.seed}:order:${scope}`), at.reach);
  return list.map((el): Element => {
    if (el.type === "panel") return panelOf(el, at);
    return isQuestion(el) ? (orderChoices(el, at.seed, at.locale) as Element) : el;
  });
}

function panelOf(panel: Panel, at: Shuffle): Panel {
  return { ...panel, elements: order(panel.elements, at, Boolean(panel.randomize), panel.id) };
}

/** Whether a survey uses any random order, group or choice order. */
export function hasRandomization(survey: Survey): boolean {
  if (survey.settings?.randomizePages) return true;
  const some = (elements: readonly Element[]): boolean =>
    elements.some(
      (el) =>
        (el.type === "panel" && (Boolean(el.randomize) || Boolean(el.randomGroup) || some(el.elements))) ||
        (isQuestion(el) && Boolean((el as { choicesOrder?: string }).choicesOrder)),
    );
  return survey.pages.some((p) => p.randomize || p.randomGroup || some(p.elements));
}

/** Whether any page or panel is in an A/B group (`randomGroup`), which makes the seed part of what is valid. */
export function hasRandomGroups(survey: Survey): boolean {
  const some = (elements: readonly Element[]): boolean => elements.some((el) => el.type === "panel" && (Boolean(el.randomGroup) || some(el.elements)));
  return survey.pages.some((p) => Boolean(p.randomGroup) || some(p.elements));
}

/**
 * The survey one respondent sees: A/B groups reduced to one member, random orders applied, choices ordered. The
 * same seed gives the same survey, and a survey with nothing random comes back unchanged.
 */
export function randomizeSurvey(survey: Survey, seed: string, locale?: string): Survey {
  if (!hasRandomization(survey)) return survey;
  const at: Shuffle = { seed, locale, reach: reachFinder(survey) };
  let pages = pickGroups(survey.pages, seed).map((page) => ({ ...page, elements: order(page.elements, at, Boolean(page.randomize), page.id) }));
  if (survey.settings?.randomizePages && pages.length > 3) {
    // The first and last page (a welcome and a thank-you, usually) stay where they are.
    const last = pages.length - 1;
    pages = shuffleAfterSources(pages, (_, i) => i > 0 && i < last, stream(`${seed}:pages`), at.reach);
  }
  return { ...survey, pages };
}

/** The items in an order that depends only on `seed` (and not on the other shuffles of a survey). */
export function seededOrder<T>(items: readonly T[], seed: string): T[] {
  return shuffled(items, stream(seed));
}
