/**
 * Counting as the responses are read (step 4.6): accumulators that take one response at a time and give, at any
 * moment, what the array functions give for the responses added so far. A server reading responses a page at a time
 * keeps the counts, sums and a few samples, never the responses. `summarizeResponses`, `completionStats` and
 * `quizScores` are thin wrappers over the accumulators here, so both give the same output.
 */
import { formatLocation } from "./location.js";
import { repeatItems, resolveLogic } from "./logic.js";
import { questionType } from "./question-types.js";
import { own, OTHER_CHOICE, otherKey, allQuestions, localizeSurvey, textOf, walkElements, type LocalizedText, type AnswerValue, type GridAnswer, type MatrixAnswer, type FileAnswer, type Question, type Survey, type SurveyResponse } from "@kvesto/schema";
import type { CompletionStats, GridCellSummary, MetricSummary, PanelHeading, QuestionSummary, QuizScores } from "./summary.js";

/** Takes responses one at a time; `result()` is what the matching array function gives for the responses added so far. */
export interface Accumulator<T> {
  add(response: SurveyResponse): void;
  /** What the function gives for the responses added so far. Can be called at any time and more than once; it changes nothing. */
  result(): T;
}

/** Every response added to `accumulator`, in order, and its result. */
export function feed<T>(accumulator: Accumulator<T>, responses: Iterable<SurveyResponse>): T {
  for (const r of responses) accumulator.add(r);
  return accumulator.result();
}

/**
 * The order the responses come in. The array functions take them oldest first (their samples are the last ones of the
 * array); a server reading the newest first says so, and gets the same samples.
 */
export type FeedOrder = "oldest-first" | "newest-first";

/**
 * The newest values, newest first, as `values.slice(-size).reverse()` gives them over every value in oldest-first
 * order. Each response pushes its own values in item order, in one call (in `newest-first` order a call is one
 * response, read from its last value back). A `size` that keeps a fixed number (1 or more) keeps
 * only those; any other (0, negative, not finite: "all" or "all but the oldest" for `slice`) keeps every value.
 */
export class Tail<T> {
  /** How many values were pushed in all. */
  count = 0;
  private readonly limit: number | undefined;
  /** oldest-first: the values (only the newest `limit` matter); newest-first with a limit: the kept ones, newest first. */
  private kept: T[] = [];
  /** newest-first without a limit: each response's values, newest response first. */
  private chunks: T[][] = [];

  /** `size` as for `slice(-size)`; `null` keeps nothing (only `count`). */
  constructor(
    private readonly size: number | null,
    private readonly order: FeedOrder,
  ) {
    if (size === null) this.limit = 0;
    else {
      const keep = Math.trunc(size);
      this.limit = Number.isFinite(keep) && keep >= 1 ? keep : undefined;
    }
  }

  push(values: readonly T[]): void {
    this.count += values.length;
    if (this.limit === 0 || !values.length) return;
    if (this.order === "oldest-first") {
      for (const v of values) this.kept.push(v);
      if (this.limit !== undefined && this.kept.length > this.limit * 2 + 16) this.kept.splice(0, this.kept.length - this.limit);
    } else if (this.limit !== undefined) {
      for (let i = values.length - 1; i >= 0 && this.kept.length < this.limit; i--) this.kept.push(values[i]!);
    } else this.chunks.push([...values]);
  }

  result(): T[] {
    if (this.limit === 0) return [];
    if (this.order === "oldest-first") return this.kept.slice(-this.size!).reverse();
    if (this.limit !== undefined) return [...this.kept];
    const all: T[] = [];
    for (let i = this.chunks.length - 1; i >= 0; i--) for (const v of this.chunks[i]!) all.push(v);
    return all.slice(-this.size!).reverse();
  }
}

/**
 * Numbers in the order they were added, as compactly as they allow: one byte each while they are whole numbers from
 * -128 to 127 (ratings, most shares), four while they fit an `Int32Array`, eight otherwise.
 */
