// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { SurveySchema, createSurvey, type Survey } from "../src/index.js";

const survey = (elements: unknown[]): Survey => SurveySchema.parse({ schemaVersion: 1, id: "s", title: "S", pages: [{ id: "p", elements }] });

const kids = (extra: unknown[] = []) =>
  survey([
    { id: "mode", type: "single-choice", title: "Mode", choices: [{ value: "x", label: "X" }, { value: "y", label: "Y" }] },
    {
      id: "kids",
      type: "panel",
      repeat: { min: 1 },
      elements: [
        { id: "name", type: "text", title: "Name" },
        { id: "nick", type: "text", title: "Nickname", visibleIf: { question: "name", op: "notEmpty", scope: "item" }, defaultExpr: "concat('Little ', {$item.name})" },
        { id: "kind", type: "single-choice", title: "Kind", choices: [{ value: "a", label: "A" }, { value: "b", label: "B" }] },
        { id: "detail", type: "text", title: "Detail", resetIf: { question: "kind", op: "eq", value: "b", scope: "item" } },
        { id: "other", type: "text", title: "Other", resetIf: { question: "mode", op: "eq", value: "y" } },
        ...extra,
      ],
    },
  ]);

describe("defaultExpr and resetIf inside repeating panels", () => {
  it("applies defaultExpr to each item once, when its question is first shown, with the item's own answers", () => {
    const model = createSurvey({ survey: kids() });
    expect(model.getItems("kids")[0]!.nick).toBeUndefined();
    model.setItemValue("kids", 0, "name", "Ana");
    expect(model.getItems("kids")[0]!.nick).toBe("Little Ana");
    model.setItemValue("kids", 0, "name", "Anna");
    expect(model.getItems("kids")[0]!.nick).toBe("Little Ana");
    model.addItem("kids");
    model.setItemValue("kids", 1, "name", "Bo");
    expect(model.getItems("kids").map((i) => i.nick)).toEqual(["Little Ana", "Little Bo"]);
  });

  it("does not give a new item the state of one that was removed", () => {
    const model = createSurvey({ survey: kids() });
    model.addItem("kids");
    model.setItemValue("kids", 0, "name", "Ana");
    model.setItemValue("kids", 1, "name", "Bo");
    expect(model.removeItem("kids", 0)).toBe(true);
    expect(model.getItems("kids").map((i) => i.nick)).toEqual(["Little Bo"]);
    // Bo's default was applied already, even though Bo is now the first item: clearing it stays cleared.
    model.setItemValue("kids", 0, "nick", undefined);
    expect(model.getItems("kids")[0]!.nick).toBeUndefined();
    model.setItemValue("kids", 0, "nick", "Little Bo");
    model.addItem("kids");
    model.setItemValue("kids", 1, "name", "Cy");
    expect(model.getItems("kids").map((i) => i.nick)).toEqual(["Little Bo", "Little Cy"]);
  });

  it("clears an answer of one item when its resetIf (scope item) becomes true, and leaves the others", () => {
    const model = createSurvey({ survey: kids() });
    model.addItem("kids");
    for (const i of [0, 1]) {
      model.setItemValue("kids", i, "kind", "a");
      model.setItemValue("kids", i, "detail", `d${i}`);
    }
    model.setItemValue("kids", 1, "kind", "b");
    expect(model.getItems("kids").map((i) => i.detail)).toEqual(["d0", undefined]);
    // Not again while it stays true.
    model.setItemValue("kids", 1, "detail", "typed");
    model.setItemValue("kids", 1, "name", "Bo");
    expect(model.getItems("kids")[1]!.detail).toBe("typed");
  });

  it("runs resetIf on a question outside the panel for every item", () => {
    const model = createSurvey({ survey: kids() });
    model.addItem("kids");
    model.setItemValue("kids", 0, "other", "o0");
    model.setItemValue("kids", 1, "other", "o1");
    model.setValue("mode", "y");
    expect(model.getItems("kids").map((i) => i.other)).toEqual([undefined, undefined]);
  });

  it("keeps prefilled answers whose resetIf already holds at the start", () => {
    const model = createSurvey({ survey: kids(), initialAnswers: { mode: "y", kids: [{ kind: "b", detail: "kept", other: "kept" }] } });
    expect(model.getItems("kids")[0]).toMatchObject({ detail: "kept", other: "kept" });
    model.setItemValue("kids", 0, "kind", "a");
    model.setItemValue("kids", 0, "kind", "b");
    expect(model.getItems("kids")[0]!.detail).toBeUndefined();
  });

  it("works in a panel inside a panel, with {$parent.q} in the expression", () => {
    const s = survey([
      {
        id: "kids",
        type: "panel",
        repeat: { min: 1 },
        elements: [
          { id: "name", type: "text", title: "Name" },
          {
            id: "toys",
            type: "panel",
            repeat: { min: 1 },
            elements: [
              { id: "toy", type: "text", title: "Toy" },
              { id: "label", type: "text", title: "Label", visibleIf: { question: "toy", op: "notEmpty", scope: "item" }, defaultExpr: "concat({$parent.name}, ': ', {$item.toy})" },
            ],
          },
        ],
      },
    ]);
    const model = createSurvey({ survey: s });
    const one = [{ panel: "kids", index: 0 }];
    model.setItemValue("kids", 0, "name", "Ana");
    model.setItemValue("toys", 0, "toy", "Car", one);
    expect(model.getItems("toys", one)[0]!.label).toBe("Ana: Car");
  });
});
