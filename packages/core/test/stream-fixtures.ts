/**
 * Surveys and responses for the accumulator tests (step 4.6): a survey with every question type, and responses made by
 * `generateResponses` and then spoiled at random with values of the wrong type, empty values, unknown choices,
 * numbers out of range, broken metadata, ties in `createdAt` and dates that don't parse.
 */
import { expect } from "vitest";
import { SurveySchema, OTHER_CHOICE, generateResponses, registerQuestionType, type QuestionTypeDefinition, type Survey, type SurveyResponse } from "../src/index.js";

const abc = [
  { value: "a", label: { en: "Apple", bg: "Ябълка" } },
  { value: "b", label: "Banana" },
];
const abcd = [...abc, { value: "c", label: "Cherry" }, { value: "d", label: "Date" }];

/** A custom type with its own summary, and one without. */
export const withSummary: QuestionTypeDefinition = {
  type: "x-colour",
  summarize: (_q, values) => (values.length % 3 === 2 ? (undefined as never) : { samples: values.map(String), counts: [{ value: "dark", label: "Dark", count: values.filter((v) => v === "#000000").length }], average: values.length }),
};
export const withoutSummary: QuestionTypeDefinition = { type: "x-plain" };
registerQuestionType(withSummary);
registerQuestionType(withoutSummary);

export const everyType: Survey = SurveySchema.parse({
  schemaVersion: 1,
  id: "every",
  title: { en: "Every type", bg: "Всички" },
  defaultLocale: "en",
  hiddenFields: ["src", "camp"],
  settings: { quiz: { passMark: 0.5 } },
  pages: [
    {
      id: "p1",
      title: { en: "Start", bg: "Начало" },
      elements: [
        { id: "fruit", type: "single-choice", title: { en: "Fruit", bg: "Плод" }, choices: abc, other: {} },
        { id: "fruits", type: "multiple-choice", title: "Fruits", choices: abcd, other: { label: "Something else" } },
        { id: "pick", type: "dropdown", title: "Pick", choices: abc },
        { id: "ok", type: "boolean", title: "OK?", labelTrue: "Sure" },
        { id: "nps", type: "rating", title: "Recommend", min: 0, max: 10, metric: "nps" },
        { id: "stars", type: "rating", title: "Stars", min: 1, max: 5, metric: "csat" },
        { id: "effort", type: "rating", title: "Effort", min: 1, max: 7, metric: "ces" },
        { id: "agree", type: "rating", title: "Agree", min: 1, max: 5, metric: "likert" },
        { id: "plain", type: "rating", title: "Plain", min: 1, max: 3 },
        { id: "name", type: "text", title: "Name", pii: true },
        { id: "amount", type: "text", title: "Amount", mask: { type: "number" } },
        { id: "bio", type: "comment", title: "About you" },
        { id: "sum", type: "computed", title: "Total", expr: "1 + 1" },
      ],
    },
    {
      id: "p2",
      title: "Grids",
      elements: [
        { id: "m", type: "matrix", title: "Matrix", rows: [{ value: "r1", label: "Speed" }, { value: "r2", label: "Price" }], columns: abcd },
        {
          id: "g",
          type: "grid",
          title: "Grid",
          addRows: true,
          rows: [{ value: "r1", label: "Row 1" }, { value: "r2", label: "Row 2" }],
          columns: [
            { value: "n", label: "Count", cellType: "number" },
            { value: "d", label: "Kind", cellType: "dropdown", choices: abc },
            { value: "b", label: "Yes", cellType: "boolean" },
            { value: "t", label: "Note", cellType: "text" },
          ],
        },
        { id: "rank", type: "ranking", title: "Rank", choices: abcd },
        { id: "split", type: "constant-sum", title: "Split", choices: abc, total: 10 },
        { id: "md", type: "maxdiff", title: "Best and worst", choices: abcd, sets: 2, perSet: 3 },
        { id: "cards", type: "card-sort", title: "Sort the cards", cards: abc, groups: [{ value: "g1", label: "One" }, { value: "g2", label: "Two" }] },
        { id: "spot", type: "hotspot", title: "Spot", image: "/plan.png", alt: "A plan", regions: [{ shape: "rect", value: "r", label: "Room", x: 10, y: 10, width: 20, height: 20 }, { shape: "circle", value: "c", label: "Hall", x: 60, y: 60, radius: 8 }] },
        { id: "tags", type: "tags", title: "Tags", choices: abc },
        { id: "pic", type: "image-choice", title: "Picture", multiple: true, choices: [{ value: "a", label: "Apple", imageUrl: "/a.png" }, { value: "b", label: "Pear", imageUrl: "/b.png" }] },
        { id: "vol", type: "slider", title: "Volume", min: 0, max: 10 },
      ],
    },
    {
      id: "p3",
      elements: [
        { id: "file", type: "file", title: "File", multiple: true },
        { id: "sig", type: "signature", title: "Sign" },
        { id: "rec", type: "recording", title: "Record" },
        { id: "loc", type: "location", title: "Where" },
        { id: "code", type: "barcode", title: "Code" },
        { id: "multi", type: "multi-text", title: "Contact", items: [{ value: "first", label: "First name" }, { value: "last", label: "Last name" }] },
        { id: "extra", type: "text", title: "Why OK?", visibleIf: { question: "ok", op: "eq", value: true } },
        { id: "box", type: "panel", title: "A panel", elements: [{ id: "inner", type: "single-choice", title: "Inside", choices: abc }] },
        {
          id: "kids",
          type: "panel",
          title: "Children",
          repeat: { min: 0, max: 3 },
          elements: [
            { id: "kid", type: "text", title: "Child name" },
            { id: "kidAge", type: "rating", title: "Age group", min: 1, max: 5 },
            { id: "toys", type: "panel", title: "Toys", repeat: { min: 0, max: 2 }, elements: [{ id: "toy", type: "single-choice", title: "Toy", choices: abc, other: {} }] },
          ],
        },
        { id: "colour", type: "x-colour", title: "Colour" },
        { id: "thing", type: "x-plain", title: "Thing" },
      ],
    },
    { id: "p4", title: "Last", visibleIf: { question: "ok", op: "eq", value: false }, elements: [{ id: "last", type: "single-choice", title: "Last one", choices: abc }] },
  ],
});