class NumberLog {
  length = 0;
  private data: Int8Array | Int32Array | Float64Array = new Int8Array(16);

  push(v: number): void {
    const wide = Number.isInteger(v) && Math.abs(v) <= 0x7fffffff ? (v >= -128 && v <= 127 ? Int8Array : Int32Array) : Float64Array;
    const rank = (type: unknown) => (type === Int8Array ? 0 : type === Int32Array ? 1 : 2);
    const current = this.data.constructor;
    if (rank(wide) > rank(current) || this.length === this.data.length) {
      const type = rank(wide) > rank(current) ? wide : (current as typeof Float64Array);
      const next = new type(this.length === this.data.length ? this.data.length * 2 : this.data.length);
      for (let i = 0; i < this.length; i++) next[i] = this.data[i]!;
      this.data = next;
    }
    this.data[this.length++] = v;
  }

  at(i: number): number {
    return this.data[i]!;
  }
}

/** Above this, a sum of whole numbers may round, and the order of adding then matters. */
const EXACT = 2 ** 53;

/**
 * A sum that is, to the last bit, what adding the numbers one by one from 0 in oldest-first order gives, whatever the
 * order they are added in: a rounded average, a share or a score is then the same as `summarizeResponses` gives it.
 * Oldest first, it is a running sum. Newest first, the numbers are kept (not the responses: see `NumberLog`) and
 * added from the last one back when the sum is asked for, unless they are all whole and small enough that every
 * order gives the same exact sum.
 */
export class OrderedSum {
  n = 0;
  private running = 0;
  /** Newest first: the numbers, and whether they are all whole with their absolute sum under 2^53. */
  private readonly log: NumberLog | undefined;
  private whole = true;
  private magnitude = 0;

  constructor(order: FeedOrder) {
    if (order === "newest-first") this.log = new NumberLog();
  }

  add(v: number): void {
    this.n++;
    this.running += v;
    if (!this.log) return;
    this.log.push(v);
    if (this.whole) {
      this.magnitude += Math.abs(v);
      if (!Number.isInteger(v) || this.magnitude >= EXACT) this.whole = false;
    }
  }

  get sum(): number {
    if (!this.log || this.whole) return this.running;
    let sum = 0;
    for (let i = this.log.length - 1; i >= 0; i--) sum += this.log.at(i);
    return sum;
  }
}

/**
 * The score of a metric from how many gave each number (`counts`: number → how many), as `ratingMetric` gives it from
 * the numbers. `sum` is the sum of the numbers in the order they came (for the CES average); without it, it is worked
 * out from the counts. `counts` is not empty.
 */
export function ratingMetricOfCounts(type: MetricSummary["type"], min: number, max: number, counts: ReadonlyMap<number, number>, sum?: number): MetricSummary {
  let n = 0;
  for (const c of counts.values()) n += c;
  const part = (key: string, test: (v: number) => boolean) => {
    let count = 0;
    for (const [v, c] of counts) if (test(v)) count += c;
    return { key, count, percent: Math.round((count / n) * 1000) / 10 };
  };
  const round = (x: number) => Math.round(x * 10) / 10;
  if (type === "nps") {
    const parts = [part("promoters", (v) => v >= 9), part("passives", (v) => v >= 7 && v <= 8), part("detractors", (v) => v <= 6)];
    return { type, score: round(parts[0]!.percent - parts[2]!.percent), unit: "points", parts };
  }
  if (type === "ces") {
    let total = sum;
    if (total === undefined) {
      total = 0;
      for (const [v, c] of counts) total += v * c;
    }
    const parts = [part("agree", (v) => v >= max - 1), part("neutral", (v) => v > min + 1 && v < max - 1), part("disagree", (v) => v <= min + 1)];
    return { type, score: round(total / n), unit: "avg", parts };
  }
  // CSAT and Likert: the top two points against the bottom two.
  const parts = [part("top", (v) => v >= max - 1), part("middle", (v) => v > min + 1 && v < max - 1), part("bottom", (v) => v <= min + 1)];
  return { type, score: parts[0]!.percent, unit: "%", parts };
}

