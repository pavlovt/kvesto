import { flushSync, mount, unmount } from "svelte";
import { describe, expect, it } from "vitest";
import type { Survey, SurveyResponse } from "@kvesto/core";
import { ResponseTable } from "../src/lib/index.js";

const survey = { schemaVersion: 1, id: "s", title: "S", pages: [{ id: "p", elements: [{ id: "why", type: "text", title: "Why" }] }] } as unknown as Survey;
const make = (n: number): SurveyResponse[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `r${n - 1 - i}`,
    surveyId: "s",
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, n - i)).toISOString(),
    answers: { why: `Reason ${String(n - 1 - i).padStart(2, "0")}` },
  })) as unknown as SurveyResponse[];

const settle = async () => {
  for (let i = 0; i < 3; i++) {
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
  }
};

function setup(total: number) {
  const data = make(30);
  const calls: Array<number | undefined> = [];
  const server = {
    total,
    page: async (offset: number, limit: number) => data.slice(offset, offset + limit),
    all: async (limit?: number) => {
      calls.push(limit);
      return data;
    },
  };
  const target = document.createElement("div");
  const view = mount(ResponseTable, { target, props: { survey, responses: [], server, pageSize: 25 } });
  const sortWhy = async () => {
    await settle();
    const why = [...target.querySelectorAll("th button")].find((b) => b.textContent?.includes("Why")) as HTMLButtonElement;
    why.click();
    await settle();
  };
  return { target, view, calls, sortWhy };
}

describe("sorting a table of a server that pages (M93)", () => {
  it("asks for at most 1,000 responses to sort on a column, and says so when the list is longer", async () => {
    const { target, view, calls, sortWhy } = setup(5000);
    await sortWhy();
    expect(calls).toEqual([1000]);
    const notice = target.querySelector(".kv-dash-sort-limit");
    expect(notice?.textContent).toMatch(/^Sorted among the newest 1\D?000 responses of 5\D?000\.$/);
    expect(notice?.getAttribute("role")).toBe("status");
    unmount(view);
  });

  it("shows no notice when every response fits, or in the newest-first order", async () => {
    const small = setup(30);
    await small.sortWhy();
    expect(small.target.querySelector(".kv-dash-sort-limit")).toBeNull();
    unmount(small.view);

    const big = setup(5000);
    await settle();
    expect(big.calls).toEqual([]);
    expect(big.target.querySelector(".kv-dash-sort-limit")).toBeNull();
    unmount(big.view);
  });
});
