import { describe, expect, it } from "vitest";
import { exportTranslations, parseTranslations } from "../src/translations.js";

const survey = (title: string) =>
  ({ id: "s", defaultLocale: "en", locales: ["en", "de"], title: { en: title, de: title }, pages: [] }) as never;

describe("translations CSV formula safety", () => {
  it("neutralises formula cells and round-trips the original text", () => {
    for (const t of ["=1+1", "+1", "-2", "@x", "\tx", "'=x", "''+1", "plain", "'plain", "a=b"]) {
      const csv = exportTranslations(survey(t), "de", "csv");
      const lines = csv.split("\r\n");
      if (/^[=+\-@\t]/.test(t)) expect(csv).not.toMatch(/,[=+\-@]/);
      expect(Object.values(parseTranslations(csv, "csv"))).toContain(t);
      expect(lines.length).toBeGreaterThan(1);
    }
  });
});

describe("translations XLIFF parsing speed", () => {
  it("reads a large adversarial file quickly", () => {
    const evil = '<unit id="a">' + "<unit id=\"b\">".repeat(100000);
    const start = Date.now();
    parseTranslations(evil, "xliff");
    expect(Date.now() - start).toBeLessThan(500);
  });
  it("still reads units", () => {
    const x = '<unit id="k&amp;1"><segment><source>a</source><target>b &lt; c</target></segment></unit><unit id="e"><target></target></unit>';
    expect(parseTranslations(x, "xliff")).toEqual({ "k&1": "b < c" });
  });
});
