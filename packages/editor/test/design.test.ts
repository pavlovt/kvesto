import { flushSync } from "svelte";
import { describe, expect, it } from "vitest";
import { memoryStorage, registerQuestionType, unregisterQuestionType, type Survey, type SurveyInput } from "@kvesto/core";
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
        { id: "role", type: "single-choice", title: "Role", choices: [{ value: "dev", label: "Dev" }] },
        { id: "box", type: "panel", title: "Box", elements: [{ id: "inner", type: "boolean", title: "Inner" }] },
      ],
    },
  ],
};

const tick = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  flushSync();
};

function setup(preview = true) {
  const target = document.createElement("div");
  document.body.append(target);
  const changes: Survey[] = [];
  const editor = mountEditor(target, { survey, preview, onchange: (s) => changes.push(s) });
  flushSync();
  const $ = <T extends Element = HTMLElement>(sel: string) => target.querySelector<T>(sel)!;
  const $$ = <T extends Element = HTMLElement>(sel: string) => [...target.querySelectorAll<T>(sel)];
  const type = (input: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
  };
  const last = () => changes.at(-1)!;
  return { target, editor, changes, $, $$, type, last };
}

type UI = ReturnType<typeof setup>;

const select = (ui: UI, id: string) => {
  ui.$(`[data-outline="${id}"] .kv-outline-select`).click();
  flushSync();
};
const field = (ui: UI, label: string) =>
  ui.$$<HTMLLabelElement>(".kv-props label").find((l) => l.textContent?.trim().startsWith(label))!.querySelector("input")!;

