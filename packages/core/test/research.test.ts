// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import {
  answersJsonSchema,
  createSurvey,
  maxdiffDesign,
  renderSurvey,
  responseColumns,
  responseRow,
  summarizeResponses,
  validateAnswers,
  type SurveyResponse,
} from "../src/index.js";
import { SurveySchema } from "@kvesto/schema";

const choices = [{ value: "a", label: "Apple" }, { value: "b", label: "Banana" }, { value: "c", label: "Cherry" }, { value: "d", label: "Date" }];
const survey = SurveySchema.parse({
  schemaVersion: 1,
  id: "research",
  title: "Research",
  pages: [
    {
      id: "p",
      elements: [
        { id: "budget", type: "constant-sum", title: "Share 100", choices: choices.slice(0, 3), total: 100, unit: "%", required: true },
        { id: "body", type: "hotspot", title: "Where?", image: "/body.png", alt: "A body", multiple: true, regions: [{ shape: "rect", value: "head", label: "Head", x: 40, y: 0, width: 20, height: 15 }, { shape: "circle", value: "knee", label: "Knee", x: 50, y: 70, radius: 5 }] },
        { id: "sort", type: "card-sort", title: "Sort", required: true, cards: choices.slice(0, 3), groups: [{ value: "like", label: "Like" }, { value: "dislike", label: "Dislike" }] },
        { id: "md", type: "maxdiff", title: "Best and worst", choices, sets: 3, perSet: 3, required: true },
      ],
    },
  ],
});
const q = (id: string) => survey.pages[0]!.elements.find((e) => e.id === id)!;
const check = (answers: Record<string, unknown>) => {
  const { issues } = validateAnswers(survey, answers as never);
  return { valid: issues.length === 0, errors: Object.fromEntries(issues.map((i) => [i.questionId, i.message])) as Record<string, string | undefined> };
};
const errorOf = (answers: Record<string, unknown>, id: string) => check(answers).errors[id];
const valid = { budget: { a: "50", b: "30", c: "20" }, sort: { a: "like", b: "dislike", c: "like" }, md: { "1": ["a", "b", "c"], "2": ["b", "a", "d"], "3": ["c", "d", "a"] } };

describe("research question types: schema and validation", () => {
  it("accepts a valid answer to each", () => {
    expect(check({ ...valid, body: ["head", "knee"] }).valid).toBe(true);
  });

  it("constant sum: the shares must add up to the total, and be numbers of 0 or more", () => {
    expect(errorOf({ ...valid, budget: { a: "50", b: "30" } }, "budget")).toContain("100");
    expect(errorOf({ ...valid, budget: { a: "60", b: "30", c: "20" } }, "budget")).toContain("110");
    expect(errorOf({ ...valid, budget: { a: "-10", b: "60", c: "50" } }, "budget")).toContain("Apple");
    expect(errorOf({ ...valid, budget: { a: "x", b: "50", c: "50" } }, "budget")).toContain("Apple");
    expect(errorOf({ ...valid, budget: { z: "100" } }, "budget")).toContain("Unknown");
    expect(errorOf({ ...valid, budget: { a: "33.3", b: "33.3", c: "33.4" } }, "budget")).toBeUndefined();
  });

  it("hotspot: only known regions, each once", () => {
    expect(errorOf({ ...valid, body: ["nose"] }, "body")).toBeDefined();
    expect(errorOf({ ...valid, body: ["head", "head"] }, "body")).toBeDefined();
    expect(errorOf({ ...valid, body: "head" }, "body")).toBeDefined();
  });

  it("card sort: known cards in known groups, and every card when required", () => {
    expect(errorOf({ ...valid, sort: { a: "like" } }, "sort")).toContain("Banana");
    expect(errorOf({ ...valid, sort: { ...valid.sort, a: "nowhere" } }, "sort")).toBeDefined();
    expect(errorOf({ ...valid, sort: { ...valid.sort, z: "like" } }, "sort")).toBeDefined();
  });

  it("maxdiff: each set has perSet different known options, and every set is answered when required", () => {
    expect(errorOf({ ...valid, md: { "1": ["a", "b", "c"] } }, "md")).toBeDefined();
    expect(errorOf({ ...valid, md: { ...valid.md, "2": ["b", "a"] } }, "md")).toBeDefined();
    expect(errorOf({ ...valid, md: { ...valid.md, "2": ["b", "b", "a"] } }, "md")).toBeDefined();
    expect(errorOf({ ...valid, md: { ...valid.md, "2": ["b", "a", "z"] } }, "md")).toBeDefined();
    expect(errorOf({ ...valid, md: { ...valid.md, "4": ["a", "b", "c"] } }, "md")).toBeDefined();
  });

  it("refuses duplicate values and a perSet above the number of choices", () => {
    const bad = (element: object) => SurveySchema.safeParse({ ...survey, pages: [{ id: "p", elements: [element] }] }).success;
    expect(bad({ ...q("budget"), choices: [choices[0], choices[0]] })).toBe(false);
    expect(bad({ ...q("sort"), groups: [choices[0], choices[0]] })).toBe(false);
    expect(bad({ ...q("md"), perSet: 7, choices: choices.slice(0, 3) })).toBe(false);
    expect(bad({ ...q("body"), regions: [{ shape: "rect", value: "r", label: "R", x: 0, y: 0, width: 0, height: 10 }] })).toBe(false);
  });
});

