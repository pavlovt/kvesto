/**
 * The research question types (M55): constant sum, hotspot, card sort and MaxDiff.
 */
import { own, setOwn } from "@kvesto/schema";
import type { AnswerValue, CardSortQuestion, ConstantSumQuestion, HotspotQuestion, MaxDiffQuestion, LocalizedText } from "@kvesto/schema";
import type { Labels } from "./i18n.js";
import { maxdiffDesign } from "./maxdiff.js";
import { newSeed } from "./random.js";
import type { SurveyState } from "./model.js";

export interface ResearchContext {
  doc: Document;
  labels: Labels;
  /** Display text, with its answer placeholders. */
  text: (t: string | LocalizedText) => Node | string;
  /** The sets of MaxDiff questions, kept for as long as the form is shown. */
  designs: Map<string, string[][]>;
}

interface Bound {
  key: string;
  get(state: SurveyState): AnswerValue | undefined;
  set(value: AnswerValue | undefined): void;
  /** False while the question is read-only or its `enableIf` does not hold. Missing means enabled. */
  enabled?(state: SurveyState): boolean;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const el = <K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, attrs: Record<string, string> = {}, ...children: (Node | string)[]) => {
  const e = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...children);
  return e;
};
const fill = (template: string, params: Record<string, string | number>) => template.replace(/\{(\w+)\}/g, (w, k: string) => (k in params ? String(params[k]) : w));
const plain = (n: Node | string) => (typeof n === "string" ? n : (n.textContent ?? ""));

/** A share of a total: one number input per option, and how much is left. */
export function renderConstantSum(ctx: ResearchContext, q: ConstantSumQuestion, qid: string, wrap: HTMLElement, b: Bound): (state: SurveyState) => void {
  const { doc, labels } = ctx;
  const box = el(doc, "div", { class: "kv-constant-sum" });
  const inputs: [HTMLInputElement, string][] = [];
  const current = (s: SurveyState) => {
    const v = b.get(s);
    return isRecord(v) ? (v as Record<string, string>) : {};
  };
  for (const c of q.choices) {
    const input = el(doc, "input", { id: `${qid}-${c.value}`, type: "number", min: "0", step: "any", inputmode: "decimal", "data-item": c.value });
    input.addEventListener("input", () => {
      const next = { ...current(lastState) };
      if (input.value === "") delete next[c.value];
      else setOwn(next, c.value, input.value);
      b.set(Object.keys(next).length ? next : undefined);
    });
    inputs.push([input, c.value]);
    const unit = q.unit ? el(doc, "span", { class: "kv-constant-sum-unit" }, plain(ctx.text(q.unit))) : null;
    box.append(el(doc, "label", { class: "kv-constant-sum-item", for: input.id }, el(doc, "span", {}, ctx.text(c.label)), input, ...(unit ? [unit] : [])));
  }
  const status = el(doc, "p", { class: "kv-constant-sum-status", role: "status" });
  wrap.append(box, status);
  let lastState: SurveyState;
  return (s) => {
    lastState = s;
    const v = current(s);
    let sum = 0;
    for (const [input, key] of inputs) {
      const want = typeof v[key] === "string" ? v[key]! : "";
      if (input.value !== want && doc.activeElement !== input) input.value = want;
      sum += Number(v[key]) || 0;
    }
    sum = Math.round(sum * 1e6) / 1e6;
    const left = Math.round((q.total - sum) * 1e6) / 1e6;
    status.textContent = left === 0 ? labels.sumDone : left > 0 ? fill(labels.sumLeft, { n: left }) : fill(labels.sumOver, { n: -left });
    status.classList.toggle("kv-constant-sum-over", left < 0);
  };
}