describe("design view", () => {
  it("shows the outline, including panels, and survey properties without a selection", () => {
    const ui = setup(false);
    expect(ui.$$("[data-outline]").map((el) => el.dataset.outline)).toEqual(["name", "role", "box", "inner"]);
    expect(ui.$(".kv-props h3").textContent).toBe("Survey");
    ui.type(field(ui, "Title"), "New title");
    expect(ui.last().title).toBe("New title");
    ui.editor.destroy();
  });

  it("edits the selected question through the property panel", () => {
    const ui = setup(false);
    select(ui, "name");
    expect(ui.$(".kv-props h3").textContent).toBe("Question · text");
    ui.type(field(ui, "Title"), "Full name");
    expect(ui.last().pages[0]!.elements[0]).toMatchObject({ id: "name", title: "Full name" });
    field(ui, "Required").click();
    flushSync();
    expect(ui.last().pages[0]!.elements[0]).toMatchObject({ required: true });

    // Renames happen on change; a taken id is refused with a message.
    const id = ui.$<HTMLInputElement>(".kv-props-id");
    const rename = (value: string) => {
      id.value = value;
      id.dispatchEvent(new Event("input", { bubbles: true }));
      id.dispatchEvent(new Event("change", { bubbles: true }));
      flushSync();
    };
    rename("role");
    expect(ui.$(".kv-props-error").textContent).toMatch(/already used/);
    rename("fullName");
    expect(ui.last().pages[0]!.elements[0]!.id).toBe("fullName");
    expect(ui.$('[data-outline="fullName"]').classList.contains("kv-outline-selected")).toBe(true);
    ui.editor.destroy();
  });

  it("edits choices and adds validators", () => {
    const ui = setup(false);
    select(ui, "role");
    ui.$<HTMLButtonElement>(".kv-choice-add").click();
    flushSync();
    const role = () => ui.last().pages[0]!.elements[1] as unknown as { choices: { value: string; label: string }[] };
    expect(role().choices).toEqual([
      { value: "dev", label: "Dev" },
      { value: "option2", label: "Option 2" },
    ]);
    ui.type(ui.$$<HTMLInputElement>(".kv-choice-label")[1]!, "PM");
    expect(role().choices[1]!.label).toBe("PM");

    select(ui, "name");
    const add = ui.$<HTMLSelectElement>(".kv-validator-add select");
    expect([...add.options].map((o) => o.value)).toEqual(["", "pattern", "length", "email", "url", "expression", "custom"]);
    add.value = "length";
    add.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    ui.$<HTMLButtonElement>(".kv-validator-add button").click();
    flushSync();
    expect((ui.last().pages[0]!.elements[0] as unknown as { validators: unknown }).validators).toEqual([
      { type: "length", max: 100 },
    ]);
    ui.editor.destroy();
  });

  it("sets Other, columns and the exclusive option on a choice question", () => {
    const ui = setup(false);
    select(ui, "role");
    const role = () => ui.last().pages[0]!.elements[1] as unknown as { other?: { label?: string; required?: boolean }; columns?: number };
    const check = (text: string) => ui.$$<HTMLInputElement>(".kv-props-check input").find((i) => i.parentElement?.textContent?.includes(text))!;
    const toggle = (input: HTMLInputElement) => {
      input.checked = true;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      flushSync();
    };
    toggle(check("Offer"));
    expect(role().other).toEqual({});
    ui.type(field(ui, "Other label"), "Something else");
    expect(role().other).toEqual({ label: "Something else" });
    toggle(check("The text is required"));
    expect(role().other).toEqual({ label: "Something else", required: true });
    ui.type(field(ui, "Columns"), "2");
    expect(role().columns).toBe(2);
    // "None of the above" is only offered on multiple choice.
    expect(ui.$$(".kv-choice-exclusive")).toHaveLength(0);
    ui.editor.destroy();
  });

  it("switches a question to a shared list and back", () => {
    const target = document.createElement("div");
    document.body.append(target);
    const changes: Survey[] = [];
    const editor = mountEditor(target, {
      survey: {
        ...survey,
        choiceLists: { sizes: [{ value: "s", label: "Small" }] },
        pages: [{ id: "p1", elements: [{ id: "size", type: "dropdown", title: "Size", choices: [{ value: "x", label: "X" }] }] }],
      },
      preview: false,
      onchange: (s) => changes.push(s),
    });
    flushSync();
    target.querySelector<HTMLElement>('[data-outline="size"] .kv-outline-select')!.click();
    flushSync();
    const button = (text: string) => [...target.querySelectorAll<HTMLButtonElement>(".kv-props button")].find((b) => b.textContent === text)!;
    const choices = () => (changes.at(-1)!.pages[0]!.elements[0] as unknown as { choices: unknown }).choices;
    button("Use a shared list").click();
    flushSync();
    expect(choices()).toEqual({ list: "sizes" });
    button("Write the choices here instead").click();
    flushSync();
    expect(choices()).toEqual([{ value: "s", label: "Small" }]);
    editor.destroy();
  });

  it("reorders, duplicates and deletes from the outline, with undo", () => {
    const ui = setup(false);
    const button = (id: string, title: string) =>
      ui.$(`[data-outline="${id}"] > .kv-outline-row`).querySelector<HTMLButtonElement>(`[title="${title}"]`)!;
    const ids = () => ui.last().pages[0]!.elements.map((e) => e.id);
    button("role", "Move up").click();
    flushSync();
    expect(ids()).toEqual(["role", "name", "box"]);
    button("inner", "Duplicate").click();
    flushSync();
    expect(ui.$$("[data-outline]").map((el) => el.dataset.outline)).toEqual(["role", "name", "box", "inner", "inner2"]);
    button("box", "Delete").click();
    flushSync();
    expect(ids()).toEqual(["role", "name"]);
    ui.$<HTMLButtonElement>(".kv-editor-undo").click();
    flushSync();
    expect(ids()).toEqual(["role", "name", "box"]);
    ui.$<HTMLButtonElement>(".kv-outline-add-page").click();
    flushSync();
    expect(ui.$$("[data-page]")).toHaveLength(2);
    ui.editor.destroy();
  });

  it("adds palette items into the selected panel", () => {
    const ui = setup(false);
    select(ui, "box");
    ui.$$<HTMLButtonElement>(".kv-editor-palette button").find((b) => b.textContent?.trim() === "rating")!.click();
    flushSync();
    const box = ui.last().pages[0]!.elements[2] as unknown as { elements: { type: string }[] };
    expect(box.elements.map((e) => e.type)).toEqual(["boolean", "rating"]);
    ui.editor.destroy();
  });

  it("selects by clicking the preview and highlights the selection", async () => {
    const ui = setup(true);
    await tick();
    ui.$('.kv-preview [data-question="role"]').click();
    flushSync();
    await tick();
    expect(ui.$(".kv-props h3").textContent).toBe("Question · single-choice");
    expect(ui.$('.kv-preview [data-question="role"]').classList.contains("kv-editor-selected")).toBe(true);
    ui.editor.destroy();
  });

  it("switches to the JSON view and back", () => {
    const ui = setup(false);
    ui.$$<HTMLButtonElement>(".kv-editor-tabs button")[1]!.click();
    flushSync();
    expect(JSON.parse(ui.$<HTMLTextAreaElement>("textarea").value).id).toBe("s");
    ui.$$<HTMLButtonElement>(".kv-editor-tabs button")[0]!.click();
    flushSync();
    expect(ui.$(".kv-outline")).not.toBeNull();
    ui.editor.destroy();
  });
});

