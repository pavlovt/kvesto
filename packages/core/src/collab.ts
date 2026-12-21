/**
 * Collaborative editing (M67): survey edits as small operations that can be sent to other editors and applied on a
 * survey that has moved on in the meantime, plus the types of the live sync channel and of comments on elements.
 *
 * Operations name pages and elements by id and positions by the sibling they come after, never by index, so two
 * editors' edits to different things (or to different fields of one question) both survive. Applying an operation
 * never throws: one on a page or element that is gone is skipped, and a position whose sibling or container is gone
 * falls back to the end of the container (or of the first page).
 */
import type { SurveyInput } from "@kvesto/schema";
import { canon } from "./diff.js";

type Loose = Record<string, unknown>;

/** Where elements live: a page or a panel, by id. */
export type OpContainer = { page: string } | { panel: string };

/**
 * One change to a survey. `props` holds the fields set and `unset` the fields removed (JSON has no `undefined`).
 * `after` is the id of the sibling the page or element goes after, `null` for first.
 */
export type SurveyOp =
  /** A survey-level field other than `pages`; no `value` removes it. (`key: "pages"` replaces every page, only sent when ids are duplicated.) */
  | { op: "survey"; key: string; value?: unknown }
  /** A page's own fields (not its `id` or `elements`). */
  | { op: "page"; id: string; props: Record<string, unknown>; unset?: string[] }
  | { op: "addPage"; id: string; value: Record<string, unknown>; after: string | null }
  | { op: "removePage"; id: string }
  | { op: "placePage"; id: string; after: string | null }
  /** An element's fields (not its `id`, nor a panel's `elements`). */
  | { op: "element"; id: string; props: Record<string, unknown>; unset?: string[] }
  /** A new element; a panel comes with the children that are new too. */
  | { op: "add"; id: string; value: Record<string, unknown>; container: OpContainer; after: string | null }
  | { op: "remove"; id: string }
  | { op: "place"; id: string; container: OpContainer; after: string | null };

/** The most operations one `LiveChange` may hold: the server refuses a longer one, so a sender starts another. */
export const MAX_LIVE_OPS = 1000;

/** A batch of operations from one editor (one command, undo or redo). */
export interface LiveChange {
  /** The editor session that made it. */
  clientId: string;
  /** Unique within the client, so it recognises its own change when the server echoes it. */
  changeId: string;
  ops: SurveyOp[];
}

/** A change as the server ordered it: every editor applies changes in `seq` order. */
export interface SequencedChange extends LiveChange {
  seq: number;
}

/** The channel between an editor and the other editors of the same survey (`liveSync` in `@kvesto/core` talks to the server). */
export interface SyncAdapter {
  /** Send a local change, to be sequenced and echoed to every subscriber, the sender included. */
  send(change: LiveChange): void | Promise<unknown>;
  /**
   * Receive every sequenced change, in order. `onReset` runs when the editor fell too far behind and must reload the
   * survey. `onConnection` says whether the stream is up: `false` when it dropped (the adapter keeps trying), `true`
   * when it is back. Returns an unsubscribe function.
   */
  subscribe(listener: (change: SequencedChange) => void, onReset?: () => void, onConnection?: (up: boolean) => void): () => void;
}

