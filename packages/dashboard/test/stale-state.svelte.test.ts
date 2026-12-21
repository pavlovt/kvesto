import { flushSync, mount, unmount } from "svelte";
import { describe, expect, it } from "vitest";
import { memoryStorage, type SurveyInput } from "@kvesto/core";
import { SurveyResults } from "../src/lib/index.js";
import Invitations from "../src/lib/Invitations.svelte";
import SharedReports from "../src/lib/SharedReports.svelte";
import ReviewPanel from "../src/lib/ReviewPanel.svelte";

const survey = (id: string): SurveyInput => ({
  schemaVersion: 1,
  id,
  title: `Survey ${id}`,
  pages: [{ id: "p", elements: [{ id: "q", type: "text", title: "Q" }] }],
});
const settle = async () => {
  for (let i = 0; i < 4; i++) {
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
  }
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const review = (note?: string) => ({ status: "new", assignee: null, tags: [], notes: note ? [{ id: "n", at: "2026-01-01T00:00", by: "me", text: note }] : [], decisions: [], pendingStep: null });
const typeInto = (el: HTMLInputElement, value: string) => {
  el.value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
};

describe("ReviewPanel", () => {
  const surveyDoc = survey("s") as never;
  it("keeps the typed note and shows the error when the request fails", async () => {
    const fetch = (async (_url: string, init: RequestInit = {}) => (init.method === "PATCH" ? json({ error: "boom" }, 500) : json(review()))) as typeof globalThis.fetch;
    const target = document.createElement("div");
    const view = mount(ReviewPanel, { target, props: { api: { baseUrl: "http://kv.test", fetch }, survey: surveyDoc, responseId: "a" } });
    await settle();
    const note = target.querySelector<HTMLInputElement>(".kv-dash-review-note")!;
    typeInto(note, "my note");
    target.querySelector<HTMLButtonElement>(".kv-dash-review-addnote-button")!.click();
    await settle();
    expect(target.querySelector<HTMLInputElement>(".kv-dash-review-note")!.value).toBe("my note");
    expect(target.querySelector(".kv-dash-error")).not.toBeNull();
    unmount(view);
  });

  it("ignores a late answer for the response that was open before", async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const fetch = (async (url: string) => {
      if (url.includes("/responses/a/")) {
        await held;
        return json(review("note of A"));
      }
      return json(review("note of B"));
    }) as typeof globalThis.fetch;
    const target = document.createElement("div");
    const props = $state({ api: { baseUrl: "http://kv.test", fetch }, survey: surveyDoc, responseId: "a" });
    const view = mount(ReviewPanel, { target, props });
    await settle();
    props.responseId = "b";
    await settle();
    expect(target.textContent).toContain("note of B");
    release();
    await settle();
    expect(target.textContent).toContain("note of B");
    expect(target.textContent).not.toContain("note of A");
    unmount(view);
  });
});

describe("Invitations and SharedReports", () => {
  it("reload for the new survey when surveyId changes", async () => {
    for (const [Component, open, extra] of [
      [Invitations, ".kv-dash-invitations-open", {}],
      [SharedReports, ".kv-dash-share-open", { config: {} }],
    ] as const) {
      const urls: string[] = [];
      const fetch = (async (url: string) => {
        urls.push(url);
        return json({ items: [] });
      }) as typeof globalThis.fetch;
      const target = document.createElement("div");
      const props = $state({ api: { baseUrl: "http://kv.test", fetch }, surveyId: "one", ...extra });
      const view = mount(Component as never, { target, props });
      target.querySelector<HTMLButtonElement>(open)!.click();
      await settle();
      props.surveyId = "two";
      await settle();
      expect(urls.some((u) => u.includes("/surveys/one/"))).toBe(true);
      expect(urls.at(-1)).toContain("/surveys/two/");
      unmount(view);
    }
  });
});

describe("SurveyResults", () => {
  it("resets its filters when the survey changes", async () => {
    const memory = memoryStorage();
    await memory.saveSurvey(survey("one") as never);
    await memory.saveSurvey(survey("two") as never);
    const target = document.createElement("div");
    const props = $state({ storage: memory, surveyId: "one" });
    const view = mount(SurveyResults, { target, props });
    await settle();
    const from = () => target.querySelector<HTMLInputElement>("input[type=date]")!;
    from().value = "2026-01-01";
    from().dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect(from().value).toBe("2026-01-01");
    props.surveyId = "two";
    await settle();
    expect(from().value).toBe("");
    unmount(view);
  });
});
