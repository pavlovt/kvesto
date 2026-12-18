import { describe, expect, it } from "vitest";
import * as runner from "../src/runner.js";

// Not importing ../src/index.js here: vitest isolates per file, so only the runner's own packs are loaded.
describe("runner entry", () => {
  it("starts with English only, and a pack can be added", async () => {
    expect(runner.labelsFor("bg").next).toBe("Next");
    runner.addLocalePack("bg", (await import("../src/locales/bg.js")).default);
    expect(runner.labelsFor("bg").next).toBe("Напред");
  });

  it("leaves out zod, the JSON Schema and the analytics and authoring code", () => {
    for (const name of ["z", "surveyJsonSchema", "lintSurvey", "summarizeResponses"]) {
      expect(name in runner).toBe(false);
    }
  });
});
