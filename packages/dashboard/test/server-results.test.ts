import { flushSync, mount, unmount } from "svelte";
import { describe, expect, it, vi } from "vitest";
import { registerQuestionType, summarizeResponses, unregisterQuestionType, type ResultsSummary, type Survey, type SurveyResponse } from "@kvesto/core";
import { SurveyResults } from "../src/lib/index.js";

const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
  }
};

const survey = {
  schemaVersion: 1,
  id: "poll",
  title: "Poll",
  settings: { quiz: { passMark: 0.5 } },
  hiddenFields: ["src"],
  pages: [{ id: "p", elements: [{ id: "score", type: "rating", title: "Score", min: 1, max: 5 }] }],
} as unknown as Survey;

const response = (i: number, score: number): SurveyResponse => ({ id: `r${i}`, surveyId: "poll", createdAt: `2026-01-0${i}T00:00:00Z`, answers: { score } });
const rows = [response(1, 5), response(2, 3)];

/** What the server would answer: a fixed summary, whatever the responses really are. */
const fixed: ResultsSummary = {
  total: 7,
  questions: summarizeResponses(survey, rows),
  completion: { started: 8, completed: 7, rate: 7 / 8, reached: [{ id: "score", title: "Score", count: 7 }] },
  scores: { n: 5, average: 70, passRate: 80, distribution: [{ score: 2, count: 5 }] },
  flagged: 2,
  hidden: { src: ["mail", "web"] },
};

function open(overrides: Record<string, unknown> = {}) {
  const storage = {
    loadSurvey: vi.fn(async () => survey),
    listResponses: vi.fn(async () => {
      throw new Error("listResponses must not be called");
    }),
    loadSummary: vi.fn(async () => fixed),
    listResponsesPage: vi.fn(async () => ({ items: rows, total: 7 })),
    ...overrides,
  };
  const target = document.createElement("div");
  document.body.append(target);
  const view = mount(SurveyResults, { target, props: { storage: storage as never, surveyId: "poll" } });
  return { storage, target, view };
}

describe("the dashboard with a server that summarizes", () => {
  it("shows the server's numbers and never loads every response", async () => {
    const { storage, target, view } = open();
    await settle();
    expect(target.querySelector(".kv-dash-results > p.kv-dash-muted")!.textContent).toBe("7 responses");
    expect(target.querySelector(".kv-dash-completion")!.textContent).toContain("7 of 8 started responses were completed (88%)");
    expect(target.querySelector(".kv-dash-scores")!.textContent).toContain("Average 70% over 5 scored responses, 80% passed");
    expect(target.textContent).toContain("Average: 4.0");
    expect(target.querySelector(".kv-dash-toggle .kv-dash-leave-out")).not.toBeNull();
    expect(target.textContent).toContain("Leave out 2 flagged responses");
    expect(storage.listResponses).not.toHaveBeenCalled();
    expect(storage.loadSummary).toHaveBeenCalledWith("poll", expect.objectContaining({ status: "complete", test: "exclude" }));
    unmount(view);
  });

  it("asks again with the filters that change", async () => {
    const { storage, target, view } = open();
    await settle();
    const from = target.querySelector<HTMLInputElement>('input[type="date"]')!;
    from.value = "2026-01-02";
    from.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect(storage.loadSummary).toHaveBeenLastCalledWith("poll", expect.objectContaining({ from: "2026-01-02" }));

    const partial = target.querySelector<HTMLInputElement>(".kv-dash-completion input[type=checkbox]")!;
    partial.click();
    await settle();
    expect(storage.loadSummary).toHaveBeenLastCalledWith("poll", expect.objectContaining({ status: "all", from: "2026-01-02" }));

    const leave = target.querySelector<HTMLInputElement>(".kv-dash-leave-out")!;
    leave.click();
    await settle();
    expect(storage.loadSummary).toHaveBeenLastCalledWith("poll", expect.objectContaining({ unflagged: true }));
    // The switch stays, so it can be turned off again.
    expect(target.querySelector(".kv-dash-leave-out")).not.toBeNull();
    unmount(view);
  });

  it("shows a refused summary next to the filters and keeps the page", async () => {
    const { target, view } = open({ loadSummary: vi.fn().mockResolvedValueOnce(fixed).mockRejectedValue(new Error("Filtering on a personal (pii) question needs response:read-pii")) });
    await settle();
    const from = target.querySelector<HTMLInputElement>('input[type="date"]')!;
    from.value = "2026-01-02";
    from.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect(target.querySelector(".kv-dash-filters [role=alert]")!.textContent).toContain("response:read-pii");
    expect(target.querySelector("h1")!.textContent).toBe("Poll");
    unmount(view);
  });
});

