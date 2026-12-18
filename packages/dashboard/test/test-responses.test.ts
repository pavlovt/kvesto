import { flushSync, mount, unmount } from "svelte";
import { describe, expect, it } from "vitest";
import { SurveyResults } from "../src/lib/index.js";

const settle = async () => {
  for (let i = 0; i < 3; i++) {
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
  }
};

const survey = { schemaVersion: 1, id: "poll", title: "Poll", pages: [{ id: "p", elements: [{ id: "color", type: "text", title: "Colour" }] }] };
const real = { id: "r1", surveyId: "poll", createdAt: "2026-01-01T00:00:00Z", answers: { color: "red" }, status: "complete" };
const fake = (id: string) => ({ id, surveyId: "poll", createdAt: "2026-01-02T00:00:00Z", answers: { color: "blue" }, status: "complete", meta: { test: true } });

/** A server that keeps two test responses, and records what it was asked. */
function server() {
  const calls: string[] = [];
  let tests = [fake("t1"), fake("t2")];
  const fetch = (async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const method = init.method ?? "GET";
    calls.push(method + " " + url.pathname + url.search);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (method === "GET" && url.pathname === "/api/surveys/poll/responses") return json({ items: tests, total: tests.length });
    if (method === "POST" && url.pathname === "/api/surveys/poll/test-responses") {
      const { count } = JSON.parse(String(init.body)) as { count: number };
      const made = Array.from({ length: count }, (_, i) => fake("n" + i));
      tests = [...tests, ...made];
      return json({ created: count, ids: made.map((m) => m.id) }, 201);
    }
    if (method === "DELETE" && url.pathname === "/api/surveys/poll/responses") {
      const deleted = tests.length;
      tests = [];
      return json({ deleted });
    }
    return json({ error: "nope" }, 404);
  }) as typeof globalThis.fetch;
  return { calls, api: { baseUrl: "http://kv.test/api/", fetch } };
}

function open(api?: ReturnType<typeof server>["api"]) {
  const target = document.createElement("div");
  document.body.append(target);
  const view = mount(SurveyResults, { target, props: { survey: survey as never, responses: [real] as never, ...(api ? { api } : {}) } });
  flushSync();
  const count = () => target.querySelector(".kv-dash-results > p.kv-dash-muted")!.textContent;
  const click = async (selector: string) => {
    target.querySelector<HTMLButtonElement>(selector)!.click();
    await settle();
  };
  return { target, view, count, click };
}

describe("test responses in the dashboard", () => {
  it("shows the controls only with an API", () => {
    const plain = open();
    expect(plain.target.querySelector(".kv-dash-test")).toBeNull();
    unmount(plain.view);
  });

  it("keeps test responses out of the results until they are shown", async () => {
    const s = server();
    const ui = open(s.api);
    expect(ui.count()).toBe("1 responses");
    expect(s.calls).toEqual([]);

    const toggle = ui.target.querySelector<HTMLInputElement>(".kv-dash-show-test")!;
    toggle.click();
    await settle();
    expect(s.calls).toEqual(["GET /api/surveys/poll/responses?test=only&status=all&limit=500&offset=0"]);
    expect(ui.count()).toBe("3 responses");
    expect(ui.target.querySelector(".kv-dash-test")!.textContent).toContain("2 test responses are included");

    toggle.click();
    await settle();
    expect(ui.count()).toBe("1 responses");
    unmount(ui.view);
  });

  it("fills with test data, reloads the shown ones and deletes them", async () => {
    const s = server();
    const ui = open(s.api);
    const amount = ui.target.querySelector<HTMLInputElement>(".kv-dash-test-count")!;
    amount.value = "5";
    amount.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    await ui.click(".kv-dash-fill-test");
    expect(s.calls).toEqual(["POST /api/surveys/poll/test-responses"]);
    expect(ui.target.querySelector(".kv-dash-test")!.textContent).toContain("Added 5 test responses");
    expect(ui.count()).toBe("1 responses");

    ui.target.querySelector<HTMLInputElement>(".kv-dash-show-test")!.click();
    await settle();
    expect(ui.count()).toBe("8 responses");

    await ui.click(".kv-dash-delete-test");
    expect(s.calls.at(-1)).toBe("DELETE /api/surveys/poll/responses?test=true");
    expect(ui.count()).toBe("1 responses");
    expect(ui.target.querySelector(".kv-dash-test")!.textContent).toContain("Deleted 7 test responses");
    unmount(ui.view);
  });

  it("shows the server's refusal", async () => {
    const api = { baseUrl: "http://kv.test/api", fetch: (async () => new Response(JSON.stringify({ error: "Needs survey:write" }), { status: 403 })) as typeof globalThis.fetch };
    const ui = open(api);
    await ui.click(".kv-dash-fill-test");
    expect(ui.target.querySelector(".kv-dash-test [role=alert]")!.textContent).toContain("Not allowed (403)");
    unmount(ui.view);
  });
});
