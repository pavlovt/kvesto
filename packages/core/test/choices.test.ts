// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { createSurvey, mountSurvey, SurveySchema, summarizeResponses, validateAnswers, answersJsonSchema, OTHER_CHOICE, type Survey, type SurveyResponse } from "../src/index.js";
import { answerLines, formatAnswer, pipeText, resolveLogic, reviewPages, validateAnswer, type Question } from "../src/index.js";

const survey = (elements: unknown[], extra: Record<string, unknown> = {}): Survey =>
  SurveySchema.parse({ schemaVersion: 1, id: "s", title: "S", pages: [{ id: "p", elements }], ...extra });

const issues = (s: Survey, answers: Record<string, unknown>, partial = false) => validateAnswers(s, answers as never, { partial }).issues.map((i) => i.questionId);

describe("Other", () => {
  const s = survey([
    { id: "tool", type: "single-choice", title: "Tool", choices: [{ value: "a", label: "A" }], other: { required: true } },
    { id: "tags", type: "multiple-choice", title: "Tags", choices: [{ value: "x", label: "X" }], other: {} },
  ]);

  it("accepts the Other choice with its text, and requires the text when asked", () => {
    expect(issues(s, { tool: OTHER_CHOICE, "tool.other": "Pencil" })).toEqual([]);
    expect(issues(s, { tool: OTHER_CHOICE })).toEqual(["tool"]);
    expect(issues(s, { tool: OTHER_CHOICE, "tool.other": "  " })).toEqual(["tool"]);
    // The text is optional unless `required` is set.
    expect(issues(s, { tool: "a", tags: [OTHER_CHOICE] })).toEqual([]);
  });

  it("drops the text when Other is not picked, and refuses text for a question without Other", () => {
    const result = validateAnswers(s, { tool: "a", "tool.other": "stale" });
    expect(result.issues).toEqual([]);
    expect(result.answers).toEqual({ tool: "a" });
    expect(issues(s, { tool: "a", "nope.other": "x" })).toEqual(["nope.other"]);
  });

  it("refuses Other as a value when the question has none", () => {
    const plain = survey([{ id: "q", type: "single-choice", title: "Q", choices: [{ value: "a", label: "A" }] }]);
    expect(issues(plain, { q: OTHER_CHOICE })).toEqual(["q"]);
  });

  it("rejects a survey whose own choice uses the reserved value", () => {
    const bad = SurveySchema.safeParse({
      schemaVersion: 1, id: "s", title: "S",
      pages: [{ id: "p", elements: [{ id: "q", type: "single-choice", title: "Q", choices: [{ value: OTHER_CHOICE, label: "x" }], other: {} }] }],
    });
    expect(bad.success).toBe(false);
  });

  it("the model keeps the text under <id>.other and submits it only while Other is picked", async () => {
    const model = createSurvey({ survey: s });
    model.setValue("tool", OTHER_CHOICE);
    model.setValue("tool.other", "Pencil");
    expect(model.snapshot.logic.answers).toMatchObject({ tool: OTHER_CHOICE, "tool.other": "Pencil" });
    model.setValue("tool", "a");
    expect(model.snapshot.logic.answers["tool.other"]).toBeUndefined();
    expect(() => model.setValue("tags.nope", "x")).toThrow();
    expect(model.validatePage()).toBe(true);
  });

  it("renders a text box that shows while Other is picked", () => {
    const target = document.createElement("div");
    mountSurvey(target, { survey: s });
    const text = target.querySelector<HTMLInputElement>('[data-question="tool"] .kv-other-text')!;
    expect(text.hidden).toBe(true);
    const other = target.querySelector<HTMLInputElement>(`[data-question="tool"] input[value="${OTHER_CHOICE}"]`)!;
    other.checked = true;
    other.dispatchEvent(new Event("change"));
    expect(text.hidden).toBe(false);
    text.value = "Pencil";
    text.dispatchEvent(new Event("input"));
    expect(target.querySelector('[data-question="tool"] .kv-choice:last-of-type')?.textContent).toContain("Other");
    target.querySelector("form")!.requestSubmit();
    expect(target.querySelector<HTMLElement>('[data-question="tool"] .kv-error')?.hidden).toBe(true);
  });

  it("a required Other with no text shows an error", () => {
    const target = document.createElement("div");
    mountSurvey(target, { survey: s });
    const other = target.querySelector<HTMLInputElement>(`[data-question="tool"] input[value="${OTHER_CHOICE}"]`)!;
    other.checked = true;
    other.dispatchEvent(new Event("change"));
    target.querySelector("form")!.requestSubmit();
    expect(target.querySelector('[data-question="tool"] .kv-error')?.textContent).toMatch(/Other/);
  });

  it("lists the typed texts in the summary", () => {
    const response = (answers: Record<string, unknown>, i: number): SurveyResponse => ({ id: `r${i}`, surveyId: "s", createdAt: "2026-01-01", answers: answers as never });
    const summary = summarizeResponses(s, [
      response({ tool: "a" }, 1),
      response({ tool: OTHER_CHOICE, "tool.other": "Pencil" }, 2),
      response({ tool: OTHER_CHOICE, "tool.other": "Chalk" }, 3),
    ]).find((x) => x.question.id === "tool")!;
    expect(summary.counts?.find((c) => c.value === OTHER_CHOICE)?.count).toBe(2);
    expect(summary.otherTexts).toEqual(["Chalk", "Pencil"]);
  });

  it("describes Other in the answers JSON Schema", () => {
    const json = answersJsonSchema(s) as { properties: Record<string, { enum?: string[] }> };
    expect(json.properties.tool!.enum).toContain(OTHER_CHOICE);
    expect(json.properties["tool.other"]).toBeDefined();
  });
});