/** Clickable areas on an image. Each is a button named by the region's label. */
export function renderHotspot(ctx: ResearchContext, q: HotspotQuestion, qid: string, wrap: HTMLElement, b: Bound): (state: SurveyState) => void {
  const { doc, labels } = ctx;
  const stage = el(doc, "div", { class: "kv-hotspot" });
  const img = el(doc, "img", { src: q.image, alt: plain(ctx.text(q.alt)), loading: "lazy" });
  stage.append(img);
  const buttons: [HTMLButtonElement, string][] = [];
  const picked = (s: SurveyState): string[] => {
    const v = b.get(s);
    return Array.isArray(v) ? (v as string[]) : typeof v === "string" ? [v] : [];
  };
  let lastState: SurveyState;
  for (const r of q.regions) {
    const button = el(doc, "button", { type: "button", class: "kv-hotspot-region", "aria-pressed": "false", "aria-label": plain(ctx.text(r.label)), title: plain(ctx.text(r.label)), "data-region": r.value });
    // Placed in percent of the image; set through the style object, which a strict Content Security Policy allows.
    const style = button.style;
    style.position = "absolute";
    if (r.shape === "rect") {
      style.left = `${r.x}%`;
      style.top = `${r.y}%`;
      style.width = `${r.width}%`;
      style.height = `${r.height}%`;
    } else {
      style.left = `${r.x}%`;
      style.top = `${r.y}%`;
      style.width = `${r.radius * 2}%`;
      style.setProperty("aspect-ratio", "1");
      style.setProperty("transform", "translate(-50%, -50%)");
      style.borderRadius = "50%";
    }
    button.addEventListener("click", () => {
      const now = picked(lastState);
      if (!q.multiple) return b.set(now[0] === r.value ? undefined : r.value);
      const next = now.includes(r.value) ? now.filter((x) => x !== r.value) : [...now, r.value];
      b.set(next.length ? q.regions.map((x) => x.value).filter((x) => next.includes(x)) : undefined);
    });
    buttons.push([button, r.value]);
    stage.append(button);
  }
  wrap.append(el(doc, "p", { class: "kv-hotspot-hint" }, labels.hotspotHint), stage);
  void qid;
  return (s) => {
    lastState = s;
    const now = picked(s);
    for (const [button, value] of buttons) {
      const on = now.includes(value);
      button.setAttribute("aria-pressed", String(on));
      button.classList.toggle("kv-hotspot-picked", on);
    }
  };
}

/** Cards and groups. Each card has a select to move it, and can also be dragged onto a group. */
export function renderCardSort(ctx: ResearchContext, q: CardSortQuestion, qid: string, wrap: HTMLElement, b: Bound): (state: SurveyState) => void {
  const { doc, labels } = ctx;
  const board = el(doc, "div", { class: "kv-card-sort" });
  const poolList = el(doc, "ul", { class: "kv-card-list kv-card-pool-list" });
  const pool = el(doc, "section", { class: "kv-card-pool", "data-group": "" }, el(doc, "p", { class: "kv-card-group-title" }, labels.cardsToSort), poolList);
  const groups = el(doc, "div", { class: "kv-card-groups" });
  const lists = new Map<string, HTMLElement>([["", poolList]]);
  // False while the question is read-only or its `enableIf` does not hold: no moving by select or by drag.
  let enabled = true;
  const drop = (target: HTMLElement, group: string) => {
    target.addEventListener("dragover", (e) => e.preventDefault());
    target.addEventListener("drop", (e) => {
      e.preventDefault();
      const card = e.dataTransfer?.getData("text/plain");
      if (card && q.cards.some((c) => c.value === card)) move(card, group);
    });
  };
  drop(pool, "");
  for (const g of q.groups) {
    const list = el(doc, "ul", { class: "kv-card-list", "aria-label": plain(ctx.text(g.label)) });
    const section = el(doc, "section", { class: "kv-card-group", "data-group": g.value }, el(doc, "p", { class: "kv-card-group-title" }, ctx.text(g.label)), list);
    drop(section, g.value);
    lists.set(g.value, list);
    groups.append(section);
  }
  let lastState: SurveyState;
  const sorted = (s: SurveyState): Record<string, string> => {
    const v = b.get(s);
    return isRecord(v) ? (v as Record<string, string>) : {};
  };
  const move = (card: string, group: string) => {
    if (!enabled) return;
    const next = { ...sorted(lastState) };
    if (group === "") delete next[card];
    else setOwn(next, card, group);
    b.set(Object.keys(next).length ? next : undefined);
  };
  const items = new Map<string, { li: HTMLElement; select: HTMLSelectElement }>();
  for (const c of q.cards) {
    const select = el(doc, "select", { class: "kv-card-select", "aria-label": fill(labels.cardMoveTo, { card: plain(ctx.text(c.label)) }) });
    select.append(el(doc, "option", { value: "" }, labels.cardNoGroup));
    for (const g of q.groups) select.append(el(doc, "option", { value: g.value }, plain(ctx.text(g.label))));
    select.addEventListener("change", () => move(c.value, select.value));
    const li = el(doc, "li", { class: "kv-card", draggable: "true", "data-card": c.value }, el(doc, "span", { class: "kv-card-label" }, ctx.text(c.label)), select);
    li.addEventListener("dragstart", (e) => e.dataTransfer?.setData("text/plain", c.value));
    items.set(c.value, { li, select });
  }
  board.append(pool, groups);
  wrap.append(board);
  void qid;
  return (s) => {
    lastState = s;
    enabled = b.enabled?.(s) ?? true;
    const where = sorted(s);
    for (const c of q.cards) {
      const { li, select } = items.get(c.value)!;
      li.setAttribute("draggable", String(enabled));
      select.disabled = !enabled;
      const target = lists.get(own(where, c.value) ?? "") ?? poolList;
      if (li.parentElement !== target) {
        const hadFocus = doc.activeElement === select;
        target.append(li);
        if (hadFocus) select.focus();
      }
      select.value = own(where, c.value) ?? "";
    }
  };
}