/** How many of each number (a `Map`, so a number outside the scale or not whole still counts). */
const countNumber = (counts: Map<number, number>, v: number) => counts.set(v, (counts.get(v) ?? 0) + 1);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** One question's running summary: `add` gets the non-empty values of one response (several in a repeating panel). */
interface QuestionState {
  add(values: unknown[], response: SurveyResponse): void;
  /** Sets the question's fields on `summary`, in the order `summarizeResponses` always set them. */
  fill(summary: QuestionSummary): void;
}

/** A count per option, as `summarizeResponses` keeps them: options with the same value share one count. */
function tally(options: { value: string; label: string | LocalizedText }[], key: (v: unknown) => unknown[]) {
  const counts = new Map(options.map((o) => [o.value, 0]));
  return {
    add(v: unknown) {
      for (const k of key(v)) if (counts.has(k as string)) counts.set(k as string, counts.get(k as string)! + 1);
    },
    result: () => options.map((o) => ({ value: o.value, label: textOf(o.label), count: counts.get(o.value)! })),
  };
}

export interface SummaryAccumulatorOptions {
  /** How many of the newest answers to keep as samples. Default 5. As for `summarizeResponses`, 0 keeps all. */
  sampleSize?: number;
  locale?: string;
  /** The order the responses are added in. Default `oldest-first`. */
  order?: FeedOrder;
}

/** `summarizeResponses` one response at a time. The survey is localized and walked once, here. */
export function summaryAccumulator(survey: Survey, options: SummaryAccumulatorOptions = {}): Accumulator<QuestionSummary[]> {
  return createSummaryAccumulator(survey, options, true);
}

/**
 * The summary accumulator. Without `samples` no sample is kept at all (the shared report shows none), whatever
 * `sampleSize` says; the counts and averages are the same.
 */
