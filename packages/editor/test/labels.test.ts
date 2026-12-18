import { flushSync } from "svelte";
import { describe, expect, it } from "vitest";
import { memoryStorage } from "@kvesto/core";
import { PALETTE, describeCondition, mountEditor } from "../src/lib/index.js";
import { operatorLabel } from "../src/lib/doc/conditions.js";
import { describeTarget } from "../src/lib/doc/positions.js";
import { translate, translator } from "../src/lib/labels.js";
import { en, type EditorLabels } from "../src/lib/locales/en.js";
import { de } from "../src/lib/locales/de.js";

const buttons = (target: Element) => [...target.querySelectorAll("button")].map((b) => b.textContent);
const mount = (labels?: Partial<EditorLabels>) => {
  const target = document.createElement("div");
  document.body.append(target);
  const editor = mountEditor(target, { storage: memoryStorage(), view: "json", ...(labels ? { labels } : {}) });
  flushSync();
  return { target, editor };
};
const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("labels", () => {
  it("shows English without a labels prop", () => {
    const { target, editor } = mount();
    expect(buttons(target)).toContain("Save");
    expect(buttons(target)).toContain("Design");
    editor.destroy();
  });

  it("shows the texts of a labels object", () => {
    const { target, editor } = mount(de);
    expect(buttons(target)).toContain(de["editor.save"]);
    expect(buttons(target)).not.toContain("Save");
    expect(buttons(target)).not.toContain("Design");
    editor.destroy();
  });

  it("falls back to English for a key the object lacks", () => {
    const { "editor.save": _save, ...rest } = de;
    const { target, editor } = mount(rest);
    expect(buttons(target)).toContain("Save");
    expect(target.querySelector(".kv-editor-undo")?.textContent).toBe(de["editor.undo"]);
    editor.destroy();
  });

  it("names the undone step in the undo button's title, in the labels' language", () => {
    const { target, editor } = mount(de);
    const addPanel = [...target.querySelectorAll("button")].find((b) => b.textContent === de["palette.panel"])!;
    addPanel.click();
    flushSync();
    expect(target.querySelector(".kv-editor-undo")?.getAttribute("title")).toBe(de["editor.undoNamed"].replace("{action}", de["history.addPanel"]));
    editor.destroy();
  });

  it("has a German text for every English key, with the same placeholders", () => {
    expect(Object.keys(de).sort()).toEqual(Object.keys(en).sort());
    for (const key of Object.keys(en) as (keyof EditorLabels)[]) {
      expect(placeholders(de[key]), key).toEqual(placeholders(en[key]));
      expect(de[key].trim(), key).not.toBe("");
    }
  });

  it("has a text for every palette kind", () => {
    for (const { kind, label } of PALETTE) expect(en[`palette.${kind}` as keyof EditorLabels], kind).toBe(label);
  });

  it("fills placeholders and keeps unknown ones", () => {
    expect(translate("editor.undoNamed", { action: "Move" })).toBe("Undo Move");
    expect(translate("translations.placeholderMismatch")).toContain("{placeholder}");
  });

  it("picks the plural form of the language", () => {
    expect(translate.plural("generate.added", 1)).toBe("Added 1 suggested question. Undo takes it out.");
    expect(translate.plural("generate.added", 2)).toBe("Added 2 suggested questions. Undo takes them out.");
    const german = translator(() => de);
    expect(german.plural("generate.added", 1)).toBe(de["generate.added_one"].replace("{n}", "1"));
    expect(german.plural("generate.added", 2)).toBe(de["generate.added_other"].replace("{n}", "2"));
    // A partial object falls back to English for the plural keys it lacks.
    expect(translator(() => ({ lang: "de" })).plural("generate.added", 2)).toBe("Added 2 suggested questions. Undo takes them out.");
  });

  describe("helpers", () => {
    const survey = {
      schemaVersion: 1 as const,
      id: "s",
      title: "S",
      pages: [
        {
          id: "p",
          title: "About you",
          elements: [
            { id: "role", type: "single-choice" as const, title: "Role", choices: [{ value: "dev", label: "Developer" }] },
            { id: "age", type: "text" as const, title: "Age", inputType: "number" },
          ],
        },
      ],
    };
    const condition = { all: [{ question: "role", op: "eq" as const, value: "dev" }, { question: "age", op: "gte" as const, value: 18 }] };
    const german = translator(() => de);

    it("say conditions in English by default, exactly as before", () => {
      expect(describeCondition(survey, condition)).toBe('Role is "Developer" and Age is at least 18');
      expect(describeCondition(survey, { not: { question: "age", op: "empty" } })).toBe("not (Age is not answered)");
      expect(operatorLabel("notIn")).toBe("is none of");
    });

    it("say conditions in the language of the translator they are given", () => {
      expect(describeCondition(survey, condition, german)).toBe('Role ist "Developer" und Age ist mindestens 18');
      expect(describeCondition(survey, condition, german)).not.toBe(describeCondition(survey, condition));
      expect(operatorLabel("notIn", german)).toBe(de["conditions.op.notIn"]);
    });

    it("describe a drop target in English by default and in German with a German translator", () => {
      const target = { container: { page: "p" }, index: 1 };
      expect(describeTarget(survey, target)).toBe('before "Age" in page "About you"');
      expect(describeTarget(survey, target, german)).toBe('vor „Age“ (Seite „About you“)');
    });
  });
});
