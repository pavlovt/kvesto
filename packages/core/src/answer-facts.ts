/**
 * What a survey says about the keys of its stored answers: which are questions, which are repeating panels (their
 * answer is a list of items) and which hold uploaded files. Code that walks stored answers asks this instead of
 * guessing from the shape of a value (a list of objects, an object with a `url`): a text question called `url`
 * is a text question, whatever it holds.
 */
import { isFileLike, isQuestion, isRepeatingPanel, otherKey, walkElements, type Survey } from "@kvesto/schema";

export interface AnswerFacts {
  /** Keys a question's answer is stored under: every question id, and `otherKey(id)` where the question has `other`. */
  readonly questions: ReadonlySet<string>;
  /** Ids of the repeating panels (`panel.repeat`), at any depth. Their answer is a list of items. */
  readonly repeats: ReadonlySet<string>;
  /** Ids of the questions answered with uploaded files (`isFileLike`: file, signature, recording). */
  readonly files: ReadonlySet<string>;
}

/**
 * The facts of a survey, from one walk. Plain panels and display elements are in none of the sets. The sets are flat:
 * element ids are unique in a survey, so a key names one element wherever it is found. `null` gives three empty sets.
 */
export function answerFacts(survey: Survey | null | undefined): AnswerFacts {
  const questions = new Set<string>();
  const repeats = new Set<string>();
  const files = new Set<string>();
  if (survey) {
    walkElements(survey, (el) => {
      if (isRepeatingPanel(el)) repeats.add(el.id);
      if (!isQuestion(el)) return;
      questions.add(el.id);
      if ("other" in el && el.other) questions.add(otherKey(el.id));
      if (isFileLike(el)) files.add(el.id);
    });
  }
  return { questions, repeats, files };
}

type Rec = Record<string, unknown>;
const isRecord = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);

/** Walk the entries of a record (the answers, or one item of a repeating panel) with `entry`, keeping the keys. */
const entriesOf = (record: Rec, entry: (key: string, value: unknown) => unknown): Rec =>
  // `Object.fromEntries` keeps a `__proto__` key as an own property.
  Object.fromEntries(Object.entries(record).map(([k, v]) => [k, entry(k, v)]));

/**
 * `fn` on the values stored under `ids`, at the top of the answers and in the items of repeating panels.
 *
 * For each entry of a record: a key in `ids` gets `fn` (unless its value is `undefined` or `null`); a repeating
 * panel's list has each item that is a record walked the same way; any other question's answer is a leaf and is
 * never entered, whatever its shape; a key the survey does not have ("unknown": an older version of the survey
 * stored it) stays with `"keep"`, and with `"deep"` is walked to any depth, where every record's key in `ids` gets
 * `fn` and every other value is walked on.
 */
export function mapAnswersAt(
  answers: Rec,
  ids: ReadonlySet<string>,
  facts: AnswerFacts,
  fn: (value: unknown) => unknown,
  unknown: "deep" | "keep",
): Rec {
  const apply = (v: unknown) => (v === undefined || v === null ? v : fn(v));
  const deep = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(deep);
    if (isRecord(v)) return entriesOf(v, (k, x) => (ids.has(k) ? apply(x) : deep(x)));
    return v;
  };
  const walk = (record: Rec): Rec =>
    entriesOf(record, (k, v) => {
      if (ids.has(k)) return apply(v);
      if (facts.repeats.has(k)) return Array.isArray(v) ? v.map((item) => (isRecord(item) ? walk(item) : item)) : v;
      if (facts.questions.has(k)) return v;
      return unknown === "deep" ? deep(v) : v;
    });
  return walk(answers);
}

/** A file answer: a record with a string `url`. */
export type StoredFileAnswer = Rec & { url: string };
const isStoredFileAnswer = (v: unknown): v is StoredFileAnswer => isRecord(v) && typeof v.url === "string";

/**
 * `fn` on every file answer: a record with a string `url` under a file question, at the top of the answers or in an
 * item of a repeating panel. Another question's answer is never entered. Under a key the survey does not have, any
 * record with a string `url` is taken for a file (and not entered), and other records and lists are walked: that is
 * all an older version's answers can be read by.
 */
export function mapFileAnswers(answers: Rec, facts: AnswerFacts, fn: (file: StoredFileAnswer) => unknown): Rec {
  const shape = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(shape);
    if (isStoredFileAnswer(v)) return fn(v);
    if (isRecord(v)) return entriesOf(v, (_k, x) => shape(x));
    return v;
  };
  const walk = (record: Rec): Rec =>
    entriesOf(record, (k, v) => {
      if (facts.files.has(k)) return Array.isArray(v) ? v.map((f) => (isStoredFileAnswer(f) ? fn(f) : f)) : v;
      if (facts.repeats.has(k)) return Array.isArray(v) ? v.map((item) => (isRecord(item) ? walk(item) : item)) : v;
      if (facts.questions.has(k)) return v;
      return shape(v);
    });
  return walk(answers);
}

/** The `url` of every file answer (see `mapFileAnswers`). */
export function fileUrlsIn(answers: Rec, facts: AnswerFacts): string[] {
  const urls: string[] = [];
  mapFileAnswers(answers, facts, (file) => {
    urls.push(file.url);
    return file;
  });
  return urls;
}
