import { flushSync } from "svelte";
import { describe, expect, it, vi } from "vitest";
import { memoryStorage, type Survey } from "@kvesto/core";
import { mountEditor, starterSurvey } from "../src/lib/index.js";

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("mountEditor", () => {
  it("renders the JSON, the live preview and saves to storage", async () => {
    const target = document.createElement("div");
    document.body.append(target);
    const storage = memoryStorage();
    const onsave = vi.fn();
    const editor = mountEditor(target, { storage, onsave, view: "json" });
    flushSync();

    const textarea = target.querySelector("textarea")!;
    expect(JSON.parse(textarea.value).id).toBe(starterSurvey.id);
    expect(target.querySelector(".kv-survey, form, .kv-question")).not.toBeNull();

    const save = [...target.querySelectorAll("button")].find((b) => b.textContent === "Save")!;
    save.click();
    await tick();
    flushSync();
    expect((await storage.loadSurvey(starterSurvey.id))?.title).toBe(starterSurvey.title);
    expect(onsave).toHaveBeenCalledOnce();
    editor.destroy();
    expect(target.innerHTML).toBe("");
  });

  it("adds questions, reports valid edits and flags invalid JSON", () => {
    const target = document.createElement("div");
    const changes: Survey[] = [];
    const survey = { schemaVersion: 1 as const, id: "s", title: "S", pages: [{ id: "p", elements: [] }] };
    mountEditor(target, { survey, preview: false, view: "json", onchange: (s) => changes.push(s) });
    flushSync();
    expect(target.querySelectorAll(".kv-editor-palette button")).toHaveLength(35); // one per question type, panel, repeating panel, text block, image, consent, phone, address and the four score presets
    expect(target.querySelector(".kv-editor-primary")).toBeNull(); // no Save without storage

    const rating = [...target.querySelectorAll("button")].find((b) => b.textContent === "rating")!;
    rating.click();
    flushSync();
    expect(changes.at(-1)?.pages[0]?.elements[0]?.type).toBe("rating");

    const panel = [...target.querySelectorAll("button")].find((b) => b.textContent === "panel")!;
    panel.click();
    flushSync();
    expect(changes.at(-1)?.pages[0]?.elements[1]).toEqual({ id: "panel1", type: "panel", title: "Group 1", elements: [] });

    const undo = target.querySelector<HTMLButtonElement>(".kv-editor-undo")!;
    const redo = target.querySelector<HTMLButtonElement>(".kv-editor-redo")!;
    expect(redo.disabled).toBe(true);
    undo.click();
    flushSync();
    expect(changes.at(-1)?.pages[0]?.elements).toHaveLength(1);
    expect(redo.disabled).toBe(false);
    redo.click();
    flushSync();
    expect(changes.at(-1)?.pages[0]?.elements).toHaveLength(2);

    // Ctrl+Z outside text fields undoes; inside the JSON it is left to the browser.
    target.querySelector(".kv-editor")!.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }));
    flushSync();
    expect(changes.at(-1)?.pages[0]?.elements).toHaveLength(1);

    const textarea = target.querySelector("textarea")!;
    textarea.value = JSON.stringify({ ...survey, title: "Typed" });
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    expect(changes.at(-1)?.title).toBe("Typed");
    undo.click();
    flushSync();
    expect(changes.at(-1)?.title).toBe("S");
    expect(JSON.parse(textarea.value).title).toBe("S");

    textarea.value = "{ nope";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    expect(target.querySelector(".kv-editor-error")?.textContent).toBeTruthy();
  });
});

describe("issues panel", () => {
  it("lists the lint issues of the survey and selects the element", () => {
    const target = document.createElement("div");
    document.body.append(target);
    const survey = {
      schemaVersion: 1 as const,
      id: "s",
      title: "S",
      pages: [{ id: "p", elements: [{ type: "image" as const, id: "pic", src: "https://example.com/a.png", alt: "" }] }],
    };
    const editor = mountEditor(target, { survey, preview: false, view: "issues" });
    flushSync();
    const items = target.querySelectorAll(".kv-issue");
    expect(items).toHaveLength(1);
    expect(items[0]!.getAttribute("data-rule")).toBe("image-alt");
    expect([...target.querySelectorAll("[role=tab]")].some((t) => t.textContent === "Issues (1)")).toBe(true);
    ([...items[0]!.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Show"))!).click();
    flushSync();
    expect(target.querySelector(".kv-issue")).toBeNull(); // back on the design tab
    editor.destroy();
  });

  it("warns about a property the format drops, with a did-you-mean and no Show button", () => {
    const target = document.createElement("div");
    document.body.append(target);
    const survey = {
      schemaVersion: 1 as const,
      id: "s",
      title: "S",
      pages: [{ id: "p", elements: [{ type: "text" as const, id: "q", title: "Q", isRequired: true }] }],
    } as unknown as Survey;
    const editor = mountEditor(target, { survey, preview: false, view: "issues" });
    flushSync();
    const items = target.querySelectorAll('.kv-issue[data-rule="unknown-property"]');
    expect(items).toHaveLength(1);
    expect(items[0]!.textContent).toContain('did you mean "required"');
    expect(items[0]!.textContent).toContain("pages.0.elements.0.isRequired");
    expect(items[0]!.querySelector("button")).toBeNull();
    expect(target.querySelector(".kv-issues-none")).toBeNull();
    expect([...target.querySelectorAll("[role=tab]")].some((t) => t.textContent === "Issues (1)")).toBe(true);
    editor.destroy();
  });

  it("lists a dropped property above the 'fix the errors first' text when the survey is invalid", () => {
    const target = document.createElement("div");
    document.body.append(target);
    const survey = { schemaVersion: 1, id: "s", pages: [{ id: "p", elements: [{ type: "text", id: "q", title: "Q", isRequired: true }] }] } as unknown as Survey;
    const editor = mountEditor(target, { survey, preview: false, view: "issues" });
    flushSync();
    expect(target.querySelectorAll('.kv-issue[data-rule="unknown-property"]')).toHaveLength(1);
    expect(target.querySelector(".kv-issues-none")?.textContent).toMatch(/Fix the errors/);
    editor.destroy();
  });
});