describe("calculated values in the editor", () => {
  it("adds a computed question, variables, read-only and default settings, and expression rules", () => {
    const ui = setup(false);
    ui.$$<HTMLButtonElement>(".kv-editor-palette button").find((b) => b.textContent?.trim() === "computed")!.click();
    flushSync();
    const computed = ui.last().pages[0]!.elements.find((e) => e.type === "computed") as { id: string; expr: string };
    expect(computed.expr).toBe("0");
    ui.type(field(ui, "Expression"), "{name} +");
    expect(ui.$(".kv-props .kv-props-error").textContent).toMatch(/Unexpected end/);
    ui.type(field(ui, "Expression"), "length({name})");
    expect((ui.last().pages[0]!.elements.find((e) => e.id === computed.id) as { expr: string }).expr).toBe("length({name})");

    select(ui, "name");
    field(ui, "Read-only").click();
    flushSync();
    ui.type(field(ui, "Default (expression)"), "'Ana'");
    expect(ui.last().pages[0]!.elements[0]).toMatchObject({ readOnly: true, defaultExpr: "'Ana'" });

    ui.editor.destroy();
  });

  it("edits survey variables", () => {
    const ui = setup(false);
    ui.$$<HTMLButtonElement>(".kv-props button").find((b) => b.textContent?.trim() === "Add a variable")!.click();
    flushSync();
    expect(ui.last().variables).toEqual([{ name: "var1", expr: "0" }]);
    ui.type(ui.$<HTMLInputElement>('.kv-props [aria-label="Variable expression"]'), "{name} * 2");
    expect(ui.last().variables).toEqual([{ name: "var1", expr: "{name} * 2" }]);
    ui.$<HTMLButtonElement>('.kv-props [aria-label="Remove variable var1"]').click();
    flushSync();
    expect(ui.last().variables).toBeUndefined();
    ui.editor.destroy();
  });
});

describe("triggers in the editor", () => {
  it("adds a trigger, changes its action and removes it", () => {
    const ui = setup(false);
    const click = (text: string) => {
      ui.$$<HTMLButtonElement>(".kv-props button").find((b) => b.textContent?.trim() === text)!.click();
      flushSync();
    };
    click("Add a trigger");
    expect(ui.last().triggers).toEqual([
      { when: { question: "inner", op: "notEmpty" }, action: { type: "setValue", question: "name", value: "" } },
    ]);
    ui.type(ui.$<HTMLInputElement>('.kv-trigger [aria-label="Value"]'), "Ana");
    expect(ui.last().triggers![0]!.action).toEqual({ type: "setValue", question: "name", value: "Ana" });
    const action = ui.$<HTMLSelectElement>('.kv-trigger [aria-label="Action"]');
    action.value = "skipToPage";
    action.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(ui.last().triggers![0]!.action).toEqual({ type: "skipToPage", page: "p1" });
    ui.$<HTMLButtonElement>('.kv-trigger [aria-label="Remove trigger 1"]').click();
    flushSync();
    expect(ui.last().triggers).toBeUndefined();
    ui.editor.destroy();
  });
});

describe("custom question types in the editor", () => {
  it("adds a registered type from the palette with its defaults", () => {
    registerQuestionType({ type: "x-stars", label: "stars", editorDefaults: { max: 3 } });
    const ui = setup(false);
    ui.$$<HTMLButtonElement>(".kv-editor-palette button").find((b) => b.textContent?.trim() === "stars")!.click();
    flushSync();
    expect(ui.last().pages[0]!.elements.at(-1)).toMatchObject({ type: "x-stars", max: 3 });
    ui.editor.destroy();
    unregisterQuestionType("x-stars");
  });
});

