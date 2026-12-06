// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { SurveySchema, createSurvey, mountSurvey, validateAnswers, type Survey } from "../src/index.js";

const survey = (elements: unknown[], extra: Record<string, unknown> = {}): Survey =>
  SurveySchema.parse({ schemaVersion: 1, id: "s", title: "S", pages: [{ id: "p", elements }], ...extra });

const kids = (repeat: Record<string, unknown>) =>
  survey([
    { id: "n", type: "text", inputType: "number", title: "How many children?" },
    {
      id: "kids",
      type: "panel",
      repeat,
      elements: [
        { id: "name", type: "text", title: "Name", required: true },
        { id: "age", type: "text", inputType: "number", title: "Age" },
      ],
    },
  ]);

describe("repeat.count", () => {
  const s = kids({ count: "{n}", max: 5 });

  it("keeps the number of items at the counted answer, between min and max", () => {
    const model = createSurvey({ survey: s });
    expect(model.getItems("kids")).toHaveLength(0);
    model.setValue("n", "3");
    expect(model.getItems("kids")).toHaveLength(3);
    model.setItemValue("kids", 0, "name", "Ana");
    model.setValue("n", "2");
    expect(model.getItems("kids")).toEqual([{ name: "Ana" }, {}]);
    model.setValue("n", "40");
    expect(model.getItems("kids")).toHaveLength(5);
    model.setValue("n", "");
    expect(model.getItems("kids")).toHaveLength(0);
  });

  it("refuses to add and remove items by hand", () => {
    const model = createSurvey({ survey: s });
    model.setValue("n", "2");
    expect(model.addItem("kids")).toBe(false);
    expect(model.removeItem("kids", 0)).toBe(false);
    expect(model.getItems("kids")).toHaveLength(2);
  });

  it("the server check wants exactly that many items", () => {
    const issues = (answers: Record<string, unknown>, partial = false) => validateAnswers(s, answers as never, { partial }).issues.map((i) => i.questionId);
    expect(issues({ n: "2", kids: [{ name: "A" }, { name: "B" }] })).toEqual([]);
    expect(issues({ n: "2", kids: [{ name: "A" }] })).toEqual(["kids"]);
    expect(issues({ n: "1", kids: [{ name: "A" }, { name: "B" }] })).toEqual(["kids"]);
    expect(issues({ n: "2", kids: [{ name: "A" }] }, true)).toEqual([]);
  });

  it("takes an expression (an empty answer counts as none), and hides the add and remove buttons", () => {
    const e = kids({ count: "{n} + 1" });
    const target = document.createElement("div");
    mountSurvey(target, { survey: e });
    expect(target.querySelectorAll(".kv-repeat-item")).toHaveLength(0);
    expect(target.querySelector<HTMLElement>(".kv-repeat-add")!.hidden).toBe(true);
    const input = target.querySelector<HTMLInputElement>('[data-question="n"] input')!;
    input.value = "2";
    input.dispatchEvent(new Event("input"));
    expect(target.querySelectorAll(".kv-repeat-item")).toHaveLength(3);
    expect(target.querySelector<HTMLElement>(".kv-repeat-remove")!.hidden).toBe(true);
  });

  it("only counts by earlier answers", () => {
    const bad = SurveySchema.safeParse({
      schemaVersion: 1, id: "s", title: "S",
      pages: [{ id: "p", elements: [{ id: "kids", type: "panel", repeat: { count: "{later}" }, elements: [] }, { id: "later", type: "text", inputType: "number", title: "L" }] }],
    });
    expect(bad.success).toBe(false);
  });
});

describe("repeat layout table", () => {
  it("shows a heading per question and one row per item", () => {
    const s = kids({ layout: "table", min: 2 });
    const target = document.createElement("div");
    mountSurvey(target, { survey: s });
    const heading = target.querySelector(".kv-repeat-columns")!;
    expect([...heading.children].map((c) => c.textContent)).toEqual(["Name", "Age"]);
    expect(target.querySelector<HTMLElement>(".kv-repeat--table .kv-repeat-items")!.style.getPropertyValue("--kv-repeat-cols")).toBe("2");
    expect(target.querySelectorAll(".kv-repeat-item")).toHaveLength(2);
  });
});