describe("research question types: answers", () => {
  const response = (answers: Record<string, unknown>, id: string): SurveyResponse => ({ id, surveyId: "research", createdAt: "2026-01-01T00:00:00Z", answers: answers as never });
  const responses = [
    response({ budget: { a: "60", b: "40" }, body: ["head"], sort: { a: "like", b: "dislike" }, md: { "1": ["a", "b", "c"], "2": ["a", "c", "d"] } }, "r1"),
    response({ budget: { a: "20", b: "30", c: "50" }, body: ["head", "knee"], sort: { a: "like", b: "like" }, md: { "1": ["b", "a", "c"] } }, "r2"),
  ];

  it("summarizes shares, hotspot counts, card placement and the best-worst score", () => {
    const [budget, body, sort, md] = summarizeResponses(survey, responses);
    expect(budget!.shares![0]).toMatchObject({ value: "a", average: 40, percent: 40 });
    expect(budget!.shares!.find((s) => s.value === "c")!.average).toBe(25);
    expect(body!.counts).toEqual([{ value: "head", label: "Head", count: 2 }, { value: "knee", label: "Knee", count: 1 }]);
    expect(sort!.matrix![0]).toMatchObject({ value: "a", answered: 2, counts: [{ value: "like", label: "Like", count: 2 }, { value: "dislike", label: "Dislike", count: 0 }] });
    // "a" was shown 3 times: best twice, never worst. "b": shown 2, best once, worst once. "c": shown 3 times, never picked.
    expect(md!.maxdiff![0]).toMatchObject({ value: "a", shown: 3, best: 2, worst: 1, score: 1 / 3 });
    expect(md!.maxdiff!.find((m) => m.value === "d")).toMatchObject({ shown: 1, best: 0, worst: 0, score: 0 });
  });

  it("gives each its own columns when exported, with labels", () => {
    const columns = responseColumns(survey);
    expect(columns.filter((c) => c.questionId === "budget").map((c) => c.key)).toEqual(["budget.a", "budget.b", "budget.c"]);
    expect(columns.filter((c) => c.questionId === "md").map((c) => c.key)).toEqual(["md.1", "md.2", "md.3"]);
    const row = responseRow(survey, columns, responses[0]!);
    expect(row["budget.a"]).toBe("60");
    expect(row["body"]).toBe("Head");
    expect(row["sort.a"]).toBe("Like");
    expect(row["sort.c"]).toBe("");
    expect(row["md.1"]).toBe("Apple / Banana");
    expect(row["md.3"]).toBe("");
  });

  it("describes each in the answers JSON Schema", () => {
    const schema = answersJsonSchema(survey) as { properties: Record<string, Record<string, unknown>> };
    expect(schema.properties.sort!.type).toBe("object");
    expect(schema.properties.md!.type).toBe("object");
    expect(schema.properties.body!.type).toBe("array");
    expect(schema.properties.budget!.additionalProperties).toBe(false);
  });
});

describe("maxdiffDesign", () => {
  it("is the same for the same seed, shows each option about equally often and never twice in a set", () => {
    const values = ["a", "b", "c", "d", "e", "f"];
    const design = maxdiffDesign(values, 9, 3, "seed");
    expect(maxdiffDesign(values, 9, 3, "seed")).toEqual(design);
    expect(maxdiffDesign(values, 9, 3, "other")).not.toEqual(design);
    const shown = new Map<string, number>();
    for (const set of design) {
      expect(new Set(set).size).toBe(3);
      for (const v of set) shown.set(v, (shown.get(v) ?? 0) + 1);
    }
    // 27 slots over 6 options: 4 or 5 each.
    for (const v of values) expect([4, 5]).toContain(shown.get(v));
  });
});