describe("exclusive choices", () => {
  const s = survey([
    {
      id: "q", type: "multiple-choice", title: "Q", selectAll: true,
      choices: [{ value: "a", label: "A" }, { value: "b", label: "B" }, { value: "none", label: "None", exclusive: true }],
    },
  ]);

  it("refuses an answer that combines an exclusive choice with another", () => {
    expect(issues(s, { q: ["none"] })).toEqual([]);
    expect(issues(s, { q: ["a", "b"] })).toEqual([]);
    expect(issues(s, { q: ["a", "none"] })).toEqual(["q"]);
  });

  it("clears the others when it is picked, and the other way round", () => {
    const model = createSurvey({ survey: s });
    model.setValue("q", ["a", "b"]);
    model.setValue("q", ["a", "b", "none"]);
    expect(model.getValue("q")).toEqual(["none"]);
    model.setValue("q", ["none", "a"]);
    expect(model.getValue("q")).toEqual(["a"]);
  });

  it("Select all ticks every ordinary choice and not the exclusive one", () => {
    const target = document.createElement("div");
    mountSurvey(target, { survey: s });
    const all = target.querySelector<HTMLInputElement>("[data-select-all]")!;
    all.checked = true;
    all.dispatchEvent(new Event("change"));
    const ticked = [...target.querySelectorAll<HTMLInputElement>('[data-question="q"] input[name]')].filter((i) => i.checked).map((i) => i.value);
    expect(ticked).toEqual(["a", "b"]);
    all.checked = false;
    all.dispatchEvent(new Event("change"));
    expect(target.querySelectorAll('[data-question="q"] input[name]:checked')).toHaveLength(0);
  });

  it("rejects exclusive on a single choice", () => {
    expect(
      SurveySchema.safeParse({
        schemaVersion: 1, id: "s", title: "S",
        pages: [{ id: "p", elements: [{ id: "q", type: "single-choice", title: "Q", choices: [{ value: "a", label: "A", exclusive: true }] }] }],
      }).success,
    ).toBe(false);
  });
});

