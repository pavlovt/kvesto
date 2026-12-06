import { describe, expect, it } from "vitest";
import { SurveySchema, diffSurveys, type Survey } from "../src/index.js";

const base = (): Survey =>
  SurveySchema.parse({
    schemaVersion: 1,
    id: "s",
    title: "S",
    pages: [
      { id: "p1", title: "One", elements: [{ id: "a", type: "text", title: "A" }, { id: "g", type: "panel", elements: [{ id: "b", type: "text", title: "B" }] }] },
      { id: "p2", elements: [{ id: "c", type: "rating", title: "C" }] },
    ],
  });
const edit = (fn: (s: Survey) => void): Survey => {
  const s = structuredClone(base());
  fn(s);
  return s;
};

describe("diffSurveys", () => {
  it("finds nothing between equal surveys, whatever order the keys are in", () => {
    const reverse = (v: unknown): unknown =>
      Array.isArray(v) ? v.map(reverse) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reverse(x)])) : v;
    const flipped = reverse(base()) as Survey;
    expect(diffSurveys(base(), base()).same).toBe(true);
    expect(diffSurveys(base(), flipped).same).toBe(true);
  });

  it("reports added, removed, changed and moved elements, with the fields that changed", () => {
    const after = edit((s) => {
      s.pages[0]!.elements.push({ id: "d", type: "text", title: "D" } as never);
      (s.pages[1]!.elements as unknown[]).pop();
      (s.pages[0]!.elements[0] as { title: string; required?: boolean }).title = "A2";
      (s.pages[0]!.elements[0] as { required?: boolean }).required = true;
      const [panel] = s.pages[0]!.elements.splice(1, 1);
      s.pages[1]!.elements.push(panel!);
    });
    const d = diffSurveys(base(), after);
    expect(d.same).toBe(false);
    const by = Object.fromEntries(d.elements.map((e) => [`${e.id}:${e.kind}`, e]));
    expect(by["d:added"]).toMatchObject({ page: "p1" });
    expect(by["c:removed"]).toMatchObject({ page: "p2" });
    expect(by["a:changed"]!.fields).toEqual(["required", "title"]);
    expect(by["g:moved"]).toMatchObject({ from: "p1", page: "p2" });
    expect(by["b:moved"]).toMatchObject({ from: "p1", page: "p2" });
    // The panel itself did not change: its children are compared on their own.
    expect(by["g:changed"]).toBeUndefined();
  });

  it("reports pages and survey-level fields", () => {
    const after = edit((s) => {
      s.title = "Renamed";
      s.settings = { reviewPage: true };
      s.pages[0]!.title = "Uno";
      s.pages.push({ id: "p3", elements: [] } as never);
      s.pages.splice(1, 1);
    });
    const d = diffSurveys(base(), after);
    expect(d.survey).toEqual(["settings", "title"]);
    expect(d.pagesAdded).toEqual(["p3"]);
    expect(d.pagesRemoved).toEqual(["p2"]);
    expect(d.pagesChanged).toEqual([{ id: "p1", fields: ["title"] }]);
  });
});