describe("content blocks in the editor", () => {
  it("adds a text block and an image and edits them", () => {
    const ui = setup(false);
    const add = (label: string) => {
      ui.$$<HTMLButtonElement>(".kv-editor-palette button").find((b) => b.textContent?.trim() === label)!.click();
      flushSync();
    };
    add("text block");
    expect(ui.$(".kv-props h3").textContent).toBe("Content");
    ui.type(ui.$<HTMLTextAreaElement>(".kv-props .kv-props-markdown"), "Hello **{name}**");
    expect(ui.last().pages[0]!.elements.at(-1)).toEqual({ id: "content1", type: "content", markdown: "Hello **{name}**" });
    add("image");
    ui.type(field(ui, "Alt text"), "A cat");
    expect(ui.last().pages[0]!.elements.at(-1)).toMatchObject({ id: "image1", type: "image", alt: "A cat" });
    ui.editor.destroy();
  });
});

describe("input question types in the editor", () => {
  it("adds a slider and an image choice and edits their settings", () => {
    const ui = setup(false);
    const add = (label: string) => {
      ui.$$<HTMLButtonElement>(".kv-editor-palette button").find((b) => b.textContent?.trim() === label)!.click();
      flushSync();
    };
    add("slider");
    ui.type(field(ui, "Step"), "5");
    expect(ui.last().pages[0]!.elements.at(-1)).toMatchObject({ type: "slider", min: 0, max: 100, step: 5 });
    add("image-choice");
    ui.type(ui.$<HTMLInputElement>('.kv-props [aria-label="option 1 image URL"]'), "/a.png");
    expect((ui.last().pages[0]!.elements.at(-1) as { choices: { imageUrl: string }[] }).choices[0]!.imageUrl).toBe("/a.png");
    ui.editor.destroy();
  });
});

describe("research question types in the editor", () => {
  it("adds each and edits its settings", () => {
    const ui = setup(false);
    const add = (label: string) => {
      ui.$$<HTMLButtonElement>(".kv-editor-palette button").find((b) => b.textContent?.trim() === label)!.click();
      flushSync();
    };
    const last = () => ui.last().pages[0]!.elements.at(-1) as Record<string, unknown>;
    add("constant-sum");
    ui.type(ui.$<HTMLInputElement>(".kv-props .kv-props-total"), "10");
    expect(last()).toMatchObject({ type: "constant-sum", total: 10 });
    add("maxdiff");
    ui.type(ui.$<HTMLInputElement>(".kv-props .kv-props-sets"), "6");
    ui.type(ui.$<HTMLInputElement>(".kv-props .kv-props-per-set"), "4");
    expect(last()).toMatchObject({ type: "maxdiff", sets: 6, perSet: 4 });
    add("card-sort");
    expect((last().cards as unknown[]).length).toBe(3);
    expect((last().groups as unknown[]).length).toBe(2);
    add("hotspot");
    ui.type(ui.$<HTMLInputElement>(".kv-props .kv-props-image"), "/plan.png");
    ui.$<HTMLButtonElement>(".kv-props .kv-props-add-region").click();
    flushSync();
    expect(last()).toMatchObject({ type: "hotspot", image: "/plan.png" });
    expect((last().regions as unknown[]).length).toBe(2);
    const shape = ui.$$<HTMLSelectElement>(".kv-props .kv-props-shape")[1]!;
    shape.value = "circle";
    shape.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect((last().regions as { shape: string; radius?: number }[])[1]).toMatchObject({ shape: "circle", radius: 10 });
    ui.editor.destroy();
  });
});

describe("preview layout", () => {
  it("switches the preview to one question at a time", async () => {
    const ui = setup(true);
    await tick();
    const visible = () => [...ui.target.querySelectorAll<HTMLElement>(".kv-preview [data-question]")].filter((e) => !e.hidden && !e.closest("[hidden]")).length;
    expect(visible()).toBeGreaterThan(1);
    const toggle = ui.$<HTMLInputElement>(".kv-editor-layout input");
    toggle.click();
    await tick();
    expect(visible()).toBe(1);
    ui.editor.destroy();
  });
});