describe("grids with respondent-added rows", () => {
  const grid = (extra: Record<string, unknown> = {}) =>
    survey([
      {
        id: "pets", type: "grid", title: "Pets", addRows: true, minRows: 1, maxRows: 2, required: true, ...extra,
        columns: [{ value: "name", label: "Name", cellType: "text", required: true }, { value: "age", label: "Age", cellType: "number" }],
      },
    ]);
  const issues = (s: Survey, answers: Record<string, unknown>) => validateAnswers(s, answers as never).issues.map((i) => i.message);

  it("needs rows, or addRows; and minRows and maxRows need addRows", () => {
    const columns = [{ value: "a", label: "A", cellType: "text" }];
    const parse = (g: Record<string, unknown>) => SurveySchema.safeParse({ schemaVersion: 1, id: "s", title: "S", pages: [{ id: "p", elements: [{ id: "g", type: "grid", title: "G", columns, ...g }] }] }).success;
    expect(parse({})).toBe(false);
    expect(parse({ addRows: true })).toBe(true);
    expect(parse({ rows: [{ value: "r", label: "R" }], maxRows: 3 })).toBe(false);
    expect(parse({ addRows: true, minRows: 3, maxRows: 2 })).toBe(false);
  });

  it("checks the added rows against minRows, maxRows and the column rules", () => {
    const s = grid();
    expect(issues(s, { pets: { r1: { name: "Rex", age: 3 } } })).toEqual([]);
    expect(issues(s, { pets: { r1: { name: "Rex" }, r2: { name: "Tom" } } })).toEqual([]);
    expect(issues(s, { pets: { r1: { name: "A" }, r2: { name: "B" }, r3: { name: "C" } } })).toEqual(["Add at most 2 rows."]);
    expect(issues(s, { pets: { r1: { age: 3 } } })).toEqual(["Row 1: Name is required."]);
    expect(issues(s, { pets: { "bad key": { name: "A" } } })[0]).toMatch(/Unknown row/);
    expect(issues(s, {})).toEqual(["This question is required."]);
  });

  it("drops empty added rows from the submitted answer", () => {
    const result = validateAnswers(grid({ required: false }), { pets: { r1: { name: "Rex" }, r2: {} } } as never);
    expect(result.answers.pets).toEqual({ r1: { name: "Rex" } });
  });

  it("starts with minRows rows and lets the respondent add and remove rows", () => {
    const target = document.createElement("div");
    mountSurvey(target, { survey: grid() });
    const rows = () => target.querySelectorAll(".kv-grid tbody tr");
    expect(rows()).toHaveLength(1);
    const add = target.querySelector<HTMLButtonElement>(".kv-grid-add")!;
    // Both are native buttons, so Enter and Space work and Tab reaches them; the remove button names its row.
    expect(add.tagName).toBe("BUTTON");
    expect(add.type).toBe("button");
    expect(target.querySelector(".kv-grid-remove")!.getAttribute("aria-label")).toMatch(/Row 1/);
    add.click();
    expect(rows()).toHaveLength(2);
    expect(add.hidden).toBe(true);
    const name = target.querySelector<HTMLInputElement>('[data-cell="r2.name"]')!;
    name.value = "Tom";
    name.dispatchEvent(new Event("input"));
    expect(target.querySelector<HTMLInputElement>('[data-cell="r2.name"]')!.value).toBe("Tom");
    target.querySelectorAll<HTMLButtonElement>(".kv-grid-remove")[0]!.click();
    expect(rows()).toHaveLength(1);
    expect(add.hidden).toBe(false);
    expect(target.querySelector("tbody th")?.textContent).toBe("Row 1");
  });

  it("gives each added row its own table columns and summarises them together", async () => {
    const { responseColumns, responseRow, summarizeResponses } = await import("../src/index.js");
    const s = grid();
    const response = (answers: Record<string, unknown>) => ({ id: "x", surveyId: "s", createdAt: "x", answers: answers as never });
    const rs = [response({ pets: { r1: { name: "Rex", age: 3 } } }), response({ pets: { r1: { name: "Tom" }, r2: { name: "Kit", age: 5 } } })];
    const columns = responseColumns(s, rs);
    expect(columns.map((c) => c.label)).toEqual(["Pets: Row 1 / Name", "Pets: Row 1 / Age", "Pets: Row 2 / Name", "Pets: Row 2 / Age"]);
    expect(Object.values(responseRow(s, columns, rs[1]!, { values: true }))).toEqual(["Tom", "", "Kit", "5"]);
    const grid0 = summarizeResponses(s, rs)[0]!.grid!;
    expect(grid0.map((r) => [r.label, r.answered])).toEqual([["Added rows", 3]]);
    expect(grid0[0]!.columns[1]!.average).toBe(4);
  });
});

