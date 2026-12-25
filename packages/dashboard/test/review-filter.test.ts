import { flushSync, mount, unmount } from "svelte";
import { describe, expect, it } from "vitest";
import { SurveyResults } from "../src/lib/index.js";

const settle = async () => {
  for (let i = 0; i < 3; i++) {
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
  }
};

const survey = {
  schemaVersion: 1,
  id: "poll",
  title: "Poll",
  settings: { reviewStatuses: ["escalated"] },
  pages: [{ id: "p", elements: [{ id: "color", type: "text", title: "Colour" }] }],
};
const response = (id: string) => ({ id, surveyId: "poll", createdAt: "2026-01-01T00:00:00Z", answers: { color: id }, status: "complete" });

/** A server whose list route answers a review filter with the ids it was given for it. */
function server(matches: Record<string, string[]>) {
  const calls: string[] = [];
  const fetch = (async (input: string) => {
    const url = new URL(input);
    calls.push(url.search);
    const key = [url.searchParams.get("review"), url.searchParams.get("assignee"), url.searchParams.get("tag")].join("|");
    if (key === "|bad|") return new Response(JSON.stringify({ error: "Nope" }), { status: 400 });
    const items = (matches[key] ?? []).map(response);
    return new Response(JSON.stringify({ items, total: items.length }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof globalThis.fetch;
  return { calls, api: { baseUrl: "http://kv.test/api", fetch } };
}

function open(api: ReturnType<typeof server>["api"]) {
  const target = document.createElement("div");
  document.body.append(target);
  const view = mount(SurveyResults, { target, props: { survey: survey as never, responses: ["a", "b", "c"].map(response) as never, api } });
  flushSync();
  const count = () => target.querySelector(".kv-dash-results > p.kv-dash-muted")!.textContent;
  const pick = async (selector: string, value: string, event = "change") => {
    const el = target.querySelector<HTMLInputElement | HTMLSelectElement>(selector)!;
    el.value = value;
    el.dispatchEvent(new Event(event, { bubbles: true }));
    await settle();
  };
  return { target, view, count, pick };
}

describe("review filter in the dashboard", () => {
  it("is only there with an API", () => {
    const target = document.createElement("div");
    const view = mount(SurveyResults, { target, props: { survey: survey as never, responses: [] as never } });
    flushSync();
    expect(target.querySelector(".kv-dash-review-filter")).toBeNull();
    unmount(view);
  });

  it("keeps the responses whose review matches, by status, assignee and tag", async () => {
    const s = server({ "approved||": ["a", "c"], "approved|ana|": ["c"], "||vip": ["b"] });
    const ui = open(s.api);
    expect(ui.count()).toBe("3 responses");
    expect(s.calls).toEqual([]);

    const status = ui.target.querySelector<HTMLSelectElement>(".kv-dash-filter-status")!;
    expect([...status.options].map((o) => o.value)).toEqual(["", "new", "in-review", "approved", "rejected", "escalated"]);
    // the names of the four are texts of the labels; a status of the survey has its id only
    expect([...status.options].map((o) => o.textContent)).toEqual(["Any status", "New", "In review", "Approved", "Rejected", "escalated"]);
    await ui.pick(".kv-dash-filter-status", "approved");
    expect(ui.count()).toBe("2 responses");
    expect(s.calls[0]).toContain("review=approved");

    await ui.pick(".kv-dash-filter-assignee", "ana");
    expect(ui.count()).toBe("1 response");

    await ui.pick(".kv-dash-filter-status", "");
    await ui.pick(".kv-dash-filter-assignee", "");
    await ui.pick(".kv-dash-filter-tag", "vip");
    expect(ui.count()).toBe("1 response");

    await ui.pick(".kv-dash-filter-tag", "");
    expect(ui.count()).toBe("3 responses");
    unmount(ui.view);
  });

  it("shows the server's refusal and keeps every response", async () => {
    const ui = open(server({}).api);
    await ui.pick(".kv-dash-filter-assignee", "bad");
    expect(ui.target.querySelector(".kv-dash-review-filter [role=alert]")!.textContent).toContain("Nope");
    expect(ui.count()).toBe("3 responses");
    unmount(ui.view);
  });
});