describe("translations in the editor", () => {
  const multi: SurveyInput = {
    schemaVersion: 1,
    id: "m",
    title: { en: "Hello", de: "Hallo" },
    locales: ["en", "de"],
    pages: [{ id: "p1", elements: [{ id: "name", type: "text", title: { en: "Name", de: "Name" } }, { id: "c", type: "text", title: "City" }] }],
  };
  const mount = (translate?: (t: Record<string, string>) => Record<string, string>) => {
    const target = document.createElement("div");
    document.body.append(target);
    const changes: Survey[] = [];
    const editor = mountEditor(target, { survey: multi, preview: false, onchange: (s) => changes.push(s), ...(translate ? { translate } : {}) });
    flushSync();
    const $ = <T extends Element = HTMLElement>(sel: string) => target.querySelector<T>(sel)!;
    const click = (text: string) => {
      [...target.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text)!.click();
      flushSync();
    };
    return { target, editor, changes, $, click, last: () => changes.at(-1)! };
  };

  it("keeps other languages when the default text is edited", () => {
    const ui = mount();
    ui.$<HTMLElement>('[data-outline="name"] .kv-outline-select').click();
    flushSync();
    const title = [...ui.target.querySelectorAll<HTMLLabelElement>(".kv-props label")].find((l) => l.textContent?.trim().startsWith("Title"))!.querySelector("input")!;
    expect(title.value).toBe("Name");
    title.value = "Full name";
    title.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    expect(ui.last().pages[0]!.elements[0]).toMatchObject({ title: { en: "Full name", de: "Name" } });
    expect(ui.$('[data-outline="name"]').textContent).toContain("Full name");
    ui.editor.destroy();
  });

  it("lists texts per language, edits them, drafts the missing ones with AI and marks them reviewed", async () => {
    const ui = mount((texts) => Object.fromEntries(Object.entries(texts).map(([k, v]) => [k, `DE ${v}`])));
    ui.click("Translations");
    const rows = () => [...ui.target.querySelectorAll<HTMLTableRowElement>(".kv-translations-table tbody tr")];
    expect(rows().map((r) => r.querySelector(".kv-translations-key")!.textContent)).toEqual(["survey.title", "name.title", "c.title"]);
    expect(rows()[2]!.classList.contains("kv-translations-missing")).toBe(true);
    expect(ui.$(".kv-translations-stats").textContent).toBe("1 missing · 0 to review");

    ui.click("Translate missing with AI");
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
    expect(ui.last().pages[0]!.elements[1]).toMatchObject({ title: { en: "City", de: "DE City" } });
    expect(ui.last().translationsToReview).toEqual({ de: ["c.title"] });
    expect(rows()[2]!.querySelector(".kv-translations-flag")).not.toBeNull();
    ui.click("Looks right");
    expect(ui.last().translationsToReview).toBeUndefined();

    const field = rows()[0]!.querySelector("textarea")!;
    field.value = "Servus";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    expect(ui.last().title).toEqual({ en: "Hello", de: "Servus" });

    // A language can be added.
    const add = ui.$<HTMLInputElement>('.kv-translations-add input');
    add.value = "fr";
    add.dispatchEvent(new Event("input", { bubbles: true }));
    ui.click("Add language");
    expect(ui.last().locales).toEqual(["en", "de", "fr"]);
    ui.editor.destroy();
  });
});

describe("hidden fields in the editor", () => {
  it("declares hidden fields and offers them in conditions", () => {
    const ui = setup(false);
    const input = ui.$<HTMLInputElement>(".kv-props-hidden");
    input.value = "source, bad id, userId";
    input.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(ui.last().hiddenFields).toEqual(["source", "userId"]);
    select(ui, "name");
    ui.$$<HTMLButtonElement>(".kv-props button").find((b) => b.textContent?.trim() === "Show only when…")!.click();
    flushSync();
    const options = [...ui.$<HTMLSelectElement>(".kv-props .kv-cond-question").options].map((o) => o.value);
    expect(options).toEqual(["source", "userId"]);
    ui.editor.destroy();
  });
});