describe("repeating panels inside repeating panels", () => {
  const nested = (toysRepeat: Record<string, unknown> = { min: 1 }) =>
    survey([
      { id: "family", type: "text", title: "Family" },
      {
        id: "kids",
        type: "panel",
        repeat: { min: 1 },
        elements: [
          { id: "name", type: "text", title: "Name", required: true },
          { id: "teen", type: "boolean", title: "Teenager?" },
          {
            id: "toys",
            type: "panel",
            repeat: toysRepeat,
            elements: [
              { id: "toy", type: "text", title: "Toy", required: true },
              { id: "kind", type: "text", title: "Kind", visibleIf: { question: "toy", op: "notEmpty", scope: "item" } },
              { id: "grown", type: "text", title: "For a teenager", visibleIf: { question: "teen", op: "eq", value: true, scope: "parent" } },
            ],
          },
        ],
      },
    ]);
  const issues = (s: Survey, answers: Record<string, unknown>) => validateAnswers(s, answers as never, { partial: false }).issues;

  it("is checked by the schema: scope parent, and at most two levels", () => {
    const parse = (elements: unknown[]) => SurveySchema.safeParse({ schemaVersion: 1, id: "s", title: "S", pages: [{ id: "p", elements }] });
    expect(parse([{ id: "k", type: "panel", repeat: {}, elements: [{ id: "q", type: "text", title: "Q", visibleIf: { question: "q", scope: "parent", op: "empty" } }] }]).success).toBe(false);
    expect(parse(nested().pages.flatMap((p) => p.elements)).success).toBe(true);
    const three = [{ id: "a", type: "panel", repeat: {}, elements: [{ id: "b", type: "panel", repeat: {}, elements: [{ id: "c", type: "panel", repeat: {}, elements: [] }] }] }];
    expect(parse(three).error!.issues[0]!.message).toMatch(/two levels/);
  });

  it("checks every level, with the place of each problem", () => {
    const s = nested();
    const ok = { kids: [{ name: "Ana", teen: false, toys: [{ toy: "Car" }, { toy: "Doll", kind: "soft" }] }] };
    expect(issues(s, ok)).toEqual([]);
    const bad = issues(s, { kids: [{ name: "Ana", toys: [{ toy: "Car" }, {}] }, { toys: [{ toy: "Kite" }] }] });
    expect(bad.map((i) => [i.questionId, i.path])).toEqual([
      ["kids.0.toys.1.toy", ["kids", 0, "toys", 1, "toy"]],
      ["kids.1.name", ["kids", 1, "name"]],
    ]);
    expect(issues(s, { kids: [{ name: "Ana", toys: [] }] }).map((i) => i.questionId)).toEqual(["kids.0.toys"]);
  });

  it("uses scope parent for the item around, and scope item for the innermost", () => {
    const s = nested();
    const result = validateAnswers(s, { kids: [{ name: "A", teen: true, toys: [{ toy: "x", grown: "yes" }] }, { name: "B", teen: false, toys: [{ toy: "y", grown: "no", kind: "k" }] }] } as never);
    expect(result.answers.kids).toEqual([
      { name: "A", teen: true, toys: [{ toy: "x", grown: "yes" }] },
      { name: "B", teen: false, toys: [{ toy: "y", kind: "k" }] },
    ]);
  });

  it("the model adds and removes inner items by naming the item around them", () => {
    const model = createSurvey({ survey: nested() });
    const one = [{ panel: "kids", index: 0 }];
    expect(model.getItems("toys", one)).toHaveLength(1);
    expect(model.addItem("toys", one)).toBe(true);
    model.setItemValue("toys", 1, "toy", "Doll", one);
    model.addItem("kids");
    expect(model.getItems("toys", [{ panel: "kids", index: 1 }])).toHaveLength(1);
    expect(model.getItems("toys", one).map((t) => t.toy)).toEqual([undefined, "Doll"]);
    expect(model.removeItem("toys", 0, one)).toBe(true);
    expect(model.removeItem("toys", 0, one)).toBe(false);
    expect(() => model.getItems("toys")).toThrow(/pass the item/);
    expect(() => model.getItems("toys", [{ panel: "wrong", index: 0 }])).toThrow();
  });

  it("follows a count inside an item, from the item's own answer", () => {
    const s = survey([
      {
        id: "kids", type: "panel", repeat: { min: 1 },
        elements: [
          { id: "n", type: "text", inputType: "number", title: "How many toys?" },
          { id: "toys", type: "panel", repeat: { count: "{$item.n}" }, elements: [{ id: "toy", type: "text", title: "Toy" }] },
        ],
      },
    ]);
    const model = createSurvey({ survey: s });
    model.setItemValue("kids", 0, "n", "3");
    expect(model.getItems("toys", [{ panel: "kids", index: 0 }])).toHaveLength(3);
    model.setItemValue("kids", 0, "n", "1");
    expect(model.getItems("toys", [{ panel: "kids", index: 0 }])).toHaveLength(1);
  });

  it("renders the inner panel in each item and edits it", () => {
    const target = document.createElement("div");
    mountSurvey(target, { survey: nested() });
    const items = () => target.querySelectorAll('[data-panel="toys"] > .kv-repeat-items > .kv-repeat-item');
    expect(items()).toHaveLength(1);
    target.querySelector<HTMLButtonElement>('[data-panel="toys"] > .kv-repeat-add')!.click();
    expect(items()).toHaveLength(2);
    target.querySelector<HTMLButtonElement>('[data-panel="kids"] > .kv-repeat-add')!.click();
    expect(target.querySelectorAll('[data-panel="toys"]')).toHaveLength(2);
  });
});

