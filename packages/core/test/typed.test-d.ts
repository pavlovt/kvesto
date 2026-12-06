import { describe, expectTypeOf, it } from "vitest";
import { defineSurvey, type FileAnswer, type InferAnswers } from "../src/index.js";

const survey = defineSurvey({
  schemaVersion: 1,
  id: "all",
  title: "All",
  choiceLists: { sizes: [{ value: "s", label: "S" }, { value: "l", label: "L" }] },
  pages: [
    {
      id: "p",
      elements: [
        { id: "name", type: "text", title: "Name", required: true },
        { id: "bio", type: "comment", title: "Bio" },
        { id: "amount", type: "text", title: "Amount", mask: { type: "currency", currency: "EUR" } },
        { id: "color", type: "single-choice", title: "Colour", required: true, choices: [{ value: "red", label: "Red" }, { value: "blue", label: "Blue" }] },
        { id: "pet", type: "dropdown", title: "Pet", other: {}, choices: [{ value: "cat", label: "Cat" }, { value: "dog", label: "Dog" }] },
        { id: "fruit", type: "multiple-choice", title: "Fruit", choices: [{ value: "apple", label: "Apple" }, { value: "pear", label: "Pear" }] },
        { id: "size", type: "dropdown", title: "Size", choices: { list: "sizes" } },
        { id: "order", type: "ranking", title: "Order", choices: [{ value: "a", label: "A" }, { value: "b", label: "B" }] },
        { id: "tags", type: "tags", title: "Tags", choices: [{ value: "x", label: "X" }] },
        { id: "free", type: "tags", title: "Free", allowCustom: true, choices: [{ value: "x", label: "X" }] },
        { id: "pic", type: "image-choice", title: "Pic", choices: [{ value: "one", label: "1", imageUrl: "a.png" }] },
        { id: "pics", type: "image-choice", title: "Pics", multiple: true, choices: [{ value: "one", label: "1", imageUrl: "a.png" }] },
        { id: "stars", type: "rating", title: "Stars" },
        { id: "volume", type: "slider", title: "Volume" },
        { id: "ok", type: "boolean", title: "OK?" },
        { id: "m", type: "matrix", title: "M", rows: [{ value: "r1", label: "R1" }], columns: [{ value: "good", label: "Good" }, { value: "bad", label: "Bad" }] },
        { id: "mm", type: "matrix", multiple: true, title: "MM", rows: [{ value: "r1", label: "R1" }], columns: [{ value: "good", label: "Good" }] },
        { id: "grid", type: "grid", title: "Grid", columns: [{ value: "n", label: "N", cellType: "number" }, { value: "t", label: "T", cellType: "text" }, { value: "b", label: "B", cellType: "boolean" }] },
        { id: "parts", type: "multi-text", title: "Parts", items: [{ value: "first", label: "First" }] },
        { id: "file", type: "file", title: "File" },
        { id: "sig", type: "signature", title: "Sig" },
        { id: "calc", type: "computed", title: "Calc", expr: "1" },
        { id: "intro", type: "content", markdown: "hi" },
        { id: "group", type: "panel", title: "Group", elements: [{ id: "inside", type: "text", title: "Inside", required: true }] },
        { id: "kids", type: "panel", title: "Kids", repeat: { min: 1 }, elements: [{ id: "kid", type: "text", title: "Kid", required: true }, { id: "age", type: "rating", title: "Age" }] },
        { id: "pets", type: "panel", title: "Pets", repeat: { min: 0 }, elements: [{ id: "n", type: "text", title: "N" }] },
      ],
    },
  ],
} as const);

type A = InferAnswers<typeof survey>;

describe("InferAnswers", () => {
  it("types every question type", () => {
    expectTypeOf<A["name"]>().toEqualTypeOf<string>();
    expectTypeOf<A["bio"]>().toEqualTypeOf<string | undefined>();
    expectTypeOf<A["amount"]>().toEqualTypeOf<number | undefined>();
    expectTypeOf<A["color"]>().toEqualTypeOf<"red" | "blue">();
    expectTypeOf<A["pet"]>().toEqualTypeOf<"cat" | "dog" | "_other" | undefined>();
    expectTypeOf<A["fruit"]>().toEqualTypeOf<("apple" | "pear")[] | undefined>();
    expectTypeOf<A["size"]>().toEqualTypeOf<"s" | "l" | undefined>();
    expectTypeOf<A["order"]>().toEqualTypeOf<("a" | "b")[] | undefined>();
    expectTypeOf<A["tags"]>().toEqualTypeOf<"x"[] | undefined>();
    expectTypeOf<A["free"]>().toEqualTypeOf<string[] | undefined>();
    expectTypeOf<A["pic"]>().toEqualTypeOf<"one" | undefined>();
    expectTypeOf<A["pics"]>().toEqualTypeOf<"one"[] | undefined>();
    expectTypeOf<A["stars"]>().toEqualTypeOf<number | undefined>();
    expectTypeOf<A["volume"]>().toEqualTypeOf<number | undefined>();
    expectTypeOf<A["ok"]>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<A["m"]>().toEqualTypeOf<{ r1?: "good" | "bad" } | undefined>();
    expectTypeOf<A["mm"]>().toEqualTypeOf<{ r1?: "good"[] } | undefined>();
    expectTypeOf<A["grid"]>().toEqualTypeOf<Record<string, { n?: number; t?: string; b?: boolean }> | undefined>();
    expectTypeOf<A["parts"]>().toEqualTypeOf<{ first?: string } | undefined>();
    expectTypeOf<A["file"]>().toEqualTypeOf<FileAnswer[] | undefined>();
    expectTypeOf<A["sig"]>().toEqualTypeOf<FileAnswer[] | undefined>();
  });

  it("looks through panels, types repeats as arrays, and leaves out blocks and computed values", () => {
    expectTypeOf<A["inside"]>().toEqualTypeOf<string>();
    expectTypeOf<A["kids"]>().toEqualTypeOf<{ kid: string; age?: number }[]>();
    expectTypeOf<A["pets"]>().toEqualTypeOf<{ n?: string }[] | undefined>();
    expectTypeOf<keyof A>().not.toMatchTypeOf<"calc">();
    expectTypeOf<keyof A>().not.toMatchTypeOf<"intro">();
    expectTypeOf<"calc" extends keyof A ? true : false>().toEqualTypeOf<false>();
    expectTypeOf<"intro" extends keyof A ? true : false>().toEqualTypeOf<false>();
  });

  it("makes only required questions required", () => {
    const ok: A = { name: "Ana", color: "red", inside: "x", kids: [{ kid: "Ivo" }] };
    // @ts-expect-error the colour has to be one of the choices
    const bad: A = { name: "Ana", color: "green", inside: "x", kids: [] };
    // @ts-expect-error a required answer is missing
    const missing: A = { color: "red", inside: "x", kids: [] };
    void [ok, bad, missing];
  });
});
