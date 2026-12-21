import { describe, expect, it } from "vitest";
import { AnswersSchema, ResponseInputSchema, SurveySchema, own, setOwn } from "../src/index.js";

/** Ids that are also names on `Object.prototype` (S26): the format allows them, so answers keyed by them are data. */
const survey = {
  schemaVersion: 1,
  id: "proto",
  title: "Prototype ids",
  pages: [
    {
      id: "constructor",
      elements: [
        { id: "constructor", type: "text", title: "Name" },
        { id: "__proto__", type: "text", title: "Hi {constructor}", required: true },
        { id: "toString", type: "matrix", title: "M", rows: [{ value: "__proto__", label: "P" }], columns: [{ value: "hasOwnProperty", label: "H" }] },
        { id: "hasOwnProperty", type: "panel", repeat: { min: 0 }, elements: [{ id: "valueOf", type: "text", title: "V" }] },
      ],
    },
  ],
};

describe("ids that are Object.prototype names (S26)", () => {
  it("are valid ids", () => {
    expect(SurveySchema.safeParse(survey).success).toBe(true);
  });

  it("keeps an answer keyed __proto__ as an own property, at every level", () => {
    const answers = JSON.parse(
      '{"__proto__":"a","constructor":"b","toString":{"__proto__":"hasOwnProperty"},"hasOwnProperty":[{"__proto__":"c"}],"grid":{"__proto__":{"__proto__":1}}}',
    );
    const parsed = AnswersSchema.parse(answers) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual(["__proto__", "constructor", "grid", "hasOwnProperty", "toString"]);
    expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype);
    expect(JSON.stringify(parsed)).toBe(JSON.stringify(answers));
    expect(JSON.parse(JSON.stringify(ResponseInputSchema.parse({ answers }).answers))).toEqual(JSON.parse(JSON.stringify(answers)));
  });

  it("checks the value of an answer keyed __proto__", () => {
    expect(AnswersSchema.safeParse(JSON.parse('{"__proto__":{"x":{"y":{}}}}')).success).toBe(false);
    expect(AnswersSchema.safeParse(JSON.parse('{"__proto__":{"isAdmin":"true"}}')).success).toBe(true);
    const parsed = AnswersSchema.parse(JSON.parse('{"__proto__":{"isAdmin":"true"}}')) as Record<string, unknown>;
    expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype);
    expect("isAdmin" in parsed).toBe(false);
  });

  it("reads and writes own properties only", () => {
    const answers: Record<string, unknown> = {};
    expect(own(answers, "constructor")).toBeUndefined();
    expect(own(answers, "__proto__")).toBeUndefined();
    setOwn(answers, "__proto__", { a: 1 });
    expect(Object.getPrototypeOf(answers)).toBe(Object.prototype);
    expect(own(answers, "__proto__")).toEqual({ a: 1 });
    expect(Object.keys(answers)).toEqual(["__proto__"]);
    setOwn(answers, "constructor", "x");
    expect(own(answers, "constructor")).toBe("x");
    expect(own(undefined, "x")).toBeUndefined();
  });
});
