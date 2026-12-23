import { flushSync, mount, unmount } from "svelte";
import { describe, expect, it } from "vitest";
import { AuditLog } from "../src/lib/index.js";

const page = (actor: string, seq: number) =>
  new Response(
    JSON.stringify({
      items: [{ seq, at: "2026-12-23T10:00:00Z", actor, action: "response:delete", method: "DELETE", path: "/x", surveyId: null, status: 200, ip: "127.0.0.1", requestId: `r${seq}` }],
    }),
    { headers: { "content-type": "application/json" } },
  );

const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
  }
};

describe("AuditLog", () => {
  it("keeps the filtered entries when the unfiltered load arrives after them", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const fetch = async (url: string) => {
      if (url.includes("actor=alice")) return page("alice", 2);
      await held;
      return page("bob", 1);
    };

    const target = document.createElement("div");
    const view = mount(AuditLog, { target, props: { api: { baseUrl: "http://api.test", fetch: fetch as never } } });
    await settle();

    const input = target.querySelector<HTMLInputElement>("form input")!;
    input.value = "alice";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    target.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    expect(target.textContent).toContain("alice");

    release();
    await settle();
    expect(target.textContent).toContain("alice");
    expect(target.textContent).not.toContain("bob");
    unmount(view);
  });
});
