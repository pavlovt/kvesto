import { flushSync } from "svelte";
import { describe, expect, it } from "vitest";
import type { Survey, SurveyInput } from "@kvesto/core";
import { mountEditor } from "../src/lib/index.js";
import { SurveyDocument } from "../src/lib/doc/document.js";
import { describeTarget } from "../src/lib/doc/positions.js";
import { choicesOf, conditionSources, describeCondition } from "../src/lib/doc/conditions.js";
import { OutlineDrag } from "../src/lib/panels/drag.svelte.js";

const tr = (en: string, de: string) => ({ en, de });

const survey = {
  schemaVersion: 1,
  id: "s",
  title: tr("Survey", "Umfrage"),
  defaultLocale: "en",
  locales: ["en", "de"],
  settings: { quiz: { showScore: true } },
  pages: [
    {
      id: "p1",
      title: tr("First", "Erste"),
      elements: [
        {
          id: "role",
          type: "single-choice",
          title: tr("Role", "Rolle"),
          choices: [
            { value: "dev", label: tr("Developer", "Entwickler") },
            { value: "pm", label: tr("Manager", "Leiter") },
          ],
          feedback: { correct: tr("Right", "Richtig"), wrong: tr("Wrong", "Falsch") },
        },
        {
          id: "nick",
          type: "text",
          title: tr("Nickname", "Spitzname"),
        },
        {
          id: "map",
          type: "hotspot",
          title: "Map",
          image: "https://example.com/a.png",
          alt: "A map",
          regions: [{ shape: "rect", value: "a", label: tr("North", "Nord"), x: 1, y: 1, width: 5, height: 5 }],
        },
      ],
    },
  ],
} as unknown as SurveyInput;

function setup(options: { storage?: { saveSurvey: (s: Survey) => Promise<Survey> } } = {}) {
  const target = document.createElement("div");
  document.body.append(target);
  const changes: Survey[] = [];
  const editor = mountEditor(target, { survey, preview: false, onchange: (s) => changes.push(s), ...options });
  flushSync();
  const $ = <T extends Element = HTMLElement>(sel: string) => target.querySelector<T>(sel)!;
  const select = (id: string) => {
    $(`[data-outline="${id}"] .kv-outline-select`).click();
    flushSync();
  };
  const type = (input: HTMLInputElement, text: string) => {
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
  };
  const field = (label: string) =>
    [...target.querySelectorAll<HTMLLabelElement>(".kv-props label")].find((l) => l.querySelector("span")?.textContent?.trim() === label)!.querySelector("input")!;
  const find = (id: string) => {
    const els = changes.at(-1)!.pages.flatMap((p) => p.elements as unknown as Record<string, unknown>[]);
    return els.find((e) => e.id === id)!;
  };
  return { target, editor, $, select, type, field, find, changes };
}

describe("translated texts in the editor", () => {
  it("insert an answer keeps a translated title and its other languages", () => {
    const ui = setup();
    ui.select("nick");
    const pipe = ui.$<HTMLSelectElement>(".kv-props .kv-props-pipe");
    pipe.value = "role";
    pipe.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(ui.find("nick").title).toEqual({ en: "Nickname {role}", de: "Spitzname" });
    ui.editor.destroy();
  });

  it("editing a hotspot label changes one language only", () => {
    const ui = setup();
    ui.select("map");
    const input = ui.$<HTMLInputElement>(".kv-props-region input");
    expect(input.value).toBe("North");
    ui.type(input, "Top");
    const regions = ui.find("map").regions as { label: unknown }[];
    expect(regions[0]!.label).toEqual({ en: "Top", de: "Nord" });
    ui.editor.destroy();
  });

  it("editing quiz feedback shows the default language and keeps the others", () => {
    const ui = setup();
    ui.select("role");
    const right = ui.field("If right");
    expect(right.value).toBe("Right");
    ui.type(right, "Yes");
    expect((ui.find("role").feedback as { correct: unknown; wrong: unknown }).correct).toEqual({ en: "Yes", de: "Richtig" });
    expect(ui.field("If wrong").value).toBe("Wrong");
    ui.editor.destroy();
  });

  it("the outline shows a translated page title", () => {
    const ui = setup();
    expect(ui.$(".kv-outline-page-head strong").textContent).toBe("First");
    ui.editor.destroy();
  });

  it("the save message names a translated survey in words", async () => {
    const ui = setup({ storage: { saveSurvey: async (s) => s } });
    ui.$<HTMLButtonElement>(".kv-editor-primary").click();
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
    expect(ui.$("p.kv-editor-muted").textContent).toMatch(/^Saved "Survey" at /);
    ui.editor.destroy();
  });

  it("drag announcements use the default language of titles", () => {
    const doc = new SurveyDocument(survey);
    expect(describeTarget(doc.survey, { container: { page: "p1" }, index: 1 })).toBe('before "Nickname" in page "First"');
    const drag = new OutlineDrag(doc);
    expect(drag.moveSource("role")!.label).toBe("Role");
  });

  it("condition choices and descriptions use the default language", () => {
    const sources = conditionSources(survey, { element: "nick" });
    const role = sources.find((s) => s.id === "role")!;
    expect(role.label).toBe("Role");
    expect(choicesOf(role, "en").map((c) => c.label)).toEqual(["Developer", "Manager"]);
    expect(describeCondition(survey, { question: "role", op: "eq", value: "dev" })).toBe('Role is "Developer"');
  });
});