/** Sets of options, with a best and a worst pick in each. */
export function renderMaxDiff(ctx: ResearchContext, q: MaxDiffQuestion, qid: string, wrap: HTMLElement, b: Bound, state: SurveyState): (state: SurveyState) => void {
  const { doc, labels } = ctx;
  const labelOf = new Map(q.choices.map((c) => [c.value, c.label]));
  const bestName = q.bestLabel ? plain(ctx.text(q.bestLabel)) : labels.maxdiffBest;
  const worstName = q.worstLabel ? plain(ctx.text(q.worstLabel)) : labels.maxdiffWorst;
  const answered = (s: SurveyState): Record<string, string[]> => {
    const v = b.get(s);
    return isRecord(v) ? (v as Record<string, string[]>) : {};
  };
  // The sets: those already answered (a resumed survey) as they were, the others from this form's own design.
  let design = ctx.designs.get(b.key);
  if (!design) {
    design = maxdiffDesign(q.choices.map((c) => c.value), q.sets, q.perSet, newSeed());
    const done = answered(state);
    design = design.map((set, i) => (Array.isArray(done[String(i + 1)]) ? q.choices.map((c) => c.value).filter((v) => done[String(i + 1)]!.includes(v)) : set));
    ctx.designs.set(b.key, design);
  }
  const picks = design.map(() => ({ best: "", worst: "" }));
  let lastState = state;
  const radios: { best: Map<string, HTMLInputElement>; worst: Map<string, HTMLInputElement> }[] = [];
  const store = () => {
    const next: Record<string, string[]> = {};
    design!.forEach((set, i) => {
      const p = picks[i]!;
      if (p.best && p.worst) next[String(i + 1)] = [p.best, p.worst, ...set.filter((v) => v !== p.best && v !== p.worst)];
    });
    b.set(Object.keys(next).length ? next : undefined);
  };
  design.forEach((set, i) => {
    const sid = `${qid}-s${i + 1}`;
    const fs = el(doc, "fieldset", { class: "kv-maxdiff-set" }, el(doc, "legend", {}, fill(labels.maxdiffSet, { n: i + 1, total: q.sets })));
    const table = el(doc, "table", { class: "kv-maxdiff-table" });
    table.append(el(doc, "thead", {}, el(doc, "tr", {}, el(doc, "td", {}), el(doc, "th", { scope: "col" }, bestName), el(doc, "th", { scope: "col" }, worstName))));
    const body = el(doc, "tbody");
    const mine = { best: new Map<string, HTMLInputElement>(), worst: new Map<string, HTMLInputElement>() };
    for (const v of set) {
      const radio = (kind: "best" | "worst") => {
        const input = el(doc, "input", { type: "radio", name: `${sid}-${kind}`, value: v, "aria-label": `${kind === "best" ? bestName : worstName}: ${plain(ctx.text(labelOf.get(v)!))}` });
        input.addEventListener("change", () => {
          const p = picks[i]!;
          p[kind] = v;
          // The same option can't be both: the other pick moves away from it.
          const other = kind === "best" ? "worst" : "best";
          if (p[other] === v) {
            p[other] = "";
            mine[other].get(v)!.checked = false;
          }
          store();
        });
        mine[kind].set(v, input);
        return el(doc, "td", {}, input);
      };
      body.append(el(doc, "tr", {}, el(doc, "th", { scope: "row" }, ctx.text(labelOf.get(v)!)), radio("best"), radio("worst")));
    }
    table.append(body);
    fs.append(table);
    wrap.append(fs);
    radios.push(mine);
  });
  return (s) => {
    lastState = s;
    const done = answered(s);
    design!.forEach((_set, i) => {
      const got = done[String(i + 1)];
      if (Array.isArray(got)) {
        picks[i] = { best: got[0] ?? "", worst: got[1] ?? "" };
      } else if (picks[i]!.best && picks[i]!.worst) {
        // The answer was cleared from outside (a reset).
        picks[i] = { best: "", worst: "" };
      }
      for (const [v, input] of radios[i]!.best) input.checked = picks[i]!.best === v;
      for (const [v, input] of radios[i]!.worst) input.checked = picks[i]!.worst === v;
    });
    void lastState;
  };
}
