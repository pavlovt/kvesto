import { describe, expect, it } from "vitest";
import { SurveySchema, lintSurvey, type LintRule, type Survey } from "../src/index.js";

const make = (pages: unknown[], extra: Record<string, unknown> = {}): Survey => SurveySchema.parse({ schemaVersion: 1, id: "s", title: "S", pages, ...extra });
const page = (elements: unknown[], extra: Record<string, unknown> = {}) => ({ id: "p", elements, ...extra });
const colors = [{ value: "red", label: "Red" }, { value: "blue", label: "Blue" }];
const rules = (s: Survey, options = {}) => lintSurvey(s, options).map((i) => i.rule);

const cases: { rule: LintRule; bad: () => Survey; good: () => Survey; options?: object }[] = [
  {
    rule: "image-alt",
    bad: () => make([page([{ id: "i", type: "image", src: "https://example.com/a.png", alt: "" }])]),
    good: () => make([page([{ id: "i", type: "image", src: "https://example.com/a.png", alt: "A red door" }])]),
  },
  {
    rule: "unreachable",
    bad: () => make([page([{ id: "c", type: "single-choice", title: "C", choices: colors }]), page([{ id: "x", type: "text", title: "X" }], { id: "p2", visibleIf: { question: "c", op: "eq", value: "green" } })]),
    good: () => make([page([{ id: "c", type: "single-choice", title: "C", choices: colors }]), page([{ id: "x", type: "text", title: "X" }], { id: "p2", visibleIf: { question: "c", op: "eq", value: "blue" } })]),
  },
  {
    rule: "unreachable",
    bad: () => make([page([{ id: "r", type: "rating", title: "R" }, { id: "g", type: "panel", visibleIf: { all: [{ question: "r", op: "eq", value: 1 }, { question: "r", op: "eq", value: 2 }] }, elements: [{ id: "t", type: "text", title: "T" }] }])]),
    good: () => make([page([{ id: "r", type: "rating", title: "R" }, { id: "g", type: "panel", visibleIf: { any: [{ question: "r", op: "eq", value: 1 }, { question: "r", op: "eq", value: 2 }] }, elements: [{ id: "t", type: "text", title: "T" }] }])]),
  },
  {
    rule: "never-true",
    bad: () => make([page([{ id: "r", type: "rating", title: "R" }, { id: "t", type: "text", title: "T", requiredIf: { question: "r", op: "gt", value: 5 } }])]),
    good: () => make([page([{ id: "r", type: "rating", title: "R" }, { id: "t", type: "text", title: "T", requiredIf: { question: "r", op: "gt", value: 3 } }])]),
  },
  {
    rule: "never-true",
    bad: () => make([page([{ id: "c", type: "single-choice", title: "C", choices: colors }])], { triggers: [{ when: { question: "c", op: "in", value: ["green", "pink"] }, action: { type: "complete" } }] }),
    good: () => make([page([{ id: "c", type: "single-choice", title: "C", choices: colors }])], { triggers: [{ when: { question: "c", op: "in", value: ["green", "red"] }, action: { type: "complete" } }] }),
  },
  {
    rule: "required-hidden",
    bad: () => make([page([{ id: "c", type: "single-choice", title: "C", choices: colors }, { id: "g", type: "panel", visibleIf: { question: "c", op: "eq", value: "green" }, elements: [{ id: "t", type: "text", title: "T", required: true }] }])]),
    good: () => make([page([{ id: "c", type: "single-choice", title: "C", choices: colors }, { id: "g", type: "panel", visibleIf: { question: "c", op: "eq", value: "red" }, elements: [{ id: "t", type: "text", title: "T", required: true }] }])]),
  },
  {
    rule: "long-survey",
    bad: () => make([page(Array.from({ length: 6 }, (_, i) => ({ id: `q${i}`, type: "text", title: "Q" })))]),
    good: () => make([page(Array.from({ length: 5 }, (_, i) => ({ id: `q${i}`, type: "text", title: "Q" })))]),
    options: { maxQuestions: 5 },
  },
  {
    rule: "unbalanced-rating",
    bad: () => make([page([{ id: "r", type: "rating", title: "R", min: 1, max: 4 }])]),
    good: () => make([page([{ id: "r", type: "rating", title: "R", min: 1, max: 5 }])]),
  },
  {
    rule: "no-none-option",
    bad: () => make([page([{ id: "m", type: "multiple-choice", title: "M", choices: colors }])]),
    good: () => make([page([{ id: "m", type: "multiple-choice", title: "M", choices: [...colors, { value: "none", label: "None", exclusive: true }] }])]),
  },
  {
    rule: "wide-matrix",
    bad: () => make([page([{ id: "x", type: "matrix", title: "X", rows: [{ value: "r", label: "R" }], columns: Array.from({ length: 6 }, (_, i) => ({ value: `c${i}`, label: `C${i}` })) }])]),
    good: () => make([page([{ id: "x", type: "matrix", title: "X", rows: [{ value: "r", label: "R" }], columns: Array.from({ length: 5 }, (_, i) => ({ value: `c${i}`, label: `C${i}` })) }])]),
  },
];

