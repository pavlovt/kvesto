import { flushSync } from "svelte";
import { describe, expect, it } from "vitest";
import type { Survey } from "@kvesto/core";
import { validateDraft } from "../src/lib/doc/draft.js";
import { translate } from "../src/lib/labels.js";
import { mountEditor } from "../src/lib/index.js";

const survey = () => ({
  schemaVersion: 1 as const,
  id: "s",
  title: "S",
  pages: [
    {
      id: "p",
      elements: [
        { type: "text" as const, id: "q1", title: "Q1" },
        { type: "panel" as const, id: "g", title: "G", elements: [{ type: "text" as const, id: "q2", title: "Q2" }] },
      ],
    },
  ],
});

describe("validateDraft", () => {
  it("accepts a survey with pages, elements and unique ids, even one the schema refuses", () => {
    expect(validateDraft(survey(), translate)).toBeNull();
    expect(validateDraft({ pages: [] }, translate)).toBeNull();
    // Mid-edit states stay allowed: a missing title is the schema's business, not the draft's.
    expect(validateDraft({ id: "s", pages: [{ id: "p", elements: [{ type: "text", id: "q" }] }] }, translate)).toBeNull();
  });

  it("refuses what isn't a survey object", () => {
    for (const json of [null, [], 3, "x", {}, { pages: {} }]) expect(validateDraft(json, translate)).toMatch(/^Not applied/);
    expect(validateDraft({ pages: [{ id: "p" }] }, translate)).toContain("pages[0]");
    expect(validateDraft({ pages: [{ elements: [] }] }, translate)).toContain("pages[0]");
    expect(validateDraft({ pages: [{ id: "p", elements: [null] }] }, translate)).toContain("pages[0].elements[0]");
    expect(validateDraft({ pages: [{ id: "p", elements: [{ type: "text" }] }] }, translate)).toContain("pages[0].elements[0]");
    expect(validateDraft({ pages: [{ id: "p", elements: [{ type: "panel", id: "g" }] }] }, translate)).toContain("pages[0].elements[0]");
  });

  it("refuses duplicate element ids, also inside panels, and duplicate page ids", () => {
    const pasted = survey();
    pasted.pages[0]!.elements.push({ type: "text", id: "q1", title: "Again" });
    expect(validateDraft(pasted, translate)).toContain('"q1"');
    const nested = survey();
    nested.pages[0]!.elements[1]!.elements!.push({ type: "text", id: "q1", title: "Again" });
    expect(validateDraft(nested, translate)).toContain('"q1"');
    const pages = survey();
    pages.pages.push({ id: "p", elements: [] });
    expect(validateDraft(pages, translate)).toContain('"p"');
  });
});

describe("JSON tab drafts", () => {
  function setup() {
    const target = document.createElement("div");
    document.body.append(target);
    const changes: Survey[] = [];
    const editor = mountEditor(target, { survey: survey(), preview: false, view: "json", onchange: (s) => changes.push(s) });
    flushSync();
    // The JSON tab's textarea is made again when the tab is opened again.
    const textarea = () => target.querySelector("textarea")!;
    const type = (text: string) => {
      const textarea = target.querySelector("textarea")!;
      textarea.value = text;
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
      flushSync();
    };
    const tab = (name: string) => {
      [...target.querySelectorAll<HTMLButtonElement>("[role=tab]")].find((b) => b.textContent?.startsWith(name))!.click();
      flushSync();
    };
    return { target, changes, editor, textarea, type, tab };
  }

  it("keeps `{}` as a draft with the error shown, and the other tabs keep working", () => {
    const { target, changes, editor, textarea, type, tab } = setup();
    const before = changes.length;
    type("{}");
    expect(textarea().value).toBe("{}");
    expect(target.querySelector(".kv-editor-error")?.textContent).toMatch(/Not applied/);
    expect(changes).toHaveLength(before);
    expect(() => tab("Translations")).not.toThrow();
    expect(() => tab("Design")).not.toThrow();
    expect(target.textContent).toContain("Q1");
    editor.destroy();
  });

  it("keeps a pasted question with a duplicate id as a draft, and a fixed text applies", () => {
    const { target, changes, editor, textarea, type, tab } = setup();
    const pasted = survey();
    pasted.pages[0]!.elements.push({ type: "text", id: "q1", title: "Pasted" });
    const text = JSON.stringify(pasted, null, 2);
    type(text);
    expect(textarea().value).toBe(text);
    expect(target.querySelector(".kv-editor-error")?.textContent).toContain('"q1"');
    // Adding a question is refused while the draft is not applied.
    [...target.querySelectorAll<HTMLButtonElement>(".kv-editor-palette button")].find((b) => b.textContent === "rating")!.click();
    flushSync();
    expect(changes.at(-1)?.pages[0]?.elements).toHaveLength(2);
    expect(textarea().value).toBe(text);
    // The document still holds the last good survey.
    tab("Design");
    expect(target.textContent).not.toContain("Pasted");
    tab("JSON");
    pasted.pages[0]!.elements[2]!.id = "q3";
    type(JSON.stringify(pasted, null, 2));
    expect(target.querySelector(".kv-editor-error")).toBeNull();
    expect(changes.at(-1)?.pages[0]?.elements.map((e) => e.id)).toEqual(["q1", "g", "q3"]);
    expect(() => tab("Design")).not.toThrow();
    expect(target.textContent).toContain("Pasted");
    editor.destroy();
  });
});
