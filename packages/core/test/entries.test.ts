import * as schema from "@kvesto/schema";
import { describe, expect, it } from "vitest";
import * as index from "../src/index.js";
import * as runner from "../src/runner.js";

describe("entries", () => {
  it("the root entry exports everything @kvesto/schema does", () => {
    for (const key of Object.keys(schema)) expect(key in index, key).toBe(true);
  });

  it("every runner export is the same value in the root entry", () => {
    for (const [key, value] of Object.entries(runner)) expect((index as Record<string, unknown>)[key], key).toBe(value);
  });
});
