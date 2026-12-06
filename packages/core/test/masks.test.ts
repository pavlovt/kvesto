// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { SurveySchema, applyPattern, matchesPattern, mountSurvey, normalizePhone, summarizeResponses, typedNumber, validateAnswers, type Survey } from "../src/index.js";

const survey = (q: Record<string, unknown>): Survey =>
  SurveySchema.parse({ schemaVersion: 1, id: "s", title: "S", pages: [{ id: "p", elements: [{ id: "q", type: "text", title: "Q", ...q }] }] });
const parse = (q: Record<string, unknown>) =>
  SurveySchema.safeParse({ schemaVersion: 1, id: "s", title: "S", pages: [{ id: "p", elements: [{ id: "q", type: "text", title: "Q", ...q }] }] });
const issues = (s: Survey, value: unknown) => validateAnswers(s, { q: value } as never).issues.map((i) => i.message);
const type = (input: HTMLInputElement, text: string) => {
  input.value = text;
  input.dispatchEvent(new Event("input"));
};

describe("pattern masks", () => {
  it("places typed characters, adds literals as they are needed and drops what does not fit", () => {
    expect(applyPattern("99-999", "12345")).toEqual({ display: "12-345", value: "12345" });
    expect(applyPattern("99-999", "12")).toEqual({ display: "12", value: "12" });
    expect(applyPattern("99-999", "123")).toEqual({ display: "12-3", value: "123" });
    expect(applyPattern("99-999", "1a2b3c4d5e6")).toEqual({ display: "12-345", value: "12345" });
    expect(applyPattern("aa-99", "ab12")).toEqual({ display: "ab-12", value: "ab12" });
    expect(applyPattern("**", "a1z")).toEqual({ display: "a1", value: "a1" });
  });

  it("accepts a pasted or already masked text, and a literal typed by hand", () => {
    expect(applyPattern("99-999", "12-345")).toEqual({ display: "12-345", value: "12345" });
    expect(applyPattern("99-999", "12-")).toEqual({ display: "12-", value: "12" });
    expect(applyPattern("(99) 99", "(12) 34")).toEqual({ display: "(12) 34", value: "1234" });
    expect(applyPattern("(99) 99", "1234")).toEqual({ display: "(12) 34", value: "1234" });
  });

  it("deleting characters, or a literal at the end, works", () => {
    expect(applyPattern("99-999", "12-34").value).toBe("1234");
    expect(applyPattern("99-999", "12").display).toBe("12");
  });

  it("checks that the stored value fills the pattern", () => {
    expect(matchesPattern("99-999", "12345")).toBe(true);
    expect(matchesPattern("99-999", "1234")).toBe(false);
    expect(matchesPattern("99-999", "12a45")).toBe(false);
    const s = survey({ mask: { type: "pattern", pattern: "99-999" } });
    expect(issues(s, "12345")).toEqual([]);
    expect(issues(s, "1234")).toEqual(["Enter a value like 99-999."]);
    expect(issues(s, "12-345")).toEqual(["Enter a value like 99-999."]);
  });

  it("masks typing and pasting in the runner, and stores the unmasked value", () => {
    const target = document.createElement("div");
    const model = mountSurvey(target, { survey: survey({ mask: { type: "pattern", pattern: "99-999" } }) }).model;
    const input = target.querySelector<HTMLInputElement>("input")!;
    expect(input.placeholder).toBe("99-999");
    expect(input.getAttribute("inputmode")).toBe("numeric");
    type(input, "123");
    expect(input.value).toBe("12-3");
    expect(model.snapshot.answers.q).toBe("123");
    type(input, "98-76x5 4");
    expect(input.value).toBe("98-765");
    expect(model.snapshot.answers.q).toBe("98765");
    type(input, "98-76");
    expect(model.snapshot.answers.q).toBe("9876");
    type(input, "");
    expect(model.snapshot.answers.q).toBeUndefined();
  });

  it("shows an initial stored value masked", () => {
    const target = document.createElement("div");
    mountSurvey(target, { survey: survey({ mask: { type: "pattern", pattern: "99-999" } }), initialAnswers: { q: "12345" } });
    expect(target.querySelector<HTMLInputElement>("input")!.value).toBe("12-345");
  });

  it("is checked by the schema", () => {
    expect(parse({ mask: { type: "pattern", pattern: "---" } }).success).toBe(false);
    expect(parse({ inputType: "number", mask: { type: "number" } }).success).toBe(false);
    expect(parse({ mask: { type: "currency", currency: "eur" } }).success).toBe(false);
    expect(parse({ mask: { type: "pattern", pattern: "99" } }).success).toBe(true);
  });
});