/** mulberry32. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const QUESTION_IDS = ["fruit", "fruits", "pick", "ok", "nps", "stars", "effort", "agree", "plain", "name", "amount", "bio", "sum", "m", "g", "rank", "split", "md", "cards", "spot", "tags", "pic", "vol", "file", "sig", "rec", "loc", "code", "multi", "extra", "box", "inner", "kids", "colour", "thing", "last", "fruit.other", "fruits.other"];
const PAGE_IDS = ["p1", "p2", "p3", "p4"];
const file = (name: string) => ({ name, type: "image/png", size: 3, url: `/files/${name}` });

/** A value that may be anything at all. */
function garbage(next: () => number): unknown {
  const num = () => {
    const pick = Math.floor(next() * 8);
    if (pick === 0) return -1;
    if (pick === 1) return 11;
    if (pick === 2) return 2.5;
    if (pick === 3) return 1e9;
    if (pick === 4) return 0.25;
    if (pick === 5) return next() * 100;
    return Math.floor(next() * 12);
  };
  const choices = ["a", "b", "c", "d", "zzz", OTHER_CHOICE, "r", "r1", "r2", "g1", "g2", "#000000", "true", "false"];
  const str = () => choices[Math.floor(next() * choices.length)]!;
  const options: (() => unknown)[] = [
    () => "",
    () => null,
    () => undefined,
    str,
    num,
    () => next() < 0.5,
    () => [],
    () => [str(), str()],
    () => [str(), num()],
    () => ({}),
    () => ({ r1: str(), r2: [str(), str()], a: num(), b: str(), zz: str() }),
    () => ({ r1: { n: num(), d: str(), b: next() < 0.5, t: "" }, extra: { n: num(), d: "", b: String(next() < 0.5) }, r2: null }),
    () => ({ s1: [str(), str(), str()], s2: [str()], s3: "a" }),
    () => ({ r1: { n: "", t: "" }, added: { n: "", b: "", d: str() }, r2: [num(), ""], more: { n: num() } }),
    () => [file("x.png"), null, "y"],
    () => ({ lat: num(), lng: num(), text: str() }),
    () => [{ kid: str(), kidAge: num(), toys: [{ toy: str(), "toy.other": str() }, "junk"] }, null, { toys: "no" }],
    () => ({ text: str() }),
    () => ({ first: str(), last: num() }),
  ];
  return options[Math.floor(next() * options.length)]!();
}

