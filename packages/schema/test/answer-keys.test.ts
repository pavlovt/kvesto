import { describe, expect, it } from "vitest";
import { AnswersSchema, FileAnswerSchema, ItemAnswerValueSchema, RepeatItemSchema, ResponseInputSchema } from "../src/index.js";

const file = { name: "a.png", type: "image/png", size: 12, url: "/surveys/s/files/1" };

describe("a repeating-panel item that looks like a file keeps its other keys (M93)", () => {
  it("keeps every key of an item whose questions are name, type, size and url", () => {
    const item = { ...file, ssn: "123-45-6789" };
    expect(AnswersSchema.parse({ kids: [item] })).toEqual({ kids: [item] });
    expect(ResponseInputSchema.parse({ answers: { kids: [item, { ...file, ssn: "x" }] } }).answers).toEqual({ kids: [item, { ...file, ssn: "x" }] });
  });

  it("keeps the extra keys of such an item inside another item too", () => {
    const answers = { outer: [{ inner: [{ ...file, extra: "x" }], n: 1 }] };
    expect(AnswersSchema.parse(answers)).toEqual(answers);
    expect(RepeatItemSchema.parse({ rows: [{ ...file, extra: 1 }] })).toEqual({ rows: [{ ...file, extra: 1 }] });
  });

  it("still reads real file answers", () => {
    const answers = { upload: [file, { ...file, name: "b.png", url: "data:image/png;base64,AAAA" }] };
    expect(AnswersSchema.parse(answers)).toEqual(answers);
    expect(AnswersSchema.parse({ upload: [] })).toEqual({ upload: [] });
    expect(ItemAnswerValueSchema.parse([file])).toEqual([file]);
    expect(RepeatItemSchema.parse({ upload: [file] })).toEqual({ upload: [file] });
    expect(FileAnswerSchema.parse(file)).toEqual(file);
  });

  it("reads an item with a wrong file key as an item, whole, and still refuses other shapes", () => {
    expect(AnswersSchema.parse({ f: [{ ...file, size: -1 }] })).toEqual({ f: [{ ...file, size: -1 }] });
    expect(AnswersSchema.parse({ f: [{ name: "a" }] })).toEqual({ f: [{ name: "a" }] });
    expect(AnswersSchema.safeParse({ f: [{ ...file, extra: { deep: [1] } }] }).success).toBe(false);
  });

  it("keeps the __proto__ handling of answers (S26)", () => {
    const parsed = AnswersSchema.parse(JSON.parse('{"__proto__": [{"name":"a","type":"t","size":1,"url":"u","__proto__":"x"}], "constructor": "c"}'));
    expect(Object.hasOwn(parsed, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype);
    const items = (parsed as Record<string, unknown>)["__proto__"] as Record<string, unknown>[];
    expect(Object.hasOwn(items[0]!, "__proto__")).toBe(true);
    expect(items[0]!["__proto__"]).toBe("x");
    expect(Object.keys(items[0]!)).toEqual(["name", "type", "size", "url", "__proto__"]);
  });
});
