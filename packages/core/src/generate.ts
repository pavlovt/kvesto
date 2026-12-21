/**
 * Test responses: random answers that follow a survey's logic and rules, for trying a form, filling a dashboard
 * and load tests. The same seed always gives the same responses. Every response is checked with `validateAnswers`;
 * a question that can't be filled in (a file, a custom type, a pattern no generator can match) is left out, and a
 * response that is still not valid is dropped, so what comes back is what the server would accept.
 */
import { ITEM_CHOICE, isQuestion, type Answers, type AnswerValue, type Choice, type Panel, type Question, type Survey } from "@kvesto/schema";
import { own, resolveChoiceLists, setOwn } from "@kvesto/schema";
import { resolveLogic } from "./logic.js";
import { validateAnswers } from "./validate.js";
import { maxdiffDesign } from "./maxdiff.js";
import type { ExpressionFunctions } from "./expression.js";

export interface GenerateOptions {
  /** How many responses. Default 1. */
  count?: number;
  /** Makes the result repeatable. Default: a fixed seed. */
  seed?: string;
  /** Functions the survey's expressions call, as for `createSurvey`. */
  functions?: ExpressionFunctions;
  /** Hidden field values the survey's logic reads. */
  hidden?: Record<string, string>;
}

/** FNV-1a then mulberry32, as in `random.ts`. */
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

type Rng = () => number;
const int = (r: Rng, min: number, max: number) => min + Math.floor(r() * (max - min + 1));
const pick = <T>(r: Rng, list: readonly T[]): T => list[Math.floor(r() * list.length)]!;
const WORDS = ["alpha", "bravo", "delta", "ember", "fjord", "garnet", "harbor", "indigo", "juniper", "kestrel", "lumen", "maple"];
const words = (r: Rng, n: number) => Array.from({ length: n }, () => pick(r, WORDS)).join(" ");
const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** The number a range validator allows, if the question has one. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function range(q: Question): { min?: any; max?: any } {
  const v = ((q as { validators?: { type: string; min?: number; max?: number }[] }).validators ?? []).find((x) => x.type === "range");
  return v ? { min: v.min, max: v.max } : {};
}

function lengthRule(q: Question): { min: number; max: number } {
  const v = ((q as { validators?: { type: string; min?: number; max?: number }[] }).validators ?? []).find((x) => x.type === "length");
  return { min: v?.min ?? 1, max: v?.max ?? 200 };
}

function fromMask(r: Rng, mask: { type: string; pattern?: string; decimals?: number }): AnswerValue {
  if (mask.type === "pattern") {
    // Only the slots are stored: 9 a digit, a a letter, * either.
    return [...(mask.pattern ?? "")]
      .flatMap((c) => (c === "9" ? [String(int(r, 0, 9))] : c === "a" ? [String.fromCharCode(97 + int(r, 0, 25))] : c === "*" ? [r() < 0.5 ? String(int(r, 0, 9)) : String.fromCharCode(97 + int(r, 0, 25))] : []))
      .join("");
  }
  const d = mask.decimals ?? 0;
  return Math.round((r() * 1000) * 10 ** d) / 10 ** d;
}