/** Random metadata: timings (some broken), a quiz score, quality flags, hidden fields. */
function meta(next: () => number): Record<string, unknown> | undefined {
  if (next() < 0.1) return undefined;
  const out: Record<string, unknown> = {};
  if (next() < 0.8) {
    const timings: Record<string, unknown> = {};
    for (const id of [...PAGE_IDS, ...QUESTION_IDS.slice(0, 8)]) {
      const pick = next();
      if (pick < 0.4) timings[id] = Math.round(next() * 300) / 10;
      else if (pick < 0.5) timings[id] = Math.floor(next() * 5);
      else if (pick < 0.55) timings[id] = -3;
      else if (pick < 0.6) timings[id] = 90_000;
      else if (pick < 0.65) timings[id] = "12";
    }
    out.timings = next() < 0.05 ? "broken" : timings;
  }
  const quiz = next();
  if (quiz < 0.5) out.quiz = { score: Math.floor(next() * 6), max: 5, ...(next() < 0.7 ? { passed: next() < 0.5 } : {}) };
  else if (quiz < 0.55) out.quiz = { score: 3, max: 0 };
  else if (quiz < 0.6) out.quiz = { score: "3", max: 5 };
  else if (quiz < 0.65) out.quiz = "junk";
  const quality = next();
  if (quality < 0.3) out.quality = { flags: [["speeder", "duplicate", "bogus", "straightline"][Math.floor(next() * 4)]] };
  else if (quality < 0.35) out.quality = { flags: "speeder" };
  else if (quality < 0.4) out.quality = { flags: [] };
  const hidden = next();
  if (hidden < 0.6) out.hidden = { src: ["mail", "ad", "web", ""][Math.floor(next() * 4)], ...(next() < 0.5 ? { camp: next() < 0.8 ? `c${Math.floor(next() * 3)}` : 7 } : {}) };
  else if (hidden < 0.65) out.hidden = "ab";
  return out;
}

const TIMES = ["2026-03-01T10:00:00.000Z", "2026-03-01T10:00:00.000Z", "2026-03-02T23:59:59.999Z", "2026-03-04T08:00:00.000Z", "2026-03-09T12:00:00.000Z", "2026-04-15T00:00:00.000Z", "not a date"];

/** `count` responses to `everyType`, made from `seed`. */
export function responses(seed: number, count: number): SurveyResponse[] {
  const next = rng(seed);
  const answers = generateResponses(everyType, { count, seed: String(seed), hidden: { src: "mail" } });
  return answers.map((generated, i) => {
    const a: Record<string, unknown> = { ...generated };
    // Spoil some answers, drop some, add some of the wrong shape.
    const spoils = Math.floor(next() * 6);
    for (let k = 0; k < spoils; k++) {
      const id = QUESTION_IDS[Math.floor(next() * QUESTION_IDS.length)]!;
      if (next() < 0.25) delete a[id];
      else a[id] = garbage(next);
    }
    // Non-whole numbers where numbers are averaged.
    if (next() < 0.3) a.vol = Math.round(next() * 1000) / 7;
    if (next() < 0.2) a.effort = 1 + next() * 6;
    const pick = next();
    const status = pick < 0.3 ? "partial" : pick < 0.6 ? "complete" : undefined;
    const m = meta(next);
    return {
      id: `r${i}`,
      surveyId: "every",
      createdAt: next() < 0.5 ? TIMES[Math.floor(next() * TIMES.length)]! : new Date(Date.UTC(2026, 2, 1) + Math.floor(next() * 60) * 36e5 * 7).toISOString(),
      ...(status ? { status } : {}),
      answers: a,
      ...(m ? { meta: m } : {}),
    } as SurveyResponse;
  });
}

/** The keys of `value` in order, with every number as 0: what must match exactly when the sums may not. */
export const shape = (value: unknown): string => JSON.stringify(value, (_k, v: unknown) => (typeof v === "number" ? 0 : v));

/** Deep equality where numbers may differ by `relative` (sums added in another order). */
export function expectClose(actual: unknown, expected: unknown, relative = 1e-9, path = "$"): void {
  if (typeof expected === "number" && typeof actual === "number") {
    if (Object.is(actual, expected)) return;
    const scale = Math.max(1, Math.abs(actual), Math.abs(expected));
    if (Math.abs(actual - expected) > relative * scale) expect.fail(`${path}: ${actual} is not close to ${expected}`);
    return;
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) expect.fail(`${path}: ${JSON.stringify(actual)?.slice(0, 200)} is not like ${JSON.stringify(expected)?.slice(0, 200)}`);
    expected.forEach((e, i) => expectClose((actual as unknown[])[i], e, relative, `${path}[${i}]`));
    return;
  }
  if (expected && typeof expected === "object") {
    if (!actual || typeof actual !== "object") expect.fail(`${path}: ${String(actual)} is not an object`);
    const keys = new Set([...Object.keys(expected), ...Object.keys(actual as object)]);
    for (const k of keys) expectClose((actual as Record<string, unknown>)[k], (expected as Record<string, unknown>)[k], relative, `${path}.${k}`);
    return;
  }
  expect(actual, path).toEqual(expected);
}