describe("lintSurvey", () => {
  for (const [n, c] of cases.entries()) {
    it(`${c.rule} (${n}): found in a survey that has it, not in one that doesn't`, () => {
      expect(rules(c.bad(), c.options)).toContain(c.rule);
      expect(rules(c.good(), c.options)).not.toContain(c.rule);
    });
  }

  it("says where each issue is, and finds nothing in a clean survey", () => {
    const issues = lintSurvey(cases[0]!.bad());
    expect(issues[0]).toMatchObject({ elementId: "i", pageId: "p", path: ["pages", 0, "elements", 0, "alt"], severity: "warning" });
    const clean = make([page([{ id: "t", type: "text", title: "T" }, { id: "m", type: "multiple-choice", title: "M", other: {}, choices: colors }])]);
    expect(lintSurvey(clean)).toEqual([]);
  });

  it("resolves shared lists and skips choices carried from elsewhere", () => {
    const s = make([page([{ id: "c", type: "single-choice", title: "C", choices: { list: "colors" } }, { id: "t", type: "text", title: "T", visibleIf: { question: "c", op: "eq", value: "red" } }])], { choiceLists: { colors } });
    expect(rules(s)).toEqual([]);
  });
});

describe("image-alt with localized text", () => {
  it("does not flag alt text that is a translation map", () => {
    const survey = {
      schemaVersion: 1 as const,
      id: "s",
      title: "S",
      pages: [{ id: "p", elements: [{ type: "image" as const, id: "pic", src: "https://example.com/a.png", alt: { en: "A cat", bg: "Котка" } }] }],
    };
    expect(lintSurvey(survey as never).filter((i) => i.rule === "image-alt")).toEqual([]);
  });
});

describe("unknown-action", () => {
  const calling = (name: string) =>
    make([page([{ id: "t", type: "text", title: "T" }])], { triggers: [{ when: { question: "t", op: "notEmpty" }, action: { type: "call", name } }] });

  it("flags a trigger that calls a function the page doesn't register", () => {
    const issues = lintSurvey(calling("notify"), { actions: ["track"] });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ rule: "unknown-action", severity: "warning", path: ["triggers", 0, "action", "name"] });
    expect(issues[0]!.message).toContain('"notify"');
    expect(issues[0]!.message).toContain("Registered: track");
  });

  it("accepts a registered name, and says so when none are registered", () => {
    expect(lintSurvey(calling("track"), { actions: ["track"] })).toEqual([]);
    expect(lintSurvey(calling("track"), { actions: [] })[0]!.message).toContain("No actions are registered");
  });

  it("checks nothing without a list of names, since none is known", () => {
    expect(lintSurvey(calling("anything"))).toEqual([]);
  });

  it("ignores the other trigger actions", () => {
    const s = make([page([{ id: "t", type: "text", title: "T" }])], { triggers: [{ when: { question: "t", op: "notEmpty" }, action: { type: "complete" } }] });
    expect(lintSurvey(s, { actions: [] })).toEqual([]);
  });
});