/** One random answer for a question, or undefined when this question can't be generated. */
function answerFor(q: Question, r: Rng): AnswerValue | undefined {
  const choices = (): Choice[] => ("choices" in q && Array.isArray(q.choices) ? (q.choices as Choice[]) : []);
  switch (q.type) {
    case "text": {
      if (q.mask) return fromMask(r, q.mask);
      const n = int(r, 1, 9999);
      switch (q.inputType) {
        case "email":
          return `user${n}@example.com`;
        case "url":
          return `https://example.com/page-${n}`;
        case "number": {
          const { min = 0, max = 100 } = range(q);
          return int(r, Math.ceil(Number(min)), Math.floor(Number(max))) as unknown as AnswerValue;
        }
        case "date": {
          const lo = String(range(q).min ?? "2000-01-01");
          const hi = String(range(q).max ?? "2025-12-28");
          const start = Date.parse(lo);
          const end = Date.parse(hi);
          return new Date(start + Math.floor(r() * (end - start + 1))).toISOString().slice(0, 10);
        }
        case "time": {
          const lo = String(range(q).min ?? "00:00");
          const hi = String(range(q).max ?? "23:59");
          const [a, b] = [lo, hi].map((t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))) as [number, number];
          const m = int(r, a, b);
          return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
        }
        case "phone":
        case "tel":
          return q.inputType === "phone" ? `+359888${pad(int(r, 0, 999999), 6)}` : `0888${pad(int(r, 0, 999999), 6)}`;
        default: {
          const { min, max } = lengthRule(q);
          let text = words(r, int(r, 1, 3));
          while (text.length < min) text += ` ${words(r, 1)}`;
          return text.slice(0, Math.max(min, Math.min(max, 200)));
        }
      }
    }
    case "comment": {
      const { min, max } = lengthRule(q);
      let text = words(r, int(r, 5, 25));
      while (text.length < min) text += ` ${words(r, 3)}`;
      return text.slice(0, Math.max(min, Math.min(max, 2000)));
    }
    case "single-choice":
    case "dropdown": {
      const list = choices();
      return list.length ? pick(r, list).value : undefined;
    }
    case "multiple-choice": {
      const list = choices();
      if (!list.length) return undefined;
      const exclusive = list.filter((c) => c.exclusive);
      if (exclusive.length && r() < 0.15) return [pick(r, exclusive).value];
      const plain = list.filter((c) => !c.exclusive);
      const n = int(r, 1, Math.min(plain.length, 3));
      const pool = [...plain];
      const out: string[] = [];
      for (let i = 0; i < n && pool.length; i++) out.push(pool.splice(int(r, 0, pool.length - 1), 1)[0]!.value);
      return out;
    }
    case "image-choice": {
      const list = choices();
      if (!list.length) return undefined;
      return q.multiple ? [pick(r, list).value] : pick(r, list).value;
    }
    case "tags": {
      const list = choices();
      return list.length ? [pick(r, list).value] : undefined;
    }
    case "ranking": {
      const list = [...choices()];
      for (let i = list.length - 1; i > 0; i--) {
        const j = int(r, 0, i);
        [list[i], list[j]] = [list[j]!, list[i]!];
      }
      return list.map((c) => c.value);
    }
    case "rating":
      return int(r, q.min, q.max);
    case "slider": {
      const steps = Math.floor((q.max - q.min) / q.step);
      return q.min + int(r, 0, steps) * q.step;
    }
    case "boolean":
      return q.consent ? true : r() < 0.5;
    case "matrix": {
      const out: Record<string, string | string[]> = {};
      for (const row of q.rows) setOwn(out, row.value, q.multiple ? [pick(r, q.columns).value] : pick(r, q.columns).value);
      return out as AnswerValue;
    }
    case "multi-text":
      return Object.fromEntries(q.items.map((item) => [item.value, words(r, 1)])) as AnswerValue;
    case "grid": {
      const rows = q.addRows ? Array.from({ length: Math.max(q.minRows ?? 1, int(r, 1, Math.min(q.maxRows ?? 3, 3))) }, (_, i) => `r${i + 1}`) : q.rows.map((x) => x.value);
      const out: Record<string, Record<string, string | number | boolean>> = {};
      for (const row of rows) {
        setOwn(
          out,
          row,
          Object.fromEntries(
            q.columns.map((c) => [
              c.value,
              c.cellType === "number" ? int(r, 0, 100) : c.cellType === "boolean" ? r() < 0.5 : c.cellType === "dropdown" ? pick(r, c.choices ?? []).value : words(r, 1),
            ]),
          ),
        );
      }
      return out as AnswerValue;
    }
    case "location": {
      // A point near Sofia, or a short path or triangle around it.
      const at = (): number[] => [23 + r() * 0.5, 42.5 + r() * 0.4];
      if (q.mode === "path") return { type: "LineString", coordinates: [at(), at(), at()] } as AnswerValue;
      if (q.mode === "area") {
        const [a, b, c] = [at(), at(), at()];
        return { type: "Polygon", coordinates: [[a, b, c, a]] } as AnswerValue;
      }
      return { type: "Point", coordinates: at(), accuracy: 5 + int(r, 0, 20) } as AnswerValue;
    }
    case "barcode":
      return { text: String(int(r, 100000000, 999999999)) } as AnswerValue;
    case "constant-sum": {
      // Random weights, shared out so that the shares add up to the total exactly.
      const weights = q.choices.map(() => int(r, 1, 10));
      const all = weights.reduce((a, b) => a + b, 0);
      const shares = weights.map((w) => Math.round(((q.total * w) / all) * 100) / 100);
      shares[shares.length - 1] = Math.round((q.total - shares.slice(0, -1).reduce((a, b) => a + b, 0)) * 100) / 100;
      return Object.fromEntries(q.choices.map((c, i) => [c.value, String(shares[i])])) as AnswerValue;
    }
    case "hotspot":
      return q.multiple ? [pick(r, q.regions).value] : pick(r, q.regions).value;
    case "card-sort":
      return Object.fromEntries(q.cards.map((c) => [c.value, pick(r, q.groups).value])) as AnswerValue;
    case "maxdiff": {
      const design = maxdiffDesign(q.choices.map((c) => c.value), q.sets, q.perSet, String(int(r, 0, 1_000_000_000)));
      const out: Record<string, string[]> = {};
      design.forEach((set, i) => {
        const best = pick(r, set);
        const worst = pick(r, set.filter((v) => v !== best));
        out[String(i + 1)] = [best, worst, ...set.filter((v) => v !== best && v !== worst)];
      });
      return out as AnswerValue;
    }
    default:
      // Files, signatures, computed values and custom types.
      return undefined;
  }
}