describe("conditions on choices", () => {
  const s = survey([
    { id: "plan", type: "single-choice", title: "Plan", choices: [{ value: "free", label: "Free" }, { value: "pro", label: "Pro" }] },
    {
      id: "extras", type: "multiple-choice", title: "Extras",
      choices: [
        { value: "basic", label: "Basic" },
        { value: "api", label: "API", visibleIf: { question: "plan", op: "eq", value: "pro" } },
        { value: "sso", label: "SSO", enableIf: { question: "plan", op: "eq", value: "pro" } },
      ],
    },
    {
      id: "m", type: "matrix", title: "M",
      rows: [{ value: "r1", label: "R1" }, { value: "r2", label: "R2", visibleIf: { question: "plan", op: "eq", value: "pro" } }],
      columns: [{ value: "c1", label: "C1" }, { value: "c2", label: "C2", visibleIf: { question: "plan", op: "eq", value: "pro" } }],
    },
  ]);

  it("the server check refuses a hidden or disabled pick", () => {
    expect(issues(s, { plan: "free", extras: ["basic"] })).toEqual([]);
    expect(issues(s, { plan: "free", extras: ["api"] })).toEqual(["extras"]);
    expect(issues(s, { plan: "free", extras: ["sso"] })).toEqual(["extras"]);
    expect(issues(s, { plan: "pro", extras: ["api", "sso"] })).toEqual([]);
    expect(issues(s, { plan: "free", m: { r2: "c1" } })).toEqual(["m"]);
    expect(issues(s, { plan: "free", m: { r1: "c2" } })).toEqual(["m"]);
    expect(issues(s, { plan: "pro", m: { r2: "c2" } })).toEqual([]);
  });

  it("drops a pick from the submitted answer when its choice becomes hidden", () => {
    const model = createSurvey({ survey: s });
    model.setValue("plan", "pro");
    model.setValue("extras", ["basic", "api"]);
    model.setValue("m", { r1: "c1", r2: "c2" });
    model.setValue("plan", "free");
    expect(model.snapshot.logic.answers.extras).toEqual(["basic"]);
    expect(model.snapshot.logic.answers.m).toEqual({ r1: "c1" });
  });

  it("hides and disables choices in the rendered form", () => {
    const target = document.createElement("div");
    mountSurvey(target, { survey: s });
    const row = (v: string) => target.querySelector<HTMLInputElement>(`[data-question="extras"] input[value="${v}"]`)!;
    expect(row("api").closest("label")!.hidden).toBe(true);
    expect(row("sso").disabled).toBe(true);
    const pro = target.querySelector<HTMLInputElement>('[data-question="plan"] input[value="pro"]')!;
    pro.checked = true;
    pro.dispatchEvent(new Event("change"));
    expect(row("api").closest("label")!.hidden).toBe(false);
    expect(row("sso").disabled).toBe(false);
  });

  it("refuses a condition that refers to a later question", () => {
    expect(
      SurveySchema.safeParse({
        schemaVersion: 1, id: "s", title: "S",
        pages: [{ id: "p", elements: [{ id: "q", type: "single-choice", title: "Q", choices: [{ value: "a", label: "A", visibleIf: { question: "later", op: "notEmpty" } }] }] }],
      }).success,
    ).toBe(false);
  });
});

