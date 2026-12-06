import { describe, expect, it, vi } from "vitest";
import { MASKED, SurveySchema, analyzeOpenText, textAnswers, textFrequencies, textQuestions, tokenize, type SurveyResponse } from "../src/index.js";

const survey = SurveySchema.parse({
  schemaVersion: 1,
  id: "t",
  title: "T",
  pages: [
    {
      id: "p",
      elements: [
        { id: "why", type: "comment", title: "Why?" },
        { id: "name", type: "text", title: "Name", pii: true },
        { id: "pick", type: "single-choice", title: "Pick", choices: [{ value: "a", label: "A" }] },
      ],
    },
  ],
});
const r = (answers: SurveyResponse["answers"], i = 0): SurveyResponse => ({ id: `r${i}`, surveyId: "t", createdAt: "2026-01-01T00:00:00Z", answers });

describe("textFrequencies", () => {
  it("counts words and phrases in English, leaving out stop words", () => {
    const out = textFrequencies(
      ["The support team is great, and the support was fast", "Fast delivery, great support team", "Great price"],
      { locale: "en" },
    );
    expect(out.n).toBe(3);
    expect(out.words.slice(0, 3)).toEqual([
      { term: "support", count: 3, answers: 2 },
      { term: "great", count: 3, answers: 3 },
      { term: "fast", count: 2, answers: 2 },
    ].sort((a, b) => b.count - a.count || b.answers - a.answers || a.term.localeCompare(b.term)));
    expect(out.words.some((w) => w.term === "the" || w.term === "and")).toBe(false);
    // "support team" is said twice; one-off pairs are not phrases.
    expect(out.phrases).toEqual([{ term: "support team", count: 2, answers: 2 }]);
  });

  it("does the same in Bulgarian, with its own stop words and lower-casing", () => {
    const out = textFrequencies(["Много добра поддръжка и бърза доставка", "Добра поддръжка, но скъпо", "ДОБРА цена"], { locale: "bg" });
    expect(out.words[0]).toEqual({ term: "добра", count: 3, answers: 3 });
    expect(out.words.find((w) => w.term === "поддръжка")).toEqual({ term: "поддръжка", count: 2, answers: 2 });
    expect(out.words.some((w) => w.term === "и" || w.term === "но")).toBe(false);
    expect(out.phrases).toEqual([{ term: "добра поддръжка", count: 2, answers: 2 }]);
    // Without the language's list the small words stay.
    expect(textFrequencies(["но добре"], { locale: "bg", keepStopWords: true }).words.map((w) => w.term).sort()).toEqual(["добре", "но"]);
  });

  it("takes extra stop words, a minimum, a limit, and ignores numbers and one-letter words", () => {
    const texts = ["price price price 2024 x", "price fast", "fast slow"];
    expect(textFrequencies(texts, { stopWords: ["PRICE"] }).words.map((w) => w.term)).toEqual(["fast", "slow"]);
    expect(textFrequencies(texts, { minCount: 3 }).words).toEqual([{ term: "price", count: 4, answers: 2 }]);
    expect(textFrequencies(texts, { limit: 1 }).words).toHaveLength(1);
    expect(tokenize("It's 5 o'clock, 2024!")).toEqual(["it's", "o'clock"]);
    expect(textFrequencies(["", "   "]).n).toBe(0);
  });
});

describe("analysing open text with a host hook", () => {
  const responses = [r({ why: "Fast and cheap", name: "Ann", pick: "a" }, 1), r({ why: "  ", name: "Bo" }, 2), r({ why: MASKED }, 3), r({ why: "Slow support" }, 4)];

  it("lists text questions and only the answers of questions that are not personal data", () => {
    expect(textQuestions(survey)).toEqual([
      { id: "why", title: "Why?", pii: false },
      { id: "name", title: "Name", pii: true },
    ]);
    expect(textAnswers(survey, responses, "why")).toEqual(["Fast and cheap", "Slow support"]);
    expect(textAnswers(survey, responses, "name")).toEqual([]);
  });

  it("passes those answers to the hook and returns what it says", async () => {
    const hook = vi.fn(async (texts: string[]) => ({ sentiment: { positive: 1, neutral: 0, negative: texts.length - 1 }, topics: [{ label: "speed", count: 2 }] }));
    const result = await analyzeOpenText(survey, responses, "why", hook, { locale: "en" });
    expect(hook).toHaveBeenCalledWith(["Fast and cheap", "Slow support"], { questionId: "why", title: "Why?", locale: "en" });
    expect(result).toEqual({ sentiment: { positive: 1, neutral: 0, negative: 1 }, topics: [{ label: "speed", count: 2 }] });
  });

  it("never calls the hook for a personal-data question or when there is no text, and caps the answers", async () => {
    const hook = vi.fn(async () => ({}));
    expect(await analyzeOpenText(survey, responses, "name", hook)).toBeNull();
    expect(await analyzeOpenText(survey, [r({})], "why", hook)).toBeNull();
    expect(hook).not.toHaveBeenCalled();
    await analyzeOpenText(survey, responses, "why", hook, { maxAnswers: 1 });
    expect(hook.mock.calls[0]![0]).toEqual(["Fast and cheap"]);
  });
});
