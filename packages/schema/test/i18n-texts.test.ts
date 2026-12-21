import { describe, expect, it } from "vitest";
import { localizeSurvey, mapTexts, surveyTexts } from "../src/index.js";

const de = (en: string) => ({ en, de: `de:${en}` });

const survey = {
  schemaVersion: 1,
  id: "s",
  title: "S",
  defaultLocale: "en",
  quotas: [{ id: "full", name: "Full", when: { question: "q1", equals: "a" }, limit: 1, action: "end", message: de("Quota full") }],
  pages: [
    {
      id: "p1",
      elements: [
        {
          id: "hs",
          type: "hotspot",
          image: "a.png",
          alt: "Alt",
          title: "T",
          regions: [
            { shape: "rect", value: "head", label: de("Head"), x: 1, y: 1, width: 2, height: 2 },
            { shape: "circle", value: "hand", label: de("Hand"), x: 1, y: 1, radius: 2 },
          ],
        },
        { id: "cs", type: "card-sort", title: "T", cards: [{ value: "c1", label: de("Card") }, { value: "c2", label: "Other" }], groups: [{ value: "g1", label: de("Group") }, { value: "g2", label: "G2" }] },
        { id: "md", type: "maxdiff", title: "T", choices: [{ value: "a", label: "A" }, { value: "b", label: "B" }, { value: "c", label: "C" }], bestLabel: de("Best one"), worstLabel: de("Worst one") },
        { id: "qz", type: "single-choice", title: "T", choices: [{ value: "a", label: "A" }], correctAnswer: "a", feedback: { correct: de("Right"), wrong: de("Wrong") } },
        {
          id: "gr",
          type: "grid",
          title: "T",
          rows: [{ value: "r", label: "R" }],
          columns: [{ value: "c", label: "C", type: "text", validators: [{ type: "minLength", value: 3, message: de("Too short") }] }],
        },
      ],
    },
  ],
};

describe("translatable texts of newer question types", () => {
  const keys = () => surveyTexts(survey).map((t) => t.key);

  it("lists them with stable keys", () => {
    expect(keys()).toEqual(
      expect.arrayContaining([
        "hs.regions.head",
        "hs.regions.hand",
        "cs.cards.c1",
        "cs.groups.g1",
        "md.bestLabel",
        "md.worstLabel",
        "qz.feedback.correct",
        "qz.feedback.wrong",
        "gr.columns.c.validators.0.message",
        "quota.full.message",
      ]),
    );
  });

  it("keeps the existing keys", () => {
    expect(keys()).toEqual(expect.arrayContaining(["survey.title", "hs.title", "hs.alt", "cs.title", "cs.cards.c2", "gr.columns.c", "gr.rows.r"]));
  });

  it("replaces them", () => {
    const out = mapTexts(survey, (t, key) => (/regions|cards|groups|Label|feedback|validators|quota/.test(key) ? `X:${key}` : t)) as typeof survey;
    const [hs, cs, md, qz, gr] = out.pages[0]!.elements as any[];
    expect(hs.regions[0].label).toBe("X:hs.regions.head");
    expect(cs.cards[0].label).toBe("X:cs.cards.c1");
    expect(cs.groups[0].label).toBe("X:cs.groups.g1");
    expect(md.worstLabel).toBe("X:md.worstLabel");
    expect(qz.feedback.wrong).toBe("X:qz.feedback.wrong");
    expect(gr.columns[0].validators[0].message).toBe("X:gr.columns.c.validators.0.message");
    expect(out.quotas![0]!.message).toBe("X:quota.full.message");
  });

  it("localizes them for a locale", () => {
    const out = localizeSurvey(survey, "de") as any;
    const [hs, cs, md, qz, gr] = out.pages[0].elements;
    expect(hs.regions[0].label).toBe("de:Head");
    expect(cs.cards[0].label).toBe("de:Card");
    expect(md.bestLabel).toBe("de:Best one");
    expect(qz.feedback.correct).toBe("de:Right");
    expect(gr.columns[0].validators[0].message).toBe("de:Too short");
    expect(out.quotas[0].message).toBe("de:Quota full");
  });
});