/** A comment on a survey element, or on the survey itself when `elementId` is null. */
export interface SurveyComment {
  id: string;
  surveyId: string;
  elementId: string | null;
  /** The comment this one replies to. */
  parentId: string | null;
  text: string;
  authorId: string | null;
  authorName: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface CommentStorage {
  listComments(surveyId: string): Promise<SurveyComment[]>;
  addComment(surveyId: string, input: { elementId?: string | null; parentId?: string | null; text: string }): Promise<SurveyComment>;
  updateComment(surveyId: string, commentId: string, patch: { text?: string; resolved?: boolean }): Promise<SurveyComment>;
  removeComment(surveyId: string, commentId: string): Promise<void>;
}

const clone = <T>(v: T): T => structuredClone(v);
/** An operation's value can hold anything: only objects are pages or elements, the rest is skipped. */
const isObject = (v: unknown): v is Loose => typeof v === "object" && v !== null && !Array.isArray(v);
const isPanel = (el: Loose): boolean => el.type === "panel" && Array.isArray(el.elements);
const pagesOf = (s: Loose): Loose[] => (Array.isArray(s.pages) ? (s.pages as Loose[]) : []);

interface Spot {
  el: Loose;
  list: Loose[];
  index: number;
}

function locate(survey: Loose, id: string): Spot | undefined {
  const search = (list: Loose[]): Spot | undefined => {
    for (const [index, el] of list.entries()) {
      if (!isObject(el)) continue;
      if (el.id === id) return { el, list, index };
      if (isPanel(el)) {
        const inner = search(el.elements as Loose[]);
        if (inner) return inner;
      }
    }
    return undefined;
  };
  for (const page of pagesOf(survey)) {
    const found = Array.isArray(page.elements) ? search(page.elements as Loose[]) : undefined;
    if (found) return found;
  }
  return undefined;
}

function listOf(survey: Loose, container: OpContainer): Loose[] | undefined {
  if ("page" in container) {
    const page = pagesOf(survey).find((p) => p.id === container.page);
    if (page && !Array.isArray(page.elements)) page.elements = [];
    return page?.elements as Loose[] | undefined;
  }
  const spot = locate(survey, container.panel);
  return spot && isPanel(spot.el) ? (spot.el.elements as Loose[]) : undefined;
}

function insertAfter(list: Loose[], item: Loose, after: string | null): void {
  if (after === null) return void list.unshift(item);
  const i = list.findIndex((x) => isObject(x) && x.id === after);
  if (i < 0) list.push(item);
  else list.splice(i + 1, 0, item);
}

/** Keys that would reach a prototype: an operation never sets or removes them (the server refuses them too). */
const isProtoKey = (k: string): boolean => k === "__proto__" || k === "constructor" || k === "prototype";

function patch(target: Loose, props: Record<string, unknown>, unset: string[] = [], keep: string[]): void {
  for (const [k, v] of Object.entries(props)) {
    if (keep.includes(k) || isProtoKey(k)) continue;
    if (v === undefined) delete target[k];
    else target[k] = clone(v);
  }
  for (const k of unset) if (!keep.includes(k) && !isProtoKey(k)) delete target[k];
}

/** Every element id in a subtree, the root included. */
function subtreeIds(el: Loose, out = new Set<string>()): Set<string> {
  out.add(el.id as string);
  if (isPanel(el)) for (const c of el.elements as Loose[]) if (isObject(c)) subtreeIds(c, out);
  return out;
}

/** A copy of a new element without the children whose ids are already used (they arrive with `place`). */
function withoutTaken(el: Loose, taken: (id: string) => boolean): Loose {
  if (!isPanel(el)) return el;
  return { ...el, elements: (el.elements as Loose[]).filter((c) => isObject(c) && !taken(c.id as string)).map((c) => withoutTaken(c, taken)) };
}

function applyOne(s: Loose, op: SurveyOp): void {
  const pages = pagesOf(s);
  switch (op.op) {
    case "survey":
      if (isProtoKey(op.key)) return;
      if (op.key === "pages") {
        if (Array.isArray(op.value)) s.pages = clone(op.value).filter(isObject);
      } else if (op.value === undefined) delete s[op.key];
      else s[op.key] = clone(op.value);
      return;
    case "page": {
      const page = pages.find((p) => p.id === op.id);
      if (page) patch(page, op.props, op.unset, ["id", "elements"]);
      return;
    }
    case "addPage": {
      if (pages.some((p) => p.id === op.id)) return;
      const value = clone(op.value);
      const elements = Array.isArray(value.elements) ? (value.elements as Loose[]) : [];
      const seen = new Set<string>();
      const taken = (id: string) => seen.has(id) || Boolean(locate(s, id)) || !seen.add(id);
      const kept = elements.filter((e) => isObject(e) && !taken(e.id as string)).map((e) => withoutTaken(e, taken));
      if (!Array.isArray(s.pages)) s.pages = [];
      insertAfter(s.pages as Loose[], { ...value, id: op.id, elements: kept }, op.after);
      return;
    }
    case "removePage": {
      const i = pages.findIndex((p) => p.id === op.id);
      if (i >= 0 && pages.length > 1) pages.splice(i, 1);
      return;
    }
    case "placePage": {
      const i = pages.findIndex((p) => p.id === op.id);
      if (i < 0) return;
      const [page] = pages.splice(i, 1);
      insertAfter(pages, page!, op.after);
      return;
    }
    case "element": {
      const spot = locate(s, op.id);
      if (spot) patch(spot.el, op.props, op.unset, isPanel(spot.el) ? ["id", "elements"] : ["id"]);
      return;
    }
    case "add": {
      if (locate(s, op.id)) return;
      const list = listOf(s, op.container) ?? listOf(s, { page: pages[0]?.id as string });
      if (!list) return;
      const seen = new Set<string>([op.id]);
      const taken = (id: string) => seen.has(id) || Boolean(locate(s, id)) || !seen.add(id);
      insertAfter(list, withoutTaken({ ...clone(op.value), id: op.id }, taken), op.after);
      return;
    }
    case "remove": {
      const spot = locate(s, op.id);
      if (spot) spot.list.splice(spot.index, 1);
      return;
    }
    case "place": {
      const spot = locate(s, op.id);
      if (!spot) return;
      // A panel can't go inside itself.
      if ("panel" in op.container && subtreeIds(spot.el).has(op.container.panel)) return;
      const list = listOf(s, op.container) ?? listOf(s, { page: pages[0]?.id as string });
      if (!list) return;
      spot.list.splice(spot.index, 1);
      insertAfter(list, spot.el, op.after === op.id ? null : op.after);
      return;
    }
  }
}

/** Apply operations to a copy of a survey. Never throws and never changes `survey`. */
export function applyOps(survey: SurveyInput, ops: readonly SurveyOp[]): SurveyInput {
  const s = clone(survey) as unknown as Loose;
  for (const op of ops) applyOne(s, op);
  return s as unknown as SurveyInput;
}

/** The ids in `current`, in order, that keep their place on the way to `target` (a longest common subsequence). */
function stable(current: string[], target: string[]): Set<string> {
  const n = current.length;
  const m = target.length;
  const dp = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) dp[i]![j] = current[i] === target[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out = new Set<string>();
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (current[i] === target[j]) {
      out.add(current[i]!);
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
    else j++;
  }
  return out;
}

/** Fields that differ, as `props` (set) and `unset` (removed). */
function fieldChanges(a: Loose, b: Loose, skip: string[]): { props: Record<string, unknown>; unset?: string[] } | null {
  const props: Record<string, unknown> = {};
  const unset: string[] = [];
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (skip.includes(k) || canon(a[k]) === canon(b[k])) continue;
    if (b[k] === undefined) unset.push(k);
    else props[k] = clone(b[k]);
  }
  if (!unset.length && !Object.keys(props).length) return null;
  return unset.length ? { props, unset } : { props };
}

