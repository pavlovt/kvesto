import { describe, expect, it } from "vitest";
import { SurveySchema, randomizeSurvey, resolveLogic, type Element, type Survey } from "../src/index.js";

// A random page or element order must never put a question before one it depends on (a condition, piping, an
// expression, choices taken from it): the logic only looks back, so the dependent would never show (B12, M93).

const survey = (pages: unknown[], extra: Record<string, unknown> = {}): Survey =>
  SurveySchema.parse({ schemaVersion: 1, id: "s", title: "S", pages, ...extra });
const ids = (elements: readonly { id: string }[]) => elements.map((e) => e.id);
const children = (el: Element) => (el as { elements: Element[] }).elements;
const SEEDS = Array.from({ length: 300 }, (_, i) => `seed-${i}`);
const text = (id: string, more: Record<string, unknown> = {}) => ({ id, type: "text", title: id.toUpperCase(), ...more });
const pick = (id: string) => ({ id, type: "single-choice", title: id, choices: [{ value: "x", label: "X" }, { value: "y", label: "Y" }] });
const when = (question: string) => ({ question, op: "eq", value: "x" });

/** Each pair [source, dependent] comes in that order in `order`. */
function expectAfter(order: string[], pairs: [string, string][], seed: string) {
  for (const [source, dependent] of pairs) {
    expect(order.indexOf(source), `${dependent} before ${source} (seed ${seed}): ${order.join()}`).toBeLessThan(order.indexOf(dependent));
  }
}

describe("a random question order keeps dependents after their sources", () => {
  const page = (elements: unknown[], extra: Record<string, unknown> = {}) => survey([{ id: "p", randomize: true, elements }], extra);

  it("keeps a question with visibleIf after the question it reads, and it shows", () => {
    const s = page([pick("a"), text("b", { visibleIf: when("a") }), text("c"), text("d"), text("e"), text("f")]);
    const orders = new Set<string>();
    for (const seed of SEEDS) {
      const out = randomizeSurvey(s, seed);
      const order = ids(out.pages[0]!.elements);
      expectAfter(order, [["a", "b"]], seed);
      expect(resolveLogic(out, { a: "x" }).visibleQuestions.has("b")).toBe(true);
      orders.add(order.join());
    }
    // Still random: the source is not always first, and many orders come out.
    expect(new Set(SEEDS.map((seed) => ids(randomizeSurvey(s, seed).pages[0]!.elements)[0])).size).toBeGreaterThan(3);
    expect(orders.size).toBeGreaterThan(100);
  });

  it("keeps chains in order (a, then b reading a, then c reading b)", () => {
    const s = page([pick("a"), { ...pick("b"), visibleIf: when("a") }, text("c", { title: "You said {b}" }), text("d"), text("e"), text("f"), text("g")]);
    for (const seed of SEEDS) expectAfter(ids(randomizeSurvey(s, seed).pages[0]!.elements), [["a", "b"], ["b", "c"]], seed);
  });

  it("follows every kind of reference", () => {
    const dependents = [
      text("vis", { visibleIf: when("src") }),
      text("en", { enableIf: when("src") }),
      text("req", { requiredIf: when("src") }),
      text("reset", { resetIf: when("src") }),
      text("expr", { visibleIf: { expr: "{src} = 'x'" } }),
      text("nested", { visibleIf: { all: [{ not: when("src") }] } }),
      text("title", { title: "You picked {src}" }),
      text("desc", { description: "You picked {src}" }),
      text("default", { defaultExpr: "{src}" }),
      text("valid", { validators: [{ type: "expression", expr: "{valid} != {src}" }] }),
      text("variable", { title: "Score {doubled}" }),
      { id: "computed", type: "computed", title: "C", expr: "{src}" },
      { id: "from", type: "single-choice", title: "F", choicesFrom: { question: "src" } },
      { id: "choice", type: "single-choice", title: "Ch", choices: [{ value: "1", label: "1", visibleIf: when("src") }, { value: "2", label: "2" }] },
      { id: "row", type: "matrix", title: "M", rows: [{ value: "r", label: "R", visibleIf: when("src") }], columns: [{ value: "c", label: "C" }] },
    ];
    const s = page([pick("src"), ...dependents], { variables: [{ name: "doubled", expr: "{src}" }] });
    const pairs = dependents.map((d): [string, string] => ["src", d.id]);
    for (const seed of SEEDS) expectAfter(ids(randomizeSurvey(s, seed).pages[0]!.elements), pairs, seed);
  });

  it("keeps a question after a panel that holds its source, and a panel after its source", () => {
    const s = page([
      { id: "box", type: "panel", elements: [pick("inner")] },
      text("reader", { visibleIf: when("inner") }),
      pick("outer"),
      { id: "late", type: "panel", elements: [text("deep", { title: "{outer}" })] },
      text("x"),
      text("y"),
      text("z"),
    ]);
    for (const seed of SEEDS) expectAfter(ids(randomizeSurvey(s, seed).pages[0]!.elements), [["box", "reader"], ["outer", "late"]], seed);
  });

  it("keeps the order inside a randomized panel", () => {
    const s = survey([{ id: "p", elements: [{ id: "g", type: "panel", randomize: true, elements: [pick("a"), text("b", { visibleIf: when("a") }), text("c"), text("d"), text("e")] }] }]);
    for (const seed of SEEDS) {
      const out = randomizeSurvey(s, seed);
      expectAfter(ids(children(out.pages[0]!.elements[0]!)), [["a", "b"]], seed);
      expect(resolveLogic(out, { a: "x" }).visibleQuestions.has("b")).toBe(true);
    }
  });

  it("keeps the order inside a repeating panel ($item references)", () => {
    const s = survey([
      {
        id: "p",
        elements: [{ id: "kids", type: "panel", randomize: true, repeat: { count: "2" }, elements: [pick("a"), text("b", { visibleIf: { question: "a", op: "eq", value: "x", scope: "item" } }), text("c"), text("d")] }],
      },
    ]);
    for (const seed of SEEDS) expectAfter(ids(children(randomizeSurvey(s, seed).pages[0]!.elements[0]!)), [["a", "b"]], seed);
  });

  it("puts the source of a content block that stays in place before that block", () => {
    const s = page([pick("a"), text("b"), { id: "note", type: "content", markdown: "You said {a}" }, text("c"), text("d"), text("e")]);
    for (const seed of SEEDS) {
      const order = ids(randomizeSurvey(s, seed).pages[0]!.elements);
      expect(order[2]).toBe("note");
      expectAfter(order, [["a", "note"]], seed);
    }
  });

  it("gives the same order for the same seed", () => {
    const s = page([pick("a"), text("b", { visibleIf: when("a") }), text("c"), text("d"), text("e")]);
    for (const seed of SEEDS.slice(0, 50)) expect(randomizeSurvey(s, seed)).toEqual(randomizeSurvey(s, seed));
  });

  it("changes nothing when the shuffle already keeps the sources first", () => {
    const elements = [pick("a"), text("b", { visibleIf: when("a") }), text("c"), text("d"), text("e")];
    const linked = page(elements);
    const plain = page(elements.map(({ visibleIf: _, ...el }: Record<string, unknown>) => el));
    let same = 0;
    for (const seed of SEEDS) {
      const free = ids(randomizeSurvey(plain, seed).pages[0]!.elements);
      const kept = ids(randomizeSurvey(linked, seed).pages[0]!.elements);
      if (free.indexOf("a") < free.indexOf("b")) {
        expect(kept).toEqual(free);
        same++;
      } else {
        expectAfter(kept, [["a", "b"]], seed);
      }
    }
    expect(same).toBeGreaterThan(100);
  });
});