describe("file questions inside repeating panels", () => {
  const files = survey([
    {
      id: "docs", type: "panel", repeat: { min: 1 },
      elements: [{ id: "title", type: "text", title: "Title" }, { id: "scan", type: "file", title: "Scan", maxFiles: 2, required: true }],
    },
  ]);
  const file = (name: string) => new File(["x"], name, { type: "text/plain" });

  it("keeps the files of each item apart", async () => {
    const model = createSurvey({ survey: files });
    model.addItem("docs");
    const first = [{ panel: "docs", index: 0 }];
    const second = [{ panel: "docs", index: 1 }];
    await model.addFiles("scan", [file("a.txt")], first);
    await model.addFiles("scan", [file("b.txt"), file("c.txt")], second);
    expect(model.getItems("docs").map((d) => (d.scan as { name: string }[]).map((f) => f.name))).toEqual([["a.txt"], ["b.txt", "c.txt"]]);
    model.removeFile("scan", 0, second);
    expect(model.getItems("docs").map((d) => (d.scan as { name: string }[]).length)).toEqual([1, 1]);
  });

  it("requires a file in each item", () => {
    const issues = (answers: Record<string, unknown>) => validateAnswers(files, answers as never).issues.map((i) => i.questionId);
    expect(issues({ docs: [{ title: "x" }] })).toEqual(["docs.0.scan"]);
  });
});