describe("research question types: renderer", () => {
  const mount = (answers?: Record<string, unknown>) => {
    const target = document.createElement("div");
    document.body.append(target);
    const model = createSurvey({ survey, ...(answers ? { initialAnswers: answers as never } : {}) });
    const view = renderSurvey(target, model);
    return { target, model, view };
  };
  const type = (input: HTMLInputElement, text: string) => {
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };

  it("constant sum: stores the shares and shows what is left", () => {
    const { target, model } = mount();
    const inputs = target.querySelectorAll<HTMLInputElement>('[data-question="budget"] input');
    expect(inputs.length).toBe(3);
    const status = target.querySelector('[data-question="budget"] .kv-constant-sum-status')!;
    type(inputs[0]!, "70");
    expect(model.snapshot.answers.budget).toEqual({ a: "70" });
    expect(status.textContent).toBe("Left to share: 30");
    type(inputs[1]!, "40");
    expect(status.textContent).toBe("Over by 10");
    type(inputs[1]!, "30");
    expect(status.textContent).toBe("All shared");
    type(inputs[0]!, "");
    type(inputs[1]!, "");
    expect(model.snapshot.answers.budget).toBeUndefined();
  });

  it("hotspot: a button per region that toggles it", () => {
    const { target, model } = mount();
    const head = target.querySelector<HTMLButtonElement>('[data-region="head"]')!;
    const knee = target.querySelector<HTMLButtonElement>('[data-region="knee"]')!;
    expect(head.getAttribute("aria-label")).toBe("Head");
    expect(head.style.left).toBe("40%");
    expect(knee.style.width).toBe("10%");
    knee.click();
    head.click();
    expect(model.snapshot.answers.body).toEqual(["head", "knee"]);
    expect(head.getAttribute("aria-pressed")).toBe("true");
    knee.click();
    expect(model.snapshot.answers.body).toEqual(["head"]);
    expect(target.querySelector('[data-question="body"] img')!.getAttribute("alt")).toBe("A body");
  });

  it("card sort: a select moves a card to a group, and the card follows", () => {
    const { target, model } = mount();
    const card = target.querySelector<HTMLElement>('[data-card="a"]')!;
    expect(card.parentElement!.classList.contains("kv-card-pool-list")).toBe(true);
    const select = card.querySelector("select")!;
    select.value = "like";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    expect(model.snapshot.answers.sort).toEqual({ a: "like" });
    expect(card.closest(".kv-card-group")!.getAttribute("data-group")).toBe("like");
    select.value = "";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    expect(model.snapshot.answers.sort).toBeUndefined();
    expect(card.parentElement!.classList.contains("kv-card-pool-list")).toBe(true);
  });

  it("card sort: dropping a card on a group moves it", () => {
    const { target, model } = mount();
    const card = target.querySelector<HTMLElement>('[data-card="b"]')!;
    const group = target.querySelector<HTMLElement>('.kv-card-group[data-group="dislike"]')!;
    const drop = new Event("drop", { bubbles: true, cancelable: true }) as Event & { dataTransfer?: unknown };
    drop.dataTransfer = { getData: () => "b" };
    group.dispatchEvent(drop);
    expect(model.snapshot.answers.sort).toEqual({ b: "dislike" });
    expect(card.closest(".kv-card-group")).toBe(group);
  });

  it("maxdiff: shows the sets, stores best, worst and the others, and an option can't be both", () => {
    const { target, model } = mount();
    const sets = target.querySelectorAll<HTMLElement>(".kv-maxdiff-set");
    expect(sets.length).toBe(3);
    expect(sets[0]!.querySelector("legend")!.textContent).toBe("Set 1 of 3");
    const rows = [...sets[0]!.querySelectorAll<HTMLElement>("tbody tr")];
    expect(rows.length).toBe(3);
    const radio = (row: number, col: number) => rows[row]!.querySelectorAll<HTMLInputElement>("input")[col]!;
    const click = (input: HTMLInputElement) => {
      input.checked = true;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    };
    click(radio(0, 0));
    // Only the best so far: no answer yet.
    expect(model.snapshot.answers.md).toBeUndefined();
    click(radio(1, 1));
    const picks = (model.snapshot.answers.md as Record<string, string[]>)["1"]!;
    expect(picks.length).toBe(3);
    expect(new Set(picks).size).toBe(3);
    const shownOrder = rows.map((r) => r.querySelector("th")!.textContent);
    expect(picks[0]).toBe(["Apple", "Banana", "Cherry", "Date"].find((l) => l === shownOrder[0]) ? ({ Apple: "a", Banana: "b", Cherry: "c", Date: "d" } as Record<string, string>)[shownOrder[0]!] : picks[0]);
    // Picking the best option as the worst moves the best away.
    click(radio(0, 1));
    expect(model.snapshot.answers.md).toBeUndefined();
    expect(radio(0, 0).checked).toBe(false);
  });

  it("maxdiff: keeps the sets of an answer it is given", () => {
    const { target } = mount({ md: { "1": ["d", "a", "b"] } });
    const first = [...target.querySelectorAll(".kv-maxdiff-set")[0]!.querySelectorAll("tbody th")].map((th) => th.textContent).sort();
    expect(first).toEqual(["Apple", "Banana", "Date"]);
    const radios = target.querySelectorAll<HTMLInputElement>(".kv-maxdiff-set")[0]!.querySelectorAll<HTMLInputElement>("input:checked");
    expect(radios.length).toBe(2);
  });
});

describe("research question types: test responses", () => {
  it("makes valid test answers for each", async () => {
    const { generateResponses } = await import("../src/index.js");
    const made = generateResponses(survey, { count: 20, seed: "t" });
    expect(made.length).toBe(20);
    for (const answers of made) {
      expect(validateAnswers(survey, answers).issues).toEqual([]);
      expect(Object.keys(answers)).toEqual(expect.arrayContaining(["budget", "sort", "md"]));
    }
  });
});
