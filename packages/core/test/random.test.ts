import { describe, expect, it } from "vitest";
import { SurveySchema, createSurvey, hasRandomization, randomizeSurvey, validateAnswers, type Survey } from "../src/index.js";

const survey = (pages: unknown[], settings?: Record<string, unknown>): Survey =>
  SurveySchema.parse({ schemaVersion: 1, id: "s", title: "S", pages, ...(settings ? { settings } : {}) });
const choices = (...values: string[]) => values.map((v) => ({ value: v, label: v.toUpperCase() }));
const ids = (elements: { id: string }[]) => elements.map((e) => e.id);

describe("choice order", () => {
  const withOrder = (choicesOrder: string, list: unknown[] = choices("d", "b", "a", "c", "e")) =>
    survey([{ id: "p", elements: [{ id: "q", type: "single-choice", title: "Q", choicesOrder, choices: list }] }]);
  const values = (s: Survey) => ((s.pages[0]!.elements[0] as { choices: { value: string }[] }).choices).map((c) => c.value);

  it("sorts by label, ascending or descending", () => {
    expect(values(randomizeSurvey(withOrder("asc"), "x"))).toEqual(["a", "b", "c", "d", "e"]);
    expect(values(randomizeSurvey(withOrder("desc"), "x"))).toEqual(["e", "d", "c", "b", "a"]);
  });

  it("shuffles the same way for the same seed, and differently for other seeds", () => {
    const s = withOrder("random");
    const one = values(randomizeSurvey(s, "seed-1"));
    expect(values(randomizeSurvey(s, "seed-1"))).toEqual(one);
    expect([...one].sort()).toEqual(["a", "b", "c", "d", "e"]);
    const seen = new Set(Array.from({ length: 30 }, (_, i) => values(randomizeSurvey(s, `seed-${i}`)).join("")));
    expect(seen.size).toBeGreaterThan(10);
  });

  it("keeps pinned and exclusive choices in place", () => {
    const list = [...choices("a", "b", "c", "d"), { value: "none", label: "None", exclusive: true }, { value: "x", label: "X", pinned: true }];
    const s = SurveySchema.parse({
      schemaVersion: 1, id: "s", title: "S",
      pages: [{ id: "p", elements: [{ id: "q", type: "multiple-choice", title: "Q", choicesOrder: "random", choices: list }] }],
    });
    for (let i = 0; i < 20; i++) {
      const out = values(randomizeSurvey(s, `s${i}`));
      expect(out[4]).toBe("none");
      expect(out[5]).toBe("x");
      expect(out.slice(0, 4).sort()).toEqual(["a", "b", "c", "d"]);
    }
    const sorted = values(randomizeSurvey({ ...s, pages: [{ ...s.pages[0]!, elements: [{ ...(s.pages[0]!.elements[0] as object), choicesOrder: "desc" } as never] }] }, "q"));
    expect(sorted).toEqual(["d", "c", "b", "a", "none", "x"]);
  });

  it("applies to dropdowns too", () => {
    const s = survey([{ id: "p", elements: [{ id: "q", type: "dropdown", title: "Q", choicesOrder: "desc", choices: choices("a", "c", "b") }] }]);
    expect(values(randomizeSurvey(s, "x"))).toEqual(["c", "b", "a"]);
  });

  it("leaves a survey with nothing random as it is", () => {
    const plain = survey([{ id: "p", elements: [{ id: "q", type: "text", title: "Q" }] }]);
    expect(hasRandomization(plain)).toBe(false);
    expect(randomizeSurvey(plain, "x")).toBe(plain);
  });
});

