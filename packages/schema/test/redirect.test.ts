import { describe, expect, it } from "vitest";
import { redirectHostOf } from "../src/redirect.js";

describe("redirectHostOf", () => {
  it("reads the host of a plain https URL", () => {
    expect(redirectHostOf("https://Example.com:8080/a?b=1")).toBe("example.com:8080");
  });

  it("refuses a backslash or a percent sign in the host", () => {
    expect(redirectHostOf("https://example.com\\.evil.com/")).toBeNull();
    expect(redirectHostOf("https://example.com%2eevil.com/")).toBeNull();
    expect(redirectHostOf("https://evil.com%00.example.com/")).toBeNull();
  });
});