describe("themes in the editor", () => {
  it("switches the editor between light, dark and auto", () => {
    const ui = setup(false);
    expect(ui.$(".kv-editor").getAttribute("data-kv-ui-theme")).toBe("light");
    const pick = ui.$<HTMLSelectElement>(".kv-editor-ui-theme");
    pick.value = "dark";
    pick.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(ui.$(".kv-editor").getAttribute("data-kv-ui-theme")).toBe("dark");
    ui.editor.destroy();
  });

  it("remembers the chosen editor theme after a reload", () => {
    localStorage.clear();
    const first = setup(false);
    const pick = first.$<HTMLSelectElement>(".kv-editor-ui-theme");
    pick.value = "dark";
    pick.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    first.editor.destroy();
    const second = setup(false);
    expect(second.$(".kv-editor").getAttribute("data-kv-ui-theme")).toBe("dark");
    second.editor.destroy();
    localStorage.clear();
  });

  it("edits the survey's theme and exports it", () => {
    const ui = setup(false);
    ui.$$<HTMLButtonElement>(".kv-editor-tabs button").find((b) => b.textContent === "Theme")!.click();
    flushSync();
    const preset = ui.$<HTMLSelectElement>(".kv-theme select");
    preset.value = "dark";
    preset.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(ui.last().settings).toEqual({ theme: "dark" });
    ui.type(ui.$<HTMLInputElement>('.kv-theme input[aria-label="radius"]'), "0");
    expect(ui.last().settings).toEqual({ theme: { preset: "dark", radius: "0" } });
    expect(ui.$<HTMLTextAreaElement>(".kv-theme-export").value).toContain("--kv-radius: 0;");
    ui.$$<HTMLButtonElement>(".kv-theme button").find((b) => b.textContent === "Reset to the default look")!.click();
    flushSync();
    expect(ui.last().settings).toBeUndefined();
    ui.editor.destroy();
  });
});

describe("quiz settings in the editor", () => {
  it("turns on scoring and sets a question's correct answer, points and feedback", () => {
    const ui = setup(false);
    field(ui, "Score answers").click();
    flushSync();
    expect(ui.last().settings).toEqual({ quiz: {} });
    ui.type(field(ui, "Pass mark"), "60");
    expect(ui.last().settings).toEqual({ quiz: { passMark: 0.6 } });
    select(ui, "role");
    const correct = ui.$<HTMLInputElement>(".kv-props .kv-props-correct");
    correct.value = "dev";
    correct.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    ui.type(field(ui, "Points"), "3");
    ui.type(field(ui, "If wrong"), "Try again");
    expect(ui.last().pages[0]!.elements[1]).toMatchObject({ correctAnswer: "dev", points: 3, feedback: { wrong: "Try again" } });
    ui.editor.destroy();
  });
});

describe("availability settings in the editor", () => {
  it("sets the window, the limit and who may answer", () => {
    const ui = setup(false);
    const opens = field(ui, "Opens at");
    opens.value = "2026-06-01T09:30";
    opens.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(ui.last().settings?.opensAt).toBe(new Date("2026-06-01T09:30").toISOString());
    ui.type(field(ui, "Maximum responses"), "100");
    const per = ui.$$<HTMLLabelElement>(".kv-props label").find((l) => l.textContent?.trim().startsWith("One response per"))!.querySelector("select")!;
    per.value = "respondent";
    per.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    field(ui, "Anonymous").click();
    flushSync();
    expect(ui.last().settings).toMatchObject({ maxResponses: 100, oneResponsePer: "respondent", anonymous: true });
    ui.type(field(ui, "Maximum responses"), "");
    expect(ui.last().settings?.maxResponses).toBeUndefined();
    ui.editor.destroy();
  });

  it("sets in-app targeting from one trigger per line", () => {
    const ui = setup(false);
    const triggers = ui.$$<HTMLLabelElement>(".kv-props label").find((l) => l.textContent?.trim().startsWith("Show in the app when"))!.querySelector("textarea")!;
    triggers.value = "event:checkout\nurl:/pricing*\nsegment:pro\nnonsense";
    triggers.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(ui.last().settings?.targeting).toEqual({
      triggers: [{ type: "event", name: "checkout" }, { type: "url", match: "/pricing*" }, { type: "segment", name: "pro" }],
    });
    ui.type(field(ui, "Days between shows"), "14");
    ui.type(field(ui, "Share of users (0 to 1)"), "0.5");
    expect(ui.last().settings?.targeting).toMatchObject({ everyDays: 14, sample: 0.5 });
    triggers.value = "";
    triggers.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(ui.last().settings?.targeting).toBeUndefined();
    ui.editor.destroy();
  });
});