/** The questions of `elements`, going into panels that don't repeat. */
const flat = (elements: readonly unknown[]): Question[] =>
  (elements as (Question | Panel)[]).flatMap((el) => (el.type === "panel" ? ((el as Panel).repeat ? [] : flat((el as Panel).elements)) : isQuestion(el) ? [el] : []));

/** Answers for the questions of `elements` that are visible, one pass in document order. */
function fill(elements: readonly unknown[], r: Rng, answers: Answers): void {
  for (const el of elements as (Question | Panel)[]) {
    if (el.type === "panel") {
      const panel = el as Panel;
      if (panel.repeat) {
        const min = panel.repeat.min ?? 0;
        const max = panel.repeat.max ?? 3;
        const from = panel.repeat.from ? own(answers, panel.repeat.from) : undefined;
        const picked = panel.repeat.from ? (Array.isArray(from) ? (from as string[]) : [from].filter((x): x is string => typeof x === "string")) : null;
        const n = picked ? Math.min(picked.length, max) : int(r, Math.max(min, 1), Math.max(min, Math.min(max, 3)));
        setOwn(answers, panel.id, Array.from({ length: n }, (_, i) => {
          const item: Answers = picked ? { [ITEM_CHOICE]: picked[i]! } : {};
          for (const q of flat(panel.elements)) {
            const v = answerFor(q, r);
            if (v !== undefined) setOwn(item, q.id, v);
          }
          return item;
        }) as unknown as AnswerValue);
      } else fill(panel.elements, r, answers);
    } else if (isQuestion(el) && own(answers, el.id) === undefined) {
      const v = answerFor(el, r);
      if (v !== undefined) setOwn(answers, el.id, v);
    }
  }
}

/** Random responses that follow `survey`'s logic and validate against it. Returns fewer than `count` only when none could be made valid. */
export function generateResponses(source: Survey, options: GenerateOptions = {}): Answers[] {
  const survey = resolveChoiceLists(source);
  const count = Math.max(0, Math.min(options.count ?? 1, 10_000));
  const out: Answers[] = [];
  const logicOptions = { ...(options.hidden ? { hidden: options.hidden } : {}), ...(options.functions ? { functions: options.functions } : {}) } as Parameters<typeof resolveLogic>[2];
  for (let n = 0; n < count && out.length < count; n++) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const r = stream(`${options.seed ?? "kvesto-test"}:${n}:${attempt}`);
      const answers: Answers = {};
      // Answers change what is visible, so go round until nothing new appears (a few passes are enough in practice).
      for (let pass = 0; pass < 4; pass++) {
        const logic = resolveLogic(survey, answers, logicOptions);
        const before = Object.keys(answers).length;
        for (const page of survey.pages) {
          if (!logic.visiblePages.has(page.id)) continue;
          fill(page.elements, r, answers);
        }
        for (const key of Object.keys(answers)) if (!logic.visibleQuestions.has(key) && !logic.visiblePanels.has(key)) delete answers[key];
        if (Object.keys(answers).length === before) break;
      }
      // Drop what hidden branches left behind, and what the validators refuse and nothing requires.
      const result = validateAnswers(survey, answers, logicOptions as never);
      for (const issue of result.issues) delete answers[issue.questionId];
      const check = validateAnswers(survey, answers, logicOptions as never);
      if (check.issues.length === 0) {
        out.push(answers);
        break;
      }
    }
  }
  return out;
}
