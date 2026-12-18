import { flushSync } from "svelte";
import { describe, expect, it } from "vitest";
import type { CommentStorage, LiveChange, SequencedChange, Survey, SurveyComment, SurveyInput, SyncAdapter } from "@kvesto/core";
import { mountEditor } from "../src/lib/index.js";

const survey: SurveyInput = {
  schemaVersion: 1,
  id: "s",
  title: "S",
  pages: [
    {
      id: "p1",
      elements: [
        { id: "name", type: "text", title: "Name" },
        { id: "role", type: "text", title: "Role" },
      ],
    },
  ],
};

const tick = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  flushSync();
};

/** Comments kept in memory, like the server would. */
function fakeComments(seed: Partial<SurveyComment>[] = []) {
  let n = 0;
  const make = (c: Partial<SurveyComment>): SurveyComment => ({
    id: `c${++n}`,
    surveyId: "s",
    elementId: null,
    parentId: null,
    text: "",
    authorId: "u1",
    authorName: "Ann",
    createdAt: `2026-01-01T10:00:${String(n).padStart(2, "0")}Z`,
    resolvedAt: null,
    ...c,
  });
  const list = seed.map(make);
  const storage: CommentStorage = {
    listComments: async () => list.map((c) => ({ ...c })),
    addComment: async (_s, input) => {
      const c = make({ elementId: input.elementId ?? null, parentId: input.parentId ?? null, text: input.text });
      list.push(c);
      return c;
    },
    updateComment: async (_s, id, patch) => {
      const c = list.find((x) => x.id === id)!;
      if (patch.text !== undefined) c.text = patch.text;
      if (patch.resolved !== undefined) c.resolvedAt = patch.resolved ? "2026-01-02T00:00:00Z" : null;
      return c;
    },
    removeComment: async (_s, id) => {
      list.splice(
        list.findIndex((x) => x.id === id),
        1,
      );
    },
  };
  return { list, storage };
}

function setup(props: Parameters<typeof mountEditor>[1] = {}) {
  const target = document.createElement("div");
  document.body.append(target);
  const changes: Survey[] = [];
  const editor = mountEditor(target, { survey, preview: false, onchange: (s) => changes.push(s), ...props });
  flushSync();
  const $ = <T extends Element = HTMLElement>(sel: string) => target.querySelector<T>(sel)!;
  const $$ = <T extends Element = HTMLElement>(sel: string) => [...target.querySelectorAll<T>(sel)];
  const type = (input: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
  };
  const tab = (name: string) => $$<HTMLButtonElement>("[role=tab]").find((b) => b.textContent === name);
  return { target, editor, changes, $, $$, type, tab };
}

describe("comments in the editor", () => {
  it("has no Comments tab without comment storage", () => {
    const ui = setup();
    expect(ui.tab("Comments")).toBeUndefined();
    expect(ui.$(".kv-props-comments")).toBeNull();
    ui.editor.destroy();
  });

  it("lists comments by element, and a click selects the element", async () => {
    const c = fakeComments([
      { elementId: "role", text: "Is this needed?" },
      { elementId: null, text: "Looks good overall" },
      { elementId: "gone", text: "On a deleted question" },
      { elementId: "role", text: "Done", resolvedAt: "2026-01-02T00:00:00Z" },
    ]);
    const ui = setup({ comments: c.storage, view: "comments" });
    await tick();
    const groups = ui.$$(".kv-comments-group");
    expect(groups.map((g) => g.dataset.element)).toEqual(["", "role", "gone"]);
    expect(groups[1]!.textContent).toContain("Is this needed?");
    expect(groups[1]!.textContent).not.toContain("Done");
    expect(groups[2]!.textContent).toContain("(deleted)");
    ui.$<HTMLInputElement>(".kv-comments-resolved").click();
    flushSync();
    expect(ui.$("[data-element='role']").textContent).toContain("Done");

    // One utility per property: they all have the same specificity, so a second one would win only by stylesheet order.
    const classes = ui.$("[data-element='role'] .kv-comments-element").className.split(/\s+/);
    expect(classes.filter((c) => c.startsWith("kv:text-"))).toHaveLength(1);
    expect(classes.filter((c) => c.startsWith("kv:font-"))).toHaveLength(1);
    ui.$<HTMLButtonElement>("[data-element='role'] .kv-comments-element").click();
    flushSync();
    expect(ui.tab("Design")!.getAttribute("aria-selected")).toBe("true");
    expect(ui.$(".kv-props-comments").textContent).toBe("1 open comment");
    ui.editor.destroy();
  });

  it("adds a comment on the selected element, replies, resolves, reopens and deletes", async () => {
    const c = fakeComments();
    const ui = setup({ comments: c.storage });
    await tick();
    expect(ui.$(".kv-props-comments")).toBeNull(); // nothing selected: the survey's properties
    ui.$<HTMLButtonElement>('[data-outline="name"] .kv-outline-select').click();
    flushSync();
    expect(ui.$(".kv-props-comments").textContent).toBe("Comment");
    ui.$<HTMLButtonElement>(".kv-props-comments").click();
    await tick();
    expect(ui.$(".kv-comments-new").textContent).toContain('Comment on "name"');
    ui.type(ui.$<HTMLTextAreaElement>(".kv-comments-text"), "Ask for the full name");
    ui.$<HTMLButtonElement>(".kv-comments-add").click();
    await tick();
    expect(c.list).toMatchObject([{ elementId: "name", parentId: null, text: "Ask for the full name" }]);
    expect(ui.$("[data-element='name']").textContent).toContain("Ask for the full name");

    ui.$<HTMLButtonElement>(".kv-comment-reply").click();
    flushSync();
    ui.type(ui.$<HTMLTextAreaElement>(".kv-comments-replytext"), "Agreed");
    ui.$<HTMLButtonElement>(".kv-comments-send").click();
    await tick();
    expect(c.list[1]).toMatchObject({ elementId: "name", parentId: c.list[0]!.id, text: "Agreed" });
    expect(ui.$(".kv-comments-replyitem").textContent).toContain("Agreed");

    ui.$<HTMLButtonElement>(".kv-comment-resolve").click();
    await tick();
    expect(c.list[0]!.resolvedAt).not.toBeNull();
    expect(ui.$(".kv-comments-empty").textContent).toBe("No open comments.");
    ui.$<HTMLInputElement>(".kv-comments-resolved").click();
    flushSync();
    expect(ui.$(".kv-comment-resolve").textContent).toBe("Reopen");
    ui.$<HTMLButtonElement>(".kv-comment-resolve").click();
    await tick();
    expect(c.list[0]!.resolvedAt).toBeNull();

    ui.$<HTMLButtonElement>(".kv-comments-replyitem .kv-comment-delete").click();
    await tick();
    expect(c.list).toHaveLength(1);
    ui.editor.destroy();
  });

  it("comments on the survey when nothing is selected, and shows errors", async () => {
    const c = fakeComments();
    c.storage.addComment = async () => {
      throw new Error("Forbidden");
    };
    const ui = setup({ comments: c.storage, view: "comments" });
    await tick();
    expect(ui.$(".kv-comments-new").textContent).toContain("Comment on the survey");
    ui.type(ui.$<HTMLTextAreaElement>(".kv-comments-text"), "Hi");
    ui.$<HTMLButtonElement>(".kv-comments-add").click();
    await tick();
    expect(ui.$(".kv-comments-error").textContent).toBe("Forbidden");
    ui.editor.destroy();
  });
});