describe("privacy and spam settings in the editor", () => {
  it("sets retention, anti-spam and the hidden fields an anonymous survey keeps", () => {
    const ui = setup(false);
    ui.type(field(ui, "Delete responses after"), "30");
    field(ui, "Honeypot").click();
    flushSync();
    field(ui, "Require a CAPTCHA").click();
    flushSync();
    ui.type(field(ui, "Minimum seconds"), "5");
    ui.type(field(ui, "Refuse duplicate answers"), "600");
    expect(ui.last().settings).toEqual({ retentionDays: 30, antiSpam: { honeypot: true, challenge: true, minSeconds: 5, duplicateWindow: 600 } });

    // The kept hidden fields only matter (and only show) for an anonymous survey.
    expect(ui.$$(".kv-props label").some((l) => l.textContent?.includes("kept when anonymous"))).toBe(false);
    field(ui, "Anonymous").click();
    flushSync();
    const kept = field(ui, "Hidden fields kept when anonymous");
    kept.value = "campaign, bad id, source";
    kept.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(ui.last().settings).toMatchObject({ anonymous: true, anonymousHidden: ["campaign", "source"] });

    // Clearing every anti-spam setting removes `antiSpam`.
    field(ui, "Honeypot").click();
    flushSync();
    field(ui, "Require a CAPTCHA").click();
    flushSync();
    ui.type(field(ui, "Minimum seconds"), "");
    ui.type(field(ui, "Refuse duplicate answers"), "");
    ui.type(field(ui, "Delete responses after"), "");
    expect(ui.last().settings).toEqual({ anonymous: true, anonymousHidden: ["campaign", "source"] });
    ui.editor.destroy();
  });
});

describe("share snippets", () => {
  it("shows link and embed snippets when the server address is known", () => {
    const target = document.createElement("div");
    document.body.append(target);
    const editor = mountEditor(target, { survey, preview: false, publicUrl: "https://example.com/api/" });
    flushSync();
    [...target.querySelectorAll<HTMLButtonElement>(".kv-editor-tabs button")].find((b) => b.textContent === "Theme")!.click();
    flushSync();
    const codes = [...target.querySelectorAll<HTMLTextAreaElement>(".kv-share-code")].map((t) => t.value);
    expect(codes[0]).toBe("https://example.com/api/s/s");
    expect(codes[1]).toBe('<div data-kvesto-survey="s"></div>\n<script src="https://example.com/api/s/embed.js" async></script>');
    editor.destroy();
  });
});

describe("templates and the question library", () => {
  const tab = (ui: UI, name: string) => ui.$$("[role=tab]").find((t) => t.textContent === name)!;

  it("replaces the survey with a template, keeps its id, and one undo brings the survey back", () => {
    const ui = setup(false);
    tab(ui, "Templates").click();
    flushSync();
    expect(ui.$$(".kv-template").map((t) => t.dataset.template)).toEqual(["customer-feedback", "nps", "event-registration", "job-application"]);
    ui.$('[data-template="nps"] button').click();
    flushSync();
    expect(ui.last().id).toBe("s"); // not "nps"
    expect(ui.last().pages[0]!.elements[0]!.id).toBe("nps");
    ui.$(".kv-editor-undo").click();
    flushSync();
    expect(ui.last().pages[0]!.elements.map((e) => e.id)).toEqual(["name", "role", "box"]);
  });

  it("has no Library tab without a library, and saves, inserts and removes items with one", async () => {
    const without = setup(false);
    expect(without.$$("[role=tab]").some((t) => t.textContent === "Library")).toBe(false);

    const target = document.createElement("div");
    document.body.append(target);
    const library = memoryStorage();
    const changes: Survey[] = [];
    mountEditor(target, { survey, preview: false, library, onchange: (s) => changes.push(s) });
    flushSync();
    const q = <T extends Element = HTMLElement>(sel: string) => target.querySelector<T>(sel)!;
    const open = (name: string) => {
      [...target.querySelectorAll<HTMLElement>("[role=tab]")].find((t) => t.textContent === name)!.click();
      flushSync();
    };
    const press = (label: string) => [...target.querySelectorAll<HTMLElement>(".kv-library-item button")].find((b) => b.textContent === label)!.click();
    q('[data-outline="role"] .kv-outline-select').click();
    flushSync();
    open("Library");
    expect(q(".kv-library-empty")).not.toBeNull();
    expect(q<HTMLInputElement>(".kv-library-name").placeholder).toBe("Role");
    q(".kv-library-add").click();
    await tick();
    expect([...target.querySelectorAll(".kv-library-item strong")].map((e) => e.textContent)).toEqual(["Role"]);

    // Added to the survey with ids that are free.
    press("Add to survey");
    await tick();
    const ids = changes.at(-1)!.pages[0]!.elements.map((e) => e.id);
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(4);
    open("Library");
    await tick();
    press("Delete");
    await tick();
    expect(target.querySelector(".kv-library-empty")).not.toBeNull();
  });
});