/** True when page ids or element ids repeat (or are missing), which per-id operations can't describe. */
function ambiguous(survey: Loose): boolean {
  const pageIds = new Set<unknown>();
  const ids = new Set<unknown>();
  let bad = false;
  const walk = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const el of list as Loose[]) {
      if (typeof el?.id !== "string" || ids.has(el.id)) bad = true;
      ids.add(el?.id);
      if (el && isPanel(el)) walk(el.elements);
    }
  };
  for (const page of pagesOf(survey)) {
    if (typeof page?.id !== "string" || pageIds.has(page.id)) bad = true;
    pageIds.add(page?.id);
    walk(page?.elements);
  }
  return bad || !Array.isArray(survey.pages);
}

/**
 * The operations that turn `before` into `after`: `applyOps(before, diffSurvey(before, after))` deep-equals
 * `after`. An id that changes is a removal plus an addition.
 */
export function diffSurvey(before: SurveyInput, after: SurveyInput): SurveyOp[] {
  const a = before as unknown as Loose;
  const b = after as unknown as Loose;
  const ops: SurveyOp[] = [];
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (key === "pages" || canon(a[key]) === canon(b[key])) continue;
    ops.push(b[key] === undefined ? { op: "survey", key } : { op: "survey", key, value: clone(b[key]) });
  }
  if (ambiguous(a) || ambiguous(b)) {
    if (canon(a.pages) !== canon(b.pages)) ops.push({ op: "survey", key: "pages", value: clone(b.pages) });
    return ops;
  }

  const work = clone(a);
  const emit = (op: SurveyOp) => {
    ops.push(op);
    applyOne(work, op);
  };
  const targetPages = b.pages as Loose[];

  // Pages: add the new ones, then put them in order.
  for (const page of targetPages) {
    if (pagesOf(work).some((p) => p.id === page.id)) continue;
    const { elements: _elements, ...props } = page;
    emit({ op: "addPage", id: page.id as string, value: { ...clone(props), elements: [] }, after: null });
  }
  const pageIds = targetPages.map((p) => p.id as string);
  const keepPages = stable(
    pagesOf(work).map((p) => p.id as string),
    pageIds,
  );
  pageIds.forEach((id, i) => {
    if (!keepPages.has(id)) emit({ op: "placePage", id, after: i ? pageIds[i - 1]! : null });
  });
  for (const page of targetPages) {
    const changes = fieldChanges(pagesOf(work).find((p) => p.id === page.id)!, page, ["id", "elements"]);
    if (changes) emit({ op: "page", id: page.id as string, ...changes });
  }

  // Elements, container by container from the top: add or place what isn't where it belongs, then edit fields.
  const sync = (container: OpContainer, target: Loose[]) => {
    const targetIds = target.map((el) => el.id as string);
    const wanted = new Set(targetIds);
    const keep = stable(
      listOf(work, container)!
        .map((el) => el.id as string)
        .filter((id) => wanted.has(id)),
      targetIds,
    );
    let prev: string | null = null;
    for (const el of target) {
      const id = el.id as string;
      let spot = locate(work, id);
      // A panel that becomes a question (or back) is replaced; its children are placed or added again on their own.
      if (spot && isPanel(spot.el) !== isPanel(el)) {
        emit({ op: "remove", id });
        spot = undefined;
      }
      if (!spot) emit({ op: "add", id, value: withoutTaken(clone(el), (x) => Boolean(locate(work, x))), container, after: prev });
      else if (!keep.has(id)) emit({ op: "place", id, container, after: prev });
      prev = id;
    }
    for (const el of target) {
      const changes = fieldChanges(locate(work, el.id as string)!.el, el, isPanel(el) ? ["id", "elements"] : ["id"]);
      if (changes) emit({ op: "element", id: el.id as string, ...changes });
      if (isPanel(el)) sync({ panel: el.id as string }, el.elements as Loose[]);
    }
  };
  for (const page of targetPages) sync({ page: page.id as string }, Array.isArray(page.elements) ? (page.elements as Loose[]) : []);

  // Then remove what is left over.
  const targetElementIds = new Set<string>();
  for (const page of targetPages) for (const el of (page.elements as Loose[] | undefined) ?? []) subtreeIds(el, targetElementIds);
  const sweep = (list: Loose[]) => {
    for (const el of [...list]) {
      if (!targetElementIds.has(el.id as string)) emit({ op: "remove", id: el.id as string });
      else if (isPanel(el)) sweep(el.elements as Loose[]);
    }
  };
  for (const page of pagesOf(work)) if (pageIds.includes(page.id as string)) sweep((page.elements as Loose[] | undefined) ?? []);
  for (const page of [...pagesOf(work)]) if (!pageIds.includes(page.id as string)) emit({ op: "removePage", id: page.id as string });
  return ops;
}