describe("question and page order", () => {
  const many = (extra: Record<string, unknown>) =>
    survey([
      {
        id: "p", ...extra,
        elements: [
          { id: "q1", type: "text", title: "1" },
          { id: "intro", type: "content", html: "<p>Hello</p>" },
          { id: "q2", type: "text", title: "2" },
          { id: "q3", type: "text", title: "3" },
          { id: "q4", type: "text", title: "4" },
        ],
      },
    ]);

  it("shuffles the questions of a page or a panel and leaves content blocks where they are", () => {
    const s = many({ randomize: true });
    const orders = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const out = ids(randomizeSurvey(s, `s${i}`).pages[0]!.elements);
      expect(out[1]).toBe("intro");
      expect([...out].sort()).toEqual(["intro", "q1", "q2", "q3", "q4"]);
      orders.add(out.join());
    }
    expect(orders.size).toBeGreaterThan(5);
    const panel = survey([{ id: "p", elements: [{ id: "g", type: "panel", randomize: true, elements: [{ id: "a", type: "text", title: "A" }, { id: "b", type: "text", title: "B" }, { id: "c", type: "text", title: "C" }] }] }]);
    const seen = new Set(Array.from({ length: 20 }, (_, i) => ids((randomizeSurvey(panel, `s${i}`).pages[0]!.elements[0] as { elements: { id: string }[] }).elements).join()));
    expect(seen.size).toBeGreaterThan(2);
  });

  it("does not move questions on a page without randomize", () => {
    expect(ids(randomizeSurvey(survey([{ id: "p", elements: [{ id: "a", type: "text", title: "A" }, { id: "b", type: "text", title: "B", choicesOrder: undefined }] }], { randomizePages: true }), "x").pages[0]!.elements)).toEqual(["a", "b"]);
  });

  it("shuffles pages but keeps the first and the last", () => {
    const pages = ["intro", "a", "b", "c", "d", "thanks"].map((id) => ({ id, elements: [{ id: `q-${id}`, type: "text", title: id }] }));
    const s = survey(pages, { randomizePages: true });
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const out = randomizeSurvey(s, `s${i}`).pages.map((p) => p.id);
      expect(out[0]).toBe("intro");
      expect(out.at(-1)).toBe("thanks");
      seen.add(out.join());
    }
    expect(seen.size).toBeGreaterThan(5);
  });
});

describe("A/B groups", () => {
  const ab = survey([
    { id: "welcome", elements: [{ id: "name", type: "text", title: "Name" }] },
    { id: "a", randomGroup: "offer", elements: [{ id: "qa", type: "text", title: "A", required: true }] },
    { id: "b", randomGroup: "offer", elements: [{ id: "qb", type: "text", title: "B", required: true }] },
    { id: "c", elements: [{ id: "gp", type: "panel", randomGroup: "x", elements: [{ id: "x1", type: "text", title: "x1" }] }, { id: "gq", type: "panel", randomGroup: "x", elements: [{ id: "x2", type: "text", title: "x2" }] }] },
  ]);

  it("shows each respondent one member of a group, the same one for the same seed", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 30; i++) {
      const out = randomizeSurvey(ab, `s${i}`);
      expect(out.pages).toHaveLength(3);
      expect(out.pages[1]!.id === "a" || out.pages[1]!.id === "b").toBe(true);
      expect((out.pages[2]!.elements as unknown[]).length).toBe(1);
      seen.add(out.pages[1]!.id);
      expect(randomizeSurvey(ab, `s${i}`).pages.map((p) => p.id)).toEqual(out.pages.map((p) => p.id));
    }
    expect(seen).toEqual(new Set(["a", "b"]));
  });

  it("checks the answers against the member the seed picked", () => {
    const seed = "seed-1";
    const shown = randomizeSurvey(ab, seed).pages[1]!.id;
    const answer = shown === "a" ? { qa: "yes" } : { qb: "yes" };
    expect(validateAnswers(randomizeSurvey(ab, seed), answer as never).issues).toEqual([]);
    const other = shown === "a" ? { qb: "yes" } : { qa: "yes" };
    expect(validateAnswers(randomizeSurvey(ab, seed), other as never).issues.length).toBeGreaterThan(0);
  });

  it("the model uses a seed, keeps it for resumed progress and sends it with the answers", async () => {
    const model = createSurvey({ survey: ab });
    expect(model.seed).toMatch(/^[0-9a-f]{24}$/);
    expect(createSurvey({ survey: ab, seed: "fixed" }).seed).toBe("fixed");
    expect(createSurvey({ survey: ab, resume: { answers: {}, pageIndex: 0, meta: { seed: "from-draft" } } }).seed).toBe("from-draft");
    expect(createSurvey({ survey: ab, seed: "bad seed!" }).seed).toMatch(/^[0-9a-f]{24}$/);
    const saved: { meta?: Record<string, unknown> }[] = [];
    const m = createSurvey({
      survey: ab,
      seed: "fixed",
      storage: { loadSurvey: async () => null, saveResponse: async (_id, r) => (saved.push(r), { id: "1", surveyId: "s", createdAt: "x", answers: r.answers }) },
    });
    expect(m.survey.pages.map((p) => p.id)).toEqual(randomizeSurvey(ab, "fixed").pages.map((p) => p.id));
    m.setValue("name", "x");
    m.setValue(m.survey.pages[1]!.id === "a" ? "qa" : "qb", "yes");
    await m.complete();
    expect(saved[0]!.meta).toEqual({ seed: "fixed" });
    expect(createSurvey({ survey: survey([{ id: "p", elements: [{ id: "q", type: "text", title: "Q" }] }]) }).seed).toBeUndefined();
  });
});
