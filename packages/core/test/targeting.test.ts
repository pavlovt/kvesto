import { describe, expect, it } from "vitest";
import { canShow, inSample, matchesAnyTrigger, matchesTrigger, wildcardMatch } from "../src/index.js";

describe("targeting", () => {
  it("matches wildcards without regular expressions", () => {
    expect(wildcardMatch("/pricing*", "/pricing/team")).toBe(true);
    expect(wildcardMatch("*/app/*", "https://x.com/app/home")).toBe(true);
    expect(wildcardMatch("a*b*c", "abc")).toBe(true);
    expect(wildcardMatch("a*b*c", "acb")).toBe(false);
    expect(wildcardMatch("ab*ba", "aba")).toBe(false);
    expect(wildcardMatch("a.c", "abc")).toBe(false); // a dot is a dot
    expect(wildcardMatch("(", "(")).toBe(true);
  });

  it("fires on an event, a url and a segment", () => {
    expect(matchesTrigger({ type: "event", name: "checkout" }, { event: "checkout" })).toBe(true);
    expect(matchesTrigger({ type: "event", name: "checkout" }, { event: "cart" })).toBe(false);
    expect(matchesTrigger({ type: "url", match: "/pricing*" }, { url: "https://example.com/pricing?x=1" })).toBe(true);
    expect(matchesTrigger({ type: "url", match: "https://example.com/*" }, { url: "https://example.com/a" })).toBe(true);
    expect(matchesTrigger({ type: "url", match: "/pricing*" }, { url: "https://example.com/home" })).toBe(false);
    expect(matchesTrigger({ type: "url", match: "/x" }, {})).toBe(false);
    expect(matchesTrigger({ type: "segment", name: "pro" }, { segments: ["free", "pro"] })).toBe(true);
    expect(matchesTrigger({ type: "segment", name: "pro" }, { segments: [] })).toBe(false);
    expect(matchesAnyTrigger({ triggers: [{ type: "event", name: "a" }, { type: "segment", name: "b" }] }, { segments: ["b"] })).toBe(true);
  });

  it("samples the same users every time, at about the right share", () => {
    expect(inSample(undefined, "u", "s")).toBe(true);
    expect(inSample(0, "u", "s")).toBe(false);
    expect(inSample(1, "u", "s")).toBe(true);
    const users = Array.from({ length: 2000 }, (_, i) => `user-${i}`);
    const share = users.filter((u) => inSample(0.25, u, "s")).length / users.length;
    expect(share).toBeGreaterThan(0.21);
    expect(share).toBeLessThan(0.29);
    const pick = (seed: string) => users.map((u) => inSample(0.5, u, "s", seed));
    expect(pick("a")).toEqual(pick("a"));
    expect(pick("a")).not.toEqual(pick("b"));
  });

  it("applies the frequency rules", () => {
    const day = 86_400_000;
    const t = { triggers: [{ type: "event" as const, name: "e" }], maxShows: 2, everyDays: 7, waitDays: 3 };
    expect(canShow(t, { firstSeenAt: 0 }, 2 * day)).toBe(false); // still waiting
    expect(canShow(t, { firstSeenAt: 0 }, 3 * day)).toBe(true);
    expect(canShow(t, { shown: 1, lastShownAt: 3 * day, firstSeenAt: 0 }, 5 * day)).toBe(false); // shown 2 days ago
    expect(canShow(t, { shown: 1, lastShownAt: 3 * day, firstSeenAt: 0 }, 10 * day)).toBe(true);
    expect(canShow(t, { shown: 2, lastShownAt: 0, firstSeenAt: 0 }, 100 * day)).toBe(false); // used up
    expect(canShow(t, { neverAgain: true }, 100 * day)).toBe(false);
  });
});