describe("reading every response only when something needs it", () => {
  /** A list that comes in two pages. */
  const twoPages = () =>
    vi.fn(async (_id: string, q?: { cursor?: string }) => (q?.cursor ? { items: [rows[1]!], total: 2 } : { items: [rows[0]!], total: 2, nextCursor: "c1" }));

  it("pages through the filtered responses for the Analysis view", async () => {
    const listResponsesPage = twoPages();
    const { storage, target, view } = open({ listResponsesPage });
    await settle();
    expect(listResponsesPage).not.toHaveBeenCalled();
    [...target.querySelectorAll<HTMLButtonElement>(".kv-dash-views button")].find((b) => b.textContent === "Analysis")!.click();
    await settle();
    expect(listResponsesPage).toHaveBeenCalledTimes(2);
    expect(listResponsesPage).toHaveBeenNthCalledWith(1, "poll", expect.objectContaining({ status: "complete", test: "exclude", limit: 500 }));
    expect(listResponsesPage).toHaveBeenNthCalledWith(2, "poll", expect.objectContaining({ cursor: "c1" }));
    expect(storage.listResponses).not.toHaveBeenCalled();
    unmount(view);
  });

  it("reads every response for a download, not only the shown page", async () => {
    const listResponsesPage = twoPages();
    const created = vi.fn(() => "blob:test");
    Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() });
    const { target, view } = open({ listResponsesPage });
    await settle();
    [...target.querySelectorAll<HTMLButtonElement>(".kv-dash-exports button")].find((b) => b.textContent === "CSV")!.click();
    await settle();
    expect(listResponsesPage).toHaveBeenCalledTimes(2);
    expect(created).toHaveBeenCalledTimes(1);
    unmount(view);
  });

  it("fills in the summary of a question type only the browser knows", async () => {
    const mood = {
      schemaVersion: 1,
      id: "mood",
      title: "Mood",
      pages: [{ id: "p", elements: [{ id: "m", type: "x-mood", title: "Mood" }] }],
    } as unknown as Survey;
    const moods = [{ ...response(1, 0), answers: { m: "happy" } }, { ...response(2, 0), answers: { m: "sad" } }];
    const remote: ResultsSummary = { ...fixed, scores: null, questions: summarizeResponses(mood, moods) };
    expect(remote.questions[0]!.counts).toBeUndefined();
    registerQuestionType({
      type: "x-mood",
      summarize: (_q, values) => ({ counts: [{ value: "happy", label: "Happy faces", count: values.filter((v) => v === "happy").length }] }),
    });
    try {
      const { target, view } = open({ loadSurvey: vi.fn(async () => mood), loadSummary: vi.fn(async () => remote), listResponsesPage: vi.fn(async () => ({ items: moods, total: 2 })) });
      await settle();
      expect(target.textContent).toContain("Happy faces");
      unmount(view);
    } finally {
      unregisterQuestionType("x-mood");
    }
  });
});

describe("the table pages on the server", () => {
  const many = (count: number) => Array.from({ length: count }, (_, i) => response(i + 1, (i % 5) + 1));
  const pageOf = vi.fn(async (_id: string, q?: { limit?: number; offset?: number }) => {
    const all = many(60);
    const offset = q?.offset ?? 0;
    return { items: all.slice(offset, offset + (q?.limit ?? 50)), total: 60 };
  });
  const tab = (target: HTMLElement, name: string) => [...target.querySelectorAll<HTMLButtonElement>(".kv-dash-views button")].find((b) => b.textContent === name)!.click();

  it("asks for one page at a time, with the filters", async () => {
    pageOf.mockClear();
    const { target, view } = open({ listResponsesPage: pageOf, loadSummary: vi.fn(async () => ({ ...fixed, total: 60 })) });
    await settle();
    tab(target, "Table");
    await settle();
    expect(pageOf).toHaveBeenCalledTimes(1);
    expect(pageOf).toHaveBeenLastCalledWith("poll", expect.objectContaining({ status: "complete", test: "exclude", limit: 25, offset: 0 }));
    expect(target.querySelectorAll(".kv-dash-table tbody tr")).toHaveLength(25);
    expect(target.querySelector(".kv-dash-pager")!.textContent).toContain("1 of 3");
    [...target.querySelectorAll<HTMLButtonElement>(".kv-dash-pager button")].find((b) => b.textContent === "Next")!.click();
    await settle();
    expect(pageOf).toHaveBeenLastCalledWith("poll", expect.objectContaining({ limit: 25, offset: 25 }));
    expect(target.querySelector(".kv-dash-pager")!.textContent).toContain("2 of 3");
    unmount(view);
  });

  it("reads every response once to sort on a question column", async () => {
    pageOf.mockClear();
    const { target, view } = open({ listResponsesPage: pageOf, loadSummary: vi.fn(async () => ({ ...fixed, total: 60 })) });
    await settle();
    tab(target, "Table");
    await settle();
    pageOf.mockClear();
    [...target.querySelectorAll<HTMLButtonElement>(".kv-dash-table thead button")].find((b) => b.textContent === "Score")!.click();
    await settle();
    expect(pageOf).toHaveBeenCalledTimes(1);
    expect(pageOf).toHaveBeenCalledWith("poll", expect.objectContaining({ limit: 500 }));
    // The sorted rows are still shown a page at a time.
    expect(target.querySelectorAll(".kv-dash-table tbody tr")).toHaveLength(25);
    expect(target.querySelector(".kv-dash-pager")!.textContent).toContain("1 of 3");
    unmount(view);
  });
});
