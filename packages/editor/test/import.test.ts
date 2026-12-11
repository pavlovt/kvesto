import { flushSync } from "svelte";
import { describe, expect, it } from "vitest";
import type { Survey } from "@kvesto/core";
import { mountEditor } from "../src/lib/index.js";

const settle = async () => {
  for (let i = 0; i < 10; i++) {
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
  }
};

function choose(input: HTMLInputElement, file: File) {
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

describe("importing a spreadsheet in the editor", () => {
  it("shows what was read and what was left out, and replaces the survey on request, keeping its id", async () => {
    const target = document.createElement("div");
    document.body.append(target);
    const changes: Survey[] = [];
    mountEditor(target, {
      survey: { schemaVersion: 1, id: "mine", title: "Mine", pages: [{ id: "p", elements: [{ id: "old", type: "text", title: "Old" }] }] },
      preview: false,
      view: "templates",
      onchange: (s) => changes.push(s),
    });
    flushSync();
    const csv = "Question,Type,Options\nYour name,text,\nFavourite colour,checkboxes,Red|Blue\nWhen?,warp,\n";
    choose(target.querySelector<HTMLInputElement>(".kv-import-file")!, new File([csv], "colours.csv", { type: "text/csv" }));
    await settle();
    const result = target.querySelector(".kv-import-result")!;
    expect(result.textContent).toContain("colours.csv read as a list of questions: 3 questions on 1 page.");
    expect(target.querySelector(".kv-import-issues")!.textContent).toContain('row 4: The type "warp" isn\'t known');
    expect(changes.at(-1)!.title).toBe("Mine"); // nothing changes until it is used

    target.querySelector<HTMLButtonElement>(".kv-import-use")!.click();
    flushSync();
    expect(changes.at(-1)).toMatchObject({ id: "mine", title: "Colours" });
    expect(changes.at(-1)!.pages[0]!.elements.map((e) => e.id)).toEqual(["your-name", "favourite-colour", "when"]);
    expect(target.textContent).toContain('Imported "Colours". Undo brings the previous survey back.');
    target.querySelector<HTMLButtonElement>(".kv-editor-undo")!.click();
    flushSync();
    expect(changes.at(-1)!.title).toBe("Mine");
  });

  it("says why a file can't be imported", async () => {
    const target = document.createElement("div");
    document.body.append(target);
    mountEditor(target, { preview: false, view: "templates" });
    flushSync();
    choose(target.querySelector<HTMLInputElement>(".kv-import-file")!, new File(["Owner\nana\n"], "list.csv"));
    await settle();
    expect(target.querySelector(".kv-import-error")!.textContent).toMatch(/^Could not import: No question column/);
    expect(target.querySelector(".kv-import-result")).toBeNull();
  });
});
