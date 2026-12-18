import { flushSync, mount, unmount } from "svelte";
import { describe, expect, it } from "vitest";
import type { Survey, SurveyResponse } from "@kvesto/core";
import { ResponseTable } from "../src/lib/index.js";

const survey = { schemaVersion: 1, id: "s", title: "S", pages: [{ id: "p", elements: [{ id: "why", type: "text", title: "Why" }] }] } as unknown as Survey;
// Newest first, as the server sends them: "Reason 29" is the newest.
const all: SurveyResponse[] = Array.from({ length: 30 }, (_, i) => ({
  id: `r${29 - i}`,
  surveyId: "s",
  createdAt: new Date(Date.UTC(2026, 0, 1, 0, 30 - i)).toISOString(),
  answers: { why: `Reason ${String(29 - i).padStart(2, "0")}` },
})) as unknown as SurveyResponse[];

const settle = async () => {
  for (let i = 0; i < 3; i++) {
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
  }
};
const reasons = (target: HTMLElement) => [...target.querySelectorAll("tbody tr")].map((r) => /Reason \d+/.exec(r.textContent ?? "")?.[0]).filter(Boolean);

describe("ResponseTable of a server that pages", () => {
  it("shows no rows of the page it had while all of them load for another sort, then the whole sorted list", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const server = {
      total: 30,
      page: async (offset: number, limit: number) => all.slice(offset, offset + limit),
      all: async () => {
        await held;
        return all;
      },
    };
    const target = document.createElement("div");
    const view = mount(ResponseTable, { target, props: { survey, responses: [], server, pageSize: 25 } });
    await settle();
    expect(reasons(target)).toHaveLength(25);

    const why = [...target.querySelectorAll("th button")].find((b) => b.textContent?.includes("Why")) as HTMLButtonElement;
    why.click();
    await settle();
    // Not the first page again, re-sorted: that would show Reason 05 as the smallest while 00 to 04 are on their way.
    expect(reasons(target)).toEqual([]);

    release();
    await settle();
    expect(reasons(target)[0]).toBe("Reason 00");
    expect(reasons(target)).toHaveLength(25);
    unmount(view);
  });
});
