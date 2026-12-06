// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { SurveySchema, isRtlLocale, mountSurvey } from "../src/index.js";

const survey = SurveySchema.parse({ schemaVersion: 1, id: "s", title: "S", pages: [{ id: "p", elements: [{ id: "q", type: "text", title: "Q" }] }] });
const dirOf = (locale: string) => {
  const target = document.createElement("div");
  mountSurvey(target, { survey, locale });
  return target.querySelector("form")!.getAttribute("dir");
};

describe("right-to-left", () => {
  it("knows which locales are written right to left", () => {
    for (const l of ["ar", "ar-EG", "he", "he-IL", "fa", "fa_IR", "ur", "ps", "yi", "ku-Arab", "AR"]) expect(isRtlLocale(l), l).toBe(true);
    for (const l of ["en", "bg", "de-AT", "ku", "ku-Latn", "", undefined]) expect(isRtlLocale(l), String(l)).toBe(false);
  });

  it("sets the direction of the form from the locale", () => {
    expect(dirOf("ar")).toBe("rtl");
    expect(dirOf("he-IL")).toBe("rtl");
    expect(dirOf("en")).toBe("ltr");
  });

  it("styles with logical properties only, so the layout mirrors", () => {
    const css = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");
    const physical = css.match(/(?:^|[\s"'{;])(?:-?(?:ml|mr|pl|pr)-|text-(?:left|right)\b|border-[lr]\b|border-[lr]-|rounded-[lr]\b|-?(?:left|right)-\[|margin-(?:left|right)|padding-(?:left|right)|text-align:\s*(?:left|right))/g);
    expect(physical).toBeNull();
  });
});