describe("number and currency masks", () => {
  const num = { type: "number", decimals: 2 } as const;

  it("groups digits and keeps a typed decimal point, with the number as the value", () => {
    expect(typedNumber(num, "1234567")).toEqual({ display: "1,234,567", value: 1234567 });
    expect(typedNumber(num, "1,234.5")).toEqual({ display: "1,234.5", value: 1234.5 });
    expect(typedNumber(num, "12.")).toEqual({ display: "12.", value: 12 });
    expect(typedNumber(num, "12.345")).toEqual({ display: "12.34", value: 12.34 });
    expect(typedNumber(num, "-5")).toEqual({ display: "-5", value: -5 });
    expect(typedNumber(num, "abc")).toEqual({ display: "", value: undefined });
    expect(typedNumber(num, "-")).toEqual({ display: "-", value: undefined });
    expect(typedNumber({ type: "number" }, "12.5")).toEqual({ display: "12", value: 12 });
    expect(typedNumber({ type: "number", thousands: false }, "1234")).toEqual({ display: "1234", value: 1234 });
  });

  it("follows the locale's separators", () => {
    expect(typedNumber(num, "1.234,5", "de")).toEqual({ display: "1.234,5", value: 1234.5 });
  });

  it("is stored as a number and checked as one", () => {
    const s = survey({ mask: { type: "currency", currency: "EUR" } });
    expect(issues(s, 12.5)).toEqual([]);
    expect(issues(s, "12.50")).toEqual(["Enter a number."]);
    expect(issues(s, 12.555)).toEqual(["Enter a number with at most 2 decimals."]);
    expect(issues(survey({ mask: { type: "number" } }), 3)).toEqual([]);
  });

  it("shapes typing in the runner and stores the number", () => {
    const target = document.createElement("div");
    const model = mountSurvey(target, { survey: survey({ mask: { type: "currency", currency: "EUR" } }) }).model;
    const input = target.querySelector<HTMLInputElement>("input")!;
    type(input, "1234.5");
    expect(input.value).toBe("1,234.5");
    expect(model.snapshot.answers.q).toBe(1234.5);
    input.dispatchEvent(new Event("blur"));
    expect(input.value).toBe("1,234.50");
    expect(target.querySelector(".kv-mask-unit")?.textContent).toMatch(/€|EUR/);
    type(input, "");
    expect(model.snapshot.answers.q).toBeUndefined();
  });

  it("averages in the summary", () => {
    const s = survey({ mask: { type: "number" } });
    const r = (v: number) => ({ id: "x", surveyId: "s", createdAt: "x", answers: { q: v } as never });
    expect(summarizeResponses(s, [r(2), r(4)])[0]!.average).toBe(3);
  });
});

describe("time, date and phone", () => {
  it("checks times, and times in a range", () => {
    const s = survey({ inputType: "time", validators: [{ type: "range", min: "09:00", max: "17:30" }] });
    expect(issues(s, "12:30")).toEqual([]);
    expect(issues(s, "08:59")).toEqual(["Enter a time between 09:00 and 17:30."]);
    expect(issues(s, "25:00")).toEqual(["Enter a time."]);
    expect(issues(s, "9:00")).toEqual(["Enter a time."]);
    expect(parse({ inputType: "time", validators: [{ type: "range", min: "9am" }] }).success).toBe(false);
  });

  it("checks that a date is a real one", () => {
    const s = survey({ inputType: "date" });
    expect(issues(s, "2026-02-28")).toEqual([]);
    expect(issues(s, "2026-02-30")).toEqual(["Enter a date."]);
    expect(issues(s, "28/02/2026")).toEqual(["Enter a date."]);
    const range = survey({ inputType: "date", validators: [{ type: "range", min: "2026-01-01", max: "2026-12-31" }] });
    expect(issues(range, "2027-01-01")).toEqual(["Enter a date between 2026-01-01 and 2026-12-31."]);
  });

  it("normalizes and checks phone numbers", () => {
    expect(normalizePhone("0888 123-456", "359")).toBe("+359888123456");
    expect(normalizePhone("+359 (888) 123 456")).toBe("+359888123456");
    expect(normalizePhone("00359888123456")).toBe("+359888123456");
    expect(normalizePhone("0888123456")).toBe("0888123456");
    const s = survey({ inputType: "phone" });
    expect(issues(s, "+359888123456")).toEqual([]);
    expect(issues(s, "0888123456")).toEqual(["Enter a phone number with its country code, like +359 888 123 456."]);
    expect(issues(s, "+0123456789")).toHaveLength(1);
  });

  it("offers a country list and stores the international number", () => {
    const target = document.createElement("div");
    const model = mountSurvey(target, { survey: survey({ inputType: "phone", phone: { countries: ["BG", "DE"], defaultCountry: "DE" } }) }).model;
    const select = target.querySelector<HTMLSelectElement>(".kv-phone-country")!;
    const input = target.querySelector<HTMLInputElement>(".kv-phone input")!;
    expect(select.value).toBe("DE");
    type(input, "0151 2345678");
    expect(model.snapshot.answers.q).toBe("+491512345678");
    select.value = "BG";
    select.dispatchEvent(new Event("change"));
    expect(model.snapshot.answers.q).toBe("+3591512345678");
    type(input, "");
    expect(model.snapshot.answers.q).toBeUndefined();
  });

  it("types the whole number when there is no country list, and shows a stored one again", () => {
    const target = document.createElement("div");
    const model = mountSurvey(target, { survey: survey({ inputType: "phone" }) }).model;
    type(target.querySelector<HTMLInputElement>("input")!, "+49 151 2345678");
    expect(model.snapshot.answers.q).toBe("+491512345678");
    const again = document.createElement("div");
    mountSurvey(again, { survey: survey({ inputType: "phone", phone: { countries: ["BG", "DE"] } }), initialAnswers: { q: "+491512345678" } });
    expect(again.querySelector<HTMLSelectElement>(".kv-phone-country")!.value).toBe("DE");
    expect(again.querySelector<HTMLInputElement>(".kv-phone input")!.value).toBe("1512345678");
  });

  it("is checked by the schema", () => {
    expect(parse({ phone: { countries: ["BG"] } }).success).toBe(false);
    expect(parse({ inputType: "phone", phone: { countries: ["XX"] } }).success).toBe(false);
    expect(parse({ inputType: "phone", phone: { countries: ["BG"], defaultCountry: "DE" } }).success).toBe(false);
    expect(parse({ inputType: "phone", phone: { countries: ["BG", "DE"], defaultCountry: "DE" } }).success).toBe(true);
  });
});