export function createSummaryAccumulator(source: Survey, options: SummaryAccumulatorOptions, samples: boolean): Accumulator<QuestionSummary[]> {
  const sampleSize = options.sampleSize ?? 5;
  const order = options.order ?? "oldest-first";
  const tail = <T>() => new Tail<T>(samples ? sampleSize : null, order);
  // Labels in the requested locale (or the survey's default one).
  const survey = localizeSurvey(source, options.locale);
  const headings = new Map<string, PanelHeading>();
  const panelsOf = new Map<string, PanelHeading[]>();
  const repeatOf = new Map<string, string>();
  /** The repeating panels around each question, outermost first. */
  const chainOf = new Map<string, string[]>();
  walkElements(survey, (el, at) => {
    if (el.type === "panel") headings.set(el.id, { id: el.id, ...(el.title ? { title: textOf(el.title) } : {}) });
    else panelsOf.set(el.id, at.panels.map((id) => headings.get(id)!));
    if (at.repeats) {
      repeatOf.set(el.id, at.repeats.at(-1)!);
      chainOf.set(el.id, at.repeats);
    }
  });
  // A question inside a repeating panel is summarised over every item of the response.
  const answersTo = (r: SurveyResponse, questionId: string, key = questionId): (AnswerValue | undefined)[] => {
    const chain = chainOf.get(questionId);
    if (!chain) return [own(r.answers, key)];
    // Every item of the outer panel, and every item of the panel inside it.
    let items = repeatItems(r.answers[chain[0]!]);
    for (const inner of chain.slice(1)) items = items.flatMap((item) => repeatItems(own(item, inner)));
    return items.map((item) => own(item, key));
  };

  const questions = allQuestions(survey).map((question) => ({ question, answered: 0, state: stateOf(question) }));

  function stateOf(question: Question): QuestionState {
    const numbers = (mean: OrderedSum, values: unknown[]) => {
      for (const v of values) if (typeof v === "number") mean.add(v);
    };
    const average = (summary: QuestionSummary, mean: OrderedSum) => {
      if (mean.n) summary.average = mean.sum / mean.n;
    };
    switch (question.type) {
      case "single-choice":
      case "dropdown":
      case "multiple-choice": {
        const counts = tally(
          question.other ? [...question.choices, { value: OTHER_CHOICE, label: question.other.label === undefined ? "Other" : textOf(question.other.label) }] : question.choices,
          (v) => (Array.isArray(v) ? v : [String(v)]),
        );
        const texts = question.other ? tail<string>() : undefined;
        return {
          add(values, r) {
            for (const v of values) counts.add(v);
            if (texts) texts.push(answersTo(r, question.id, otherKey(question.id)).filter((t): t is string => typeof t === "string" && t !== ""));
          },
          fill(summary) {
            summary.counts = counts.result();
            if (texts?.count) summary.otherTexts = texts.result();
          },
        };
      }
      case "boolean": {
        const counts = tally(
          [
            { value: "true", label: textOf(question.labelTrue) || "Yes" },
            { value: "false", label: textOf(question.labelFalse) || "No" },
          ],
          (v) => [String(v)],
        );
        return { add: (values) => values.forEach(counts.add), fill: (summary) => void (summary.counts = counts.result()) };
      }
      case "rating": {
        const opts = Array.from({ length: question.max - question.min + 1 }, (_, i) => String(question.min + i));
        const counts = tally(opts.map((o) => ({ value: o, label: o })), (v) => [String(v)]);
        const mean = new OrderedSum(order);
        const given = new Map<number, number>();
        return {
          add(values) {
            for (const v of values) {
              counts.add(v);
              if (typeof v === "number") {
                mean.add(v);
                countNumber(given, v);
              }
            }
          },
          fill(summary) {
            summary.counts = counts.result();
            average(summary, mean);
            if (question.metric && mean.n) summary.metric = ratingMetricOfCounts(question.metric, question.min, question.max, given, mean.sum);
          },
        };
      }
      case "text":
      case "comment":
      case "computed": {
        // A number or amount mask stores numbers: average them. A computed question's other values are shown like text.
        const mean = new OrderedSum(order);
        const kept = tail<unknown>();
        const show = question.type === "computed" ? (v: unknown) => (Array.isArray(v) ? v.join(", ") : String(v)) : String;
        return {
          add(values) {
            numbers(mean, values);
            kept.push(values);
          },
          fill(summary) {
            average(summary, mean);
            summary.samples = kept.result().map(show);
          },
        };
      }
      case "matrix": {
        const rows = question.rows.map(() => ({ answered: 0, counts: new Map(question.columns.map((c) => [c.value, 0])) }));
        return {
          add(values) {
            question.rows.forEach((row, i) => {
              const state = rows[i]!;
              for (const v of values) {
                const cell = isRecord(v) ? own(v as MatrixAnswer, row.value) : undefined;
                if (typeof cell !== "string" && !Array.isArray(cell)) continue;
                state.answered++;
                for (const c of Array.isArray(cell) ? cell : [cell]) if (state.counts.has(c)) state.counts.set(c, state.counts.get(c)! + 1);
              }
            });
          },
          fill(summary) {
            summary.matrix = question.rows.map((row, i) => ({
              value: row.value,
              label: textOf(row.label),
              answered: rows[i]!.answered,
              counts: question.columns.map((c) => ({ value: c.value, label: textOf(c.label), count: rows[i]!.counts.get(c.value)! })),
            }));
          },
        };
      }
      case "grid": {
        // Rows respondents added are summed up together as one row.
        const declared = new Set(question.rows.map((r) => r.value));
        const gridRows = [
          ...question.rows.map((r) => ({ value: r.value, label: r.label, has: (k: string) => k === r.value })),
          ...(question.addRows ? [{ value: "*", label: "Added rows" as string | LocalizedText, has: (k: string) => !declared.has(k) }] : []),
        ];
        const optionsOf = question.columns.map((col) =>
          col.cellType === "dropdown"
            ? (col.choices ?? [])
            : col.cellType === "boolean"
              ? [
                  { value: "true", label: "Yes" },
                  { value: "false", label: "No" },
                ]
              : undefined,
        );
        const state = gridRows.map(() => ({
          answered: 0,
          columns: question.columns.map((_, j) => ({ answered: 0, mean: new OrderedSum(order), counts: optionsOf[j]?.map(() => 0) })),
        }));
        return {
          add(values) {
            for (const v of values) {
              if (!isRecord(v)) continue;
              for (const [k, cells] of Object.entries(v as GridAnswer)) {
                if (!cells || typeof cells !== "object") continue;
                gridRows.forEach((row, i) => {
                  if (!row.has(k)) return;
                  const at = state[i]!;
                  if (Object.values(cells).some((x) => x !== "")) at.answered++;
                  question.columns.forEach((col, j) => {
                    const x = own(cells, col.value);
                    if (x === undefined || x === "") return;
                    const column = at.columns[j]!;
                    column.answered++;
                    if (col.cellType === "number") {
                      if (typeof x === "number") column.mean.add(x);
                    } else if (column.counts) optionsOf[j]!.forEach((o, m) => void (String(x) === o.value && column.counts![m]!++));
                  });
                });
              }
            }
          },
          fill(summary) {
            summary.grid = gridRows.map((row, i) => ({
              value: row.value,
              label: textOf(row.label),
              answered: state[i]!.answered,
              columns: question.columns.map((col, j) => {
                const at = state[i]!.columns[j]!;
                const column: GridCellSummary = { value: col.value, label: textOf(col.label), answered: at.answered };
                if (col.cellType === "number") {
                  if (at.mean.n) column.average = at.mean.sum / at.mean.n;
                } else if (at.counts) column.counts = optionsOf[j]!.map((o, m) => ({ value: o.value, label: textOf(o.label), count: at.counts![m]! }));
                return column;
              }),
            }));
          },
        };
      }
      case "ranking": {
        const choices = question.choices.map(() => ({ sum: 0, n: 0, first: 0 }));
        return {
          add(values) {
            for (const v of values) {
              if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) continue;
              question.choices.forEach((c, k) => {
                const i = v.indexOf(c.value);
                if (i < 0) return;
                const at = choices[k]!;
                at.sum += i + 1;
                at.n++;
                if (i === 0) at.first++;
              });
            }
          },
          fill(summary) {
            summary.ranking = question.choices
              .map((c, k) => {
                const at = choices[k]!;
                return { value: c.value, label: textOf(c.label), averageRank: at.n ? at.sum / at.n : 0, firstPlace: at.first };
              })
              .sort((a, b) => a.averageRank - b.averageRank);
          },
        };
      }
      case "signature":
      case "recording":
      case "file": {
        const files = tail<FileAnswer>();
        return {
          add(values) {
            files.push(values.flatMap((v) => (Array.isArray(v) ? (v as FileAnswer[]).filter((f) => typeof f === "object") : [])));
          },
          fill(summary) {
            summary.fileCount = files.count;
            summary.files = files.result();
          },
        };
      }
      case "location":
      case "barcode":
      case "multi-text": {
        const kept = tail<unknown>();
        const show =
          question.type === "location"
            ? (v: unknown) => formatLocation(v as never)
            : question.type === "barcode"
              ? (v: unknown) => (typeof v === "object" && v !== null && "text" in v ? String(v.text) : "")
              : (v: unknown) =>
                  question.items
                    .map((item) => [item.label, own(v as Record<string, unknown>, item.value)] as const)
                    .filter(([, x]) => typeof x === "string" && x !== "")
                    .map(([label, x]) => `${label}: ${x}`)
                    .join("; ");
        return { add: (values) => kept.push(values), fill: (summary) => void (summary.samples = kept.result().map(show)) };
      }
      case "slider": {
        const mean = new OrderedSum(order);
        return { add: (values) => numbers(mean, values), fill: (summary) => average(summary, mean) };
      }
      case "tags": {
        const counts = tally(question.choices, (v) => (Array.isArray(v) ? v.map(String) : []));
        const known = new Set(question.choices.map((c) => c.value));
        const custom = tail<string>();
        return {
          add(values) {
            for (const v of values) counts.add(v);
            custom.push(values.flatMap((v) => (Array.isArray(v) ? v.map(String).filter((x) => !known.has(x)) : [])));
          },
          fill(summary) {
            summary.counts = counts.result();
            if (custom.count) summary.samples = custom.result();
          },
        };
      }
      case "image-choice":
      case "hotspot": {
        const counts = tally(question.type === "hotspot" ? question.regions : question.choices, (v) => (Array.isArray(v) ? v.map(String) : [String(v)]));
        return { add: (values) => values.forEach(counts.add), fill: (summary) => void (summary.counts = counts.result()) };
      }
      case "constant-sum": {
        const sums = question.choices.map(() => new OrderedSum(order));
        let records = 0;
        return {
          add(values) {
            for (const v of values) {
              if (typeof v !== "object" || v === null || Array.isArray(v)) continue;
              records++;
              question.choices.forEach((c, k) => sums[k]!.add(Number(own(v as Record<string, string>, c.value)) || 0));
            }
          },
          fill(summary) {
            summary.shares = question.choices
              .map((c, k) => {
                const average = records ? sums[k]!.sum / records : 0;
                return { value: c.value, label: textOf(c.label), average, percent: (average / question.total) * 100 };
              })
              .sort((a, b) => b.average - a.average);
          },
        };
      }
      case "card-sort": {
        // Cards are the rows and groups the columns: how often each card went into each group.
        const cards = question.cards.map(() => ({ answered: 0, counts: question.groups.map(() => 0) }));
        return {
          add(values) {
            question.cards.forEach((card, i) => {
              for (const v of values) {
                const cell = typeof v === "object" && v !== null && !Array.isArray(v) ? own(v as MatrixAnswer, card.value) : undefined;
                if (typeof cell !== "string") continue;
                cards[i]!.answered++;
                question.groups.forEach((g, j) => void (cell === g.value && cards[i]!.counts[j]!++));
              }
            });
          },
          fill(summary) {
            summary.matrix = question.cards.map((card, i) => ({
              value: card.value,
              label: textOf(card.label),
              answered: cards[i]!.answered,
              counts: question.groups.map((g, j) => ({ value: g.value, label: textOf(g.label), count: cards[i]!.counts[j]! })),
            }));
          },
        };
      }
      case "maxdiff": {
        const tallies = new Map(question.choices.map((c) => [c.value, { shown: 0, best: 0, worst: 0 }]));
        return {
          add(values) {
            for (const v of values) {
              if (typeof v !== "object" || v === null || Array.isArray(v)) continue;
              for (const picks of Object.values(v as MatrixAnswer)) {
                if (!Array.isArray(picks)) continue;
                picks.forEach((p, i) => {
                  const t = tallies.get(p);
                  if (!t) return;
                  t.shown++;
                  if (i === 0) t.best++;
                  else if (i === 1) t.worst++;
                });
              }
            }
          },
          fill(summary) {
            summary.maxdiff = question.choices
              .map((c) => {
                const t = tallies.get(c.value)!;
                return { value: c.value, label: textOf(c.label), ...t, score: t.shown ? (t.best - t.worst) / t.shown : 0 };
              })
              .sort((a, b) => b.score - a.score);
          },
        };
      }
      default: {
        // A registered custom type: its own summary (which needs every value, in the order they came), or the latest answers.
        const def = questionType(question.type);
        const show = (v: unknown) => (typeof v === "object" ? JSON.stringify(v) : String(v));
        if (!def?.summarize) {
          const kept = tail<unknown>();
          return { add: (values) => kept.push(values), fill: (summary) => void (summary.samples = kept.result().map(show)) };
        }
        const chunks: unknown[][] = [];
        return {
          add: (values) => void (values.length && chunks.push(values)),
          fill(summary) {
            const values: unknown[] = [];
            const ordered = order === "oldest-first" ? chunks : [...chunks].reverse();
            for (const chunk of ordered) for (const v of chunk) values.push(v);
            const custom = def.summarize!(question as never, values as AnswerValue[]);
            if (custom) Object.assign(summary, custom);
            else summary.samples = (samples ? values.slice(-sampleSize).reverse() : []).map(show);
          },
        };
      }
    }
  }

  return {
    add(r) {
      for (const q of questions) {
        const values = answersTo(r, q.question.id).filter((v) => v !== undefined && v !== null && v !== "");
        q.answered += values.length;
        q.state.add(values, r);
      }
    },
    result() {
      return questions.map(({ question, answered, state }) => {
        const summary: QuestionSummary = {
          question,
          panels: panelsOf.get(question.id) ?? [],
          ...(repeatOf.has(question.id) ? { repeat: repeatOf.get(question.id)! } : {}),
          answered,
        };
        state.fill(summary);
        return summary;
      });
    },
  };
}