describe("live editing in the editor", () => {
  it("sends edits, shows other editors' changes and a Live indicator", async () => {
    const sent: LiveChange[] = [];
    let listener: ((c: SequencedChange) => void) | undefined;
    let reset: (() => void) | undefined;
    let stopped = false;
    const live: SyncAdapter = {
      send: (change) => void sent.push(change),
      subscribe: (l, onReset) => {
        listener = l;
        reset = onReset;
        return () => (stopped = true);
      },
    };
    const ui = setup({ live, view: "json" });
    await tick();
    expect(ui.$(".kv-editor-live").textContent).toBe("Live");
    const json = ui.$<HTMLTextAreaElement>(".kv-editor-json");
    ui.type(json, JSON.stringify({ ...survey, title: "Mine" }));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.ops).toEqual([{ op: "survey", key: "title", value: "Mine" }]);

    listener!({ clientId: "other", changeId: "1", seq: 1, ops: [{ op: "element", id: "role", props: { title: "Job" } }] });
    flushSync();
    expect(ui.changes.at(-1)).toMatchObject({ title: "Mine", pages: [{ elements: [{ title: "Name" }, { title: "Job" }] }] });
    expect(ui.$<HTMLButtonElement>(".kv-editor-undo").disabled).toBe(false); // only the own edit is undoable
    ui.$<HTMLButtonElement>(".kv-editor-undo").click();
    flushSync();
    expect(ui.changes.at(-1)).toMatchObject({ title: "S", pages: [{ elements: [{ title: "Name" }, { title: "Job" }] }] });

    reset!();
    flushSync();
    expect(ui.$(".kv-editor-live").textContent).toBe("Out of sync");
    // Sharing stopped: later edits stay in this editor.
    expect(stopped).toBe(true);
    ui.type(json, JSON.stringify({ ...survey, title: "Local" }));
    expect(sent).toHaveLength(2);
    expect(ui.changes.at(-1)).toMatchObject({ title: "Local" });
    ui.editor.destroy();
  });

  it("shows Reconnecting while a change can't reach the server, and says when one is refused", async () => {
    let fail: unknown = new TypeError("Failed to fetch");
    const live: SyncAdapter = {
      send: async () => {
        if (fail) throw fail;
        return { seq: 1 };
      },
      subscribe: () => () => {},
    };
    const ui = setup({ live, view: "json" });
    await tick();
    ui.type(ui.$<HTMLTextAreaElement>(".kv-editor-json"), JSON.stringify({ ...survey, title: "Mine" }));
    await tick();
    expect(ui.$(".kv-editor-live").textContent).toBe("Reconnecting…");
    fail = undefined;
    await new Promise((resolve) => setTimeout(resolve, 1100));
    flushSync();
    expect(ui.$(".kv-editor-live").textContent).toBe("Live");
    fail = Object.assign(new Error("The survey would not be valid after this change"), { status: 422 });
    ui.type(ui.$<HTMLTextAreaElement>(".kv-editor-json"), JSON.stringify({ ...survey, title: "Refused" }));
    await tick();
    expect(ui.$(".kv-editor-live").textContent).toBe("Live");
    expect(ui.target.textContent).toContain("The server refused a change");
    ui.editor.destroy();
  });
});