describe("a random page order keeps dependent pages after their sources", () => {
  const pages = [
    { id: "intro", elements: [text("name")] },
    { id: "pa", elements: [pick("a")] },
    { id: "pb", visibleIf: when("a"), elements: [text("b")] },
    { id: "pc", elements: [text("c", { title: "You said {a}" })] },
    { id: "pd", elements: [{ ...pick("d"), visibleIf: when("b") }] },
    { id: "pe", elements: [text("e")] },
    { id: "pf", elements: [text("f")] },
    { id: "thanks", elements: [text("bye", { title: "Bye {name}" })] },
  ];

  it("never puts a page before the page it reads, and the page shows", () => {
    const s = survey(pages, { settings: { randomizePages: true } });
    const orders = new Set<string>();
    for (const seed of SEEDS) {
      const out = randomizeSurvey(s, seed);
      const order = out.pages.map((p) => p.id);
      expect(order[0]).toBe("intro");
      expect(order.at(-1)).toBe("thanks");
      expectAfter(order, [["pa", "pb"], ["pa", "pc"], ["pb", "pd"]], seed);
      const logic = resolveLogic(out, { a: "x", b: "x" });
      expect(logic.visiblePages.has("pb")).toBe(true);
      expect(logic.visibleQuestions.has("d")).toBe(true);
      orders.add(order.join());
    }
    expect(orders.size).toBeGreaterThan(20);
  });

  it("keeps pages and the questions on them in order together", () => {
    const s = survey(
      [
        { id: "intro", elements: [text("name")] },
        { id: "one", randomize: true, elements: [pick("a"), text("b", { visibleIf: when("a") }), text("c")] },
        { id: "two", randomize: true, elements: [text("d", { visibleIf: when("b") }), text("e"), text("f")] },
        { id: "three", elements: [text("g")] },
        { id: "end", elements: [text("h")] },
      ],
      { settings: { randomizePages: true } },
    );
    for (const seed of SEEDS) {
      const out = randomizeSurvey(s, seed);
      const order = out.pages.flatMap((p) => ids(p.elements));
      expectAfter(order, [["a", "b"], ["b", "d"]], seed);
    }
  });
});