/** `completionStats` one response at a time. */
export function completionAccumulator(survey: Survey, options: { locale?: string } = {}): Accumulator<CompletionStats> {
  const questions = allQuestions(localizeSurvey(survey, options.locale));
  // The questions of a repeating panel are in each item of it, not in the survey-level logic: shown with the panel.
  const repeatOf = new Map<string, string>();
  walkElements(survey, (el, at) => {
    if (at.repeat) repeatOf.set(el.id, at.repeat);
  });
  const reached = questions.map(() => 0);
  let started = 0;
  let completed = 0;
  return {
    add(r) {
      started++;
      if (r.status !== "partial") completed++;
      let last = -1;
      questions.forEach((q, i) => {
        const v = own(r.answers, q.id);
        if (v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && v.length === 0)) last = i;
      });
      const furthest = r.status === "partial" ? last : questions.length - 1;
      const logic = resolveLogic(survey, r.answers);
      for (let i = 0; i <= furthest; i++) {
        const id = questions[i]!.id;
        const repeat = repeatOf.get(id);
        if (repeat ? logic.visiblePanels.has(repeat) : logic.visibleQuestions.has(id)) reached[i]!++;
      }
    },
    result: () => ({
      started,
      completed,
      rate: started ? completed / started : 0,
      reached: questions.map((q, i) => ({ id: q.id, title: textOf(q.title), count: reached[i]! })),
    }),
  };
}

/** `quizScores` one response at a time. `order` is the order the responses are added in (default `oldest-first`). */
export function quizAccumulator(options: { order?: FeedOrder } = {}): Accumulator<QuizScores | null> {
  let n = 0;
  const sum = new OrderedSum(options.order ?? "oldest-first");
  let withPass = 0;
  let passed = 0;
  const counts = new Map<number, number>();
  return {
    add(r) {
      const q = r.meta?.quiz as { score?: number; max?: number; passed?: boolean } | undefined;
      if (typeof q?.score !== "number" || typeof q?.max !== "number") return;
      n++;
      sum.add(q.max ? q.score / q.max : 0);
      if (q.passed !== undefined) {
        withPass++;
        if (q.passed) passed++;
      }
      countNumber(counts, q.score);
    },
    result: () =>
      n
        ? {
            n,
            average: Math.round((sum.sum / n) * 100),
            passRate: withPass ? Math.round((passed / withPass) * 100) : null,
            distribution: [...counts.entries()].sort((a, b) => a[0] - b[0]).map(([score, count]) => ({ score, count })),
          }
        : null,
  };
}