describe("shared choice lists", () => {
  const raw = {
    schemaVersion: 1, id: "s", title: "S",
    choiceLists: { countries: [{ value: "bg", label: { en: "Bulgaria", de: "Bulgarien" } }, { value: "de", label: "Germany" }] },
    defaultLocale: "en", locales: ["en", "de"],
    pages: [{ id: "p", elements: [
      { id: "home", type: "dropdown", title: "Home", choices: { list: "countries" } },
      { id: "work", type: "multiple-choice", title: "Work", choices: { list: "countries" } },
    ] }],
  };

  it("two questions use one list, in the runner, the server check and the locale", () => {
    const s = SurveySchema.parse(raw);
    expect(validateAnswers(s, { home: "bg", work: ["bg", "de"] }).issues).toEqual([]);
    expect(issues(s, { home: "fr" })).toEqual(["home"]);
    const model = createSurvey({ survey: raw as never, locale: "de" });
    const q = model.questions.find((x) => x.id === "work") as { choices: { label: string }[] };
    expect(q.choices.map((c) => c.label)).toEqual(["Bulgarien", "Germany"]);
  });

  it("refuses a missing list and duplicate values", () => {
    expect(SurveySchema.safeParse({ ...raw, choiceLists: {} }).success).toBe(false);
    expect(SurveySchema.safeParse({ ...raw, choiceLists: { countries: [{ value: "a", label: "A" }, { value: "a", label: "B" }] } }).success).toBe(false);
  });

  it("summarises a question that uses a list", () => {
    const s = SurveySchema.parse(raw);
    const r: SurveyResponse = { id: "1", surveyId: "s", createdAt: "x", answers: { home: "de" } };
    expect(summarizeResponses(s, [r]).find((x) => x.question.id === "home")?.counts?.map((c) => [c.value, c.count])).toEqual([["bg", 0], ["de", 1]]);
  });

  it("checks and shows answers of a question that still holds the list reference (M89)", () => {
    const s = SurveySchema.parse(raw);
    const home = s.pages[0]!.elements[0] as Question;
    const work = s.pages[0]!.elements[1] as Question;
    // Without the lists nothing is a known choice, but nothing throws either.
    expect(validateAnswer(home, "bg")).toEqual(expect.any(String));
    expect(validateAnswer(home, "bg", { choiceLists: s.choiceLists })).toBeNull();
    expect(validateAnswer(home, "fr", { choiceLists: s.choiceLists })).toEqual(expect.any(String));
    expect(validateAnswer(work, ["bg", "de"], { choiceLists: s.choiceLists })).toBeNull();
    expect(formatAnswer(work, ["bg", "de"])).toBe("bg, de");
    // A path part named like something on Object.prototype finds nothing.
    expect(formatAnswer(undefined, { a: 1 }, ["constructor"])).toBe("");
    expect(answerLines(home, "de", {}, { yes: "Yes", no: "No", gridRow: "Row {n}" })).toEqual(["de"]);
    expect(pipeText("{home} / {work}", s, { home: "bg", work: ["bg", "de"] })).toBe("Bulgaria / Bulgaria, Germany");
    const answers = { home: "de" };
    const pages = reviewPages(s, resolveLogic(s, answers), { yes: "Yes", no: "No", itemTitle: "Item {n}", gridRow: "Row {n}" });
    expect(pages[0]!.entries.find((e) => e.id === "home")?.lines).toEqual(["Germany"]);
  });
});

describe("columns layout", () => {
  it("lays a long list out in columns", () => {
    const s = survey([{ id: "q", type: "single-choice", title: "Q", columns: 3, choices: [{ value: "a", label: "A" }, { value: "b", label: "B" }] }]);
    const target = document.createElement("div");
    mountSurvey(target, { survey: s });
    expect(target.querySelector<HTMLElement>(".kv-choices")?.style.columnCount).toBe("3");
  });
});

describe("tables and exports", () => {
  it("gives the typed Other text its own column", async () => {
    const { responseColumns, responseRow } = await import("../src/index.js");
    const s = survey([{ id: "q", type: "single-choice", title: "Tool", choices: [{ value: "a", label: "A" }], other: { label: "Something else" } }]);
    const columns = responseColumns(s);
    expect(columns.map((c) => c.label)).toEqual(["Tool", "Tool: Something else"]);
    const response: SurveyResponse = { id: "1", surveyId: "s", createdAt: "x", answers: { q: OTHER_CHOICE, "q.other": "Pencil" } };
    expect(responseRow(s, columns, response)).toEqual({ q: "Something else", "q.other": "Pencil" });
  });
});
