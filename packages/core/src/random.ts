/**
 * Random order and A/B groups (`choicesOrder`, `randomize`, `randomGroup`, `settings.randomizePages`).
 *
 * Every random choice comes from a seed, so the same seed always gives the same survey: the runner stores it in
 * the response's `meta.seed`, the server uses it to check the answers against what that respondent saw, and
 * analysis can rebuild what each person was shown. Each shuffle has its own stream (seed plus the id of what is
 * shuffled), so adding a question elsewhere does not reorder the rest.
 */
import type { Choice, Element, Panel, Question, Survey } from "@kvesto/schema";
import { isQuestion } from "@kvesto/schema";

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
function shuffleSome<T>(items: readonly T[], movable: (item: T) => boolean, next: () => number): T[] {
  const places = items.flatMap((item, i) => (movable(item) ? [i] : []));
  const moved = shuffled(
    places.map((i) => items[i]!),
    next,
  );
  const out = [...items];
  places.forEach((place, i) => (out[place] = moved[i]!));
  return out;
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

function order(elements: readonly Element[], seed: string, locale: string | undefined, shuffleHere: boolean, scope: string): Element[] {
  let list = pickGroups(elements as (Element & { randomGroup?: string })[], seed) as Element[];
  if (shuffleHere) list = shuffleSome(list, isMovable, stream(`${seed}:order:${scope}`));
  return list.map((el): Element => {
    if (el.type === "panel") return panelOf(el, seed, locale);
    return isQuestion(el) ? (orderChoices(el, seed, locale) as Element) : el;
  });
}

function panelOf(panel: Panel, seed: string, locale: string | undefined): Panel {
  return { ...panel, elements: order(panel.elements, seed, locale, Boolean(panel.randomize), panel.id) };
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
  let pages = pickGroups(survey.pages, seed).map((page) => ({ ...page, elements: order(page.elements, seed, locale, Boolean(page.randomize), page.id) }));
  if (survey.settings?.randomizePages && pages.length > 3) {
    // The first and last page (a welcome and a thank-you, usually) stay where they are.
    const inner = shuffled(pages.slice(1, -1), stream(`${seed}:pages`));
    pages = [pages[0]!, ...inner, pages.at(-1)!];
  }
  return { ...survey, pages };
}

/** The items in an order that depends only on `seed` (and not on the other shuffles of a survey). */
export function seededOrder<T>(items: readonly T[], seed: string): T[] {
  return shuffled(items, stream(seed));
}