describe("field capture questions", () => {
  const field: SurveyInput = {
    schemaVersion: 1,
    id: "f",
    title: "F",
    pages: [
      {
        id: "p",
        elements: [
          { id: "spot", type: "location", title: "Spot", mode: "point" },
          { id: "tag", type: "barcode", title: "Tag" },
          { id: "photo", type: "file", title: "Photo" },
          { id: "voice", type: "recording", title: "Voice" },
        ],
      },
    ],
  };
  const open = () => {
    const target = document.createElement("div");
    document.body.append(target);
    const changes: Survey[] = [];
    mountEditor(target, { survey: field, preview: false, onchange: (s) => changes.push(s) });
    flushSync();
    const pick = (id: string) => {
      target.querySelector<HTMLElement>(`[data-outline="${id}"] .kv-outline-select`)!.click();
      flushSync();
    };
    const set = (el: HTMLSelectElement | HTMLInputElement, value: string, event = "change") => {
      el.value = value;
      el.dispatchEvent(new Event(event, { bubbles: true }));
      flushSync();
    };
    const labelled = <T extends Element>(text: string) => [...target.querySelectorAll<HTMLLabelElement>(".kv-props label")].find((l) => l.textContent?.trim().startsWith(text))!.querySelector<T>("input, select")!;
    return { changes, pick, set, labelled };
  };

  it("sets a location's kind of place and least accuracy", () => {
    const ui = open();
    ui.pick("spot");
    ui.set(ui.labelled<HTMLInputElement>("Least accurate"), "25", "input");
    expect(ui.changes.at(-1)!.pages[0]!.elements[0]).toMatchObject({ type: "location", minAccuracy: 25 });
    ui.set(ui.labelled<HTMLSelectElement>("Kind of place"), "path");
    expect(ui.changes.at(-1)!.pages[0]!.elements[0]).toMatchObject({ mode: "path" });
  });

  it("sets a barcode's formats and whether typing is allowed", () => {
    const ui = open();
    ui.pick("tag");
    ui.set(ui.labelled<HTMLInputElement>("Accepted formats"), "qr_code, ean_13", "input");
    expect(ui.changes.at(-1)!.pages[0]!.elements[1]).toMatchObject({ formats: ["qr_code", "ean_13"] });
    ui.labelled<HTMLInputElement>("Allow typing").click();
    flushSync();
    expect(ui.changes.at(-1)!.pages[0]!.elements[1]).toMatchObject({ allowTyped: false });
  });

  it("sets a file question's camera and photo width", () => {
    const ui = open();
    ui.pick("photo");
    ui.set(ui.labelled<HTMLSelectElement>("Camera"), "environment");
    ui.set(ui.labelled<HTMLInputElement>("Shrink photos"), "1280", "input");
    expect(ui.changes.at(-1)!.pages[0]!.elements[2]).toMatchObject({ capture: "environment", maxImageWidth: 1280 });
  });

  it("sets a recording's media, longest duration and size", () => {
    const ui = open();
    ui.pick("voice");
    expect(ui.labelled<HTMLInputElement>("Longest recording").value).toBe("120");
    ui.set(ui.labelled<HTMLSelectElement>("Record"), "video");
    ui.set(ui.labelled<HTMLInputElement>("Longest recording"), "45", "input");
    ui.set(ui.labelled<HTMLInputElement>("Max size"), "2000000", "input");
    expect(ui.changes.at(-1)!.pages[0]!.elements[3]).toMatchObject({ type: "recording", media: "video", maxDuration: 45, maxSize: 2000000 });
    ui.set(ui.labelled<HTMLSelectElement>("Record"), "audio");
    expect(ui.changes.at(-1)!.pages[0]!.elements[3]).toMatchObject({ media: "audio" });
  });
});
