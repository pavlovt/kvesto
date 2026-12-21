/**
 * Open text analysis (M60): which words and phrases people use most in a text question, with stop words left out
 * per language, and an optional hook for sentiment or topic tagging. Kvesto bundles no AI provider: the hook is the
 * host's own function, and it only ever sees answers to questions that are not marked `pii`.
 */
import { own, allQuestions, localizeSurvey, textOf, type Survey, type SurveyResponse } from "@kvesto/schema";
import { MASKED, piiQuestions } from "./privacy.js";

const words = (s: string) => new Set(s.split(/\s+/).filter(Boolean));

/** Words too common to say anything, by language (the part of a locale before `-`). */
export const STOP_WORDS: Readonly<Record<string, ReadonlySet<string>>> = {
  en: words("a an and are as at be but by for from has have he her his i if in into is it its me my no not of on or our she so than that the their them then there these they this to too us was we were what when which who will with would you your"),
  bg: words("а аз ако без би бе беше били било била бил в във вие все всички вече да дали до докато е ей ето за със зад и из или им има иска как както какво кога който която което които ли м ме ми мога може на над не него нея нещо ни но ние о от по под при с си ска сме са съм ти то той тя те тук ту у уж хем че чрез ще като този тази това тези там"),
  de: words("aber alle als also am an auch auf aus bei bin bis da das dass dem den der des die dies doch du ein eine einen einem einer eines er es für hat habe haben ich ihr im in ist ja kann mein mit nach nicht noch nur oder ohne sehr sich sie sind so über um und uns von vor war was weil wenn wie wir wird zu zum zur"),
  fr: words("à au aux avec ce ces dans de des du elle en est et il ils je la le les leur lui ma mais me même mes moi mon ne nos notre nous on ou où par pas pour qu que qui sa se ses si son sur ta te tes toi ton tu un une vos votre vous"),
  es: words("a al algo como con de del el ella ellos en es esta este esto la las lo los me mi muy más no nos o para pero por que se si sin su sus te tu un una uno y ya yo"),
};

const baseLanguage = (locale?: string) => (locale ?? "en").toLowerCase().split(/[-_]/)[0]!;

/** The words of a text, lower-cased: letters, digits and apostrophes, at least two characters, not only digits. */
export function tokenize(text: string, locale?: string): string[] {
  return (text.toLocaleLowerCase(locale).match(/[\p{L}\p{N}][\p{L}\p{N}'’]*/gu) ?? []).map((t) => t.replace(/['’]+$/, "")).filter((t) => t.length >= 2 && !/^\p{N}+$/u.test(t));
}

export interface TermCount {
  term: string;
  /** Times it was used in all the answers. */
  count: number;
  /** In how many answers. */
  answers: number;
}

export interface TextFrequencyOptions {
  /** The language (for lower-casing and the stop words): `en`, `bg`, `de`, `fr`, `es`. Default `en`. */
  locale?: string;
  /** Extra words to leave out. */
  stopWords?: Iterable<string>;
  /** Leave out the built-in list for the language. */
  keepStopWords?: boolean;
  /** Terms used fewer times than this are left out. Default 1. */
  minCount?: number;
  /** At most this many terms of each kind. Default 50. */
  limit?: number;
}

export interface TextFrequencies {
  /** The answers that had any text. */
  n: number;
  words: TermCount[];
  /** Two words in a row, neither a stop word. */
  phrases: TermCount[];
}

/** Word and phrase frequencies of some texts, most used first (ties alphabetically). */
export function textFrequencies(texts: string[], options: TextFrequencyOptions = {}): TextFrequencies {
  const stop = new Set<string>([...(options.keepStopWords ? [] : (STOP_WORDS[baseLanguage(options.locale)] ?? [])), ...[...(options.stopWords ?? [])].map((w) => w.toLocaleLowerCase(options.locale))]);
  const single = new Map<string, { count: number; answers: number }>();
  const pairs = new Map<string, { count: number; answers: number }>();
  const bump = (map: typeof single, term: string, seen: Set<string>) => {
    const entry = map.get(term) ?? { count: 0, answers: 0 };
    entry.count++;
    if (!seen.has(term)) {
      entry.answers++;
      seen.add(term);
    }
    map.set(term, entry);
  };
  let n = 0;
  for (const text of texts) {
    const tokens = tokenize(text, options.locale);
    if (!tokens.length) continue;
    n++;
    const seenWords = new Set<string>();
    const seenPairs = new Set<string>();
    tokens.forEach((t, i) => {
      if (stop.has(t)) return;
      bump(single, t, seenWords);
      const next = tokens[i + 1];
      if (next && !stop.has(next)) bump(pairs, `${t} ${next}`, seenPairs);
    });
  }
  const minCount = options.minCount ?? 1;
  const top = (map: typeof single, min: number) =>
    [...map.entries()]
      .filter(([, v]) => v.count >= min)
      .map(([term, v]) => ({ term, ...v }))
      .sort((a, b) => b.count - a.count || b.answers - a.answers || a.term.localeCompare(b.term, options.locale))
      .slice(0, options.limit ?? 50);
  // A phrase said once is only two words that happen to be next to each other: show phrases from the second time.
  return { n, words: top(single, minCount), phrases: top(pairs, Math.max(2, minCount)) };
}

/** The questions whose answers are free text. */
export function textQuestions(survey: Survey, locale?: string): { id: string; title: string; pii: boolean }[] {
  const pii = piiQuestions(survey);
  return allQuestions(localizeSurvey(survey, locale))
    .filter((q) => q.type === "text" || q.type === "comment")
    .map((q) => ({ id: q.id, title: textOf(q.title), pii: pii.has(q.id) }));
}

/** The text answers to a question, without personal data: none at all for a `pii` question, and masked answers skipped. */
export function textAnswers(survey: Survey, responses: SurveyResponse[], questionId: string): string[] {
  if (piiQuestions(survey).has(questionId)) return [];
  return responses.flatMap((r) => {
    const v = own(r.answers, questionId);
    return typeof v === "string" && v.trim() && v !== MASKED ? [v.trim()] : [];
  });
}

/** What a host's text analysis may give back. */
export interface TextAnalysis {
  /** Topics with how many answers each. */
  topics?: { label: string; count: number }[];
  /** How many answers were positive, neutral and negative. */
  sentiment?: { positive: number; neutral: number; negative: number };
  /** Anything else the host wants to show, as text. */
  notes?: string[];
}

/**
 * The host's own analysis of the texts (a call to a model, a service, a word list…). It gets the answers to one
 * question that is not `pii`, never more than `maxAnswers` of them, and what it returns is shown as it is.
 */
export type AnalyzeText = (texts: string[], context: { questionId: string; title: string; locale?: string }) => TextAnalysis | Promise<TextAnalysis>;

/** Run the hook on a question's answers. Returns null for a `pii` question or when there is no text. */
export async function analyzeOpenText(survey: Survey, responses: SurveyResponse[], questionId: string, analyze: AnalyzeText, options: { locale?: string; maxAnswers?: number } = {}): Promise<TextAnalysis | null> {
  const texts = textAnswers(survey, responses, questionId).slice(0, options.maxAnswers ?? 500);
  if (!texts.length) return null;
  const title = textQuestions(survey, options.locale).find((q) => q.id === questionId)?.title ?? questionId;
  return analyze(texts, { questionId, title, ...(options.locale ? { locale: options.locale } : {}) });
}
