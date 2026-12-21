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

function setup(preview = true, extra: Partial<Parameters<typeof mountEditor>[1]> = {}) {
  const target = document.createElement("div");
  document.body.append(target);
  const changes: Survey[] = [];
  const editor = mountEditor(target, { survey, preview, onchange: (s) => changes.push(s), ...extra });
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

  it("does not report a change when only the selection moves", () => {
    const ui = setup(false);
    const before = ui.changes.length;
    select(ui, "role");
    select(ui, "box");
    expect(ui.changes).toHaveLength(before);
    ui.type(field(ui, "Title"), "Panel title");
    expect(ui.changes).toHaveLength(before + 1);
    ui.editor.destroy();
  });

  it("edits one end screen after another (the panel's copies of the survey go back into the document)", () => {
    const ui = setup(false);
    const add = ui.$$("button").find((b) => b.textContent === "Add an end screen")!;
    add.click();
    flushSync();
    add.click();
    flushSync();
    const titles = () => ui.$$(".kv-props-end").map((box) => box.querySelectorAll("input")[1] as HTMLInputElement);
    // Editing the second copies the first back as it is; the next edit copies the whole survey again.
    ui.type(titles()[1]!, "Second");
    ui.type(titles()[0]!, "First");
    expect(ui.last().endScreens?.map((e) => e.title)).toEqual(["First", "Second"]);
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
  const mount = (translate?: (t: Record<string, string>) => Record<string, string>, survey: SurveyInput = multi) => {
    const target = document.createElement("div");
    document.body.append(target);
    const changes: Survey[] = [];
    const editor = mountEditor(target, { survey, preview: false, onchange: (s) => changes.push(s), ...(translate ? { translate } : {}) });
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

describe("translation rows with a missing placeholder", () => {
  it("marks the row as not saved, with an accessible message, and clears it once fixed", () => {
    const target = document.createElement("div");
    document.body.append(target);
    const changes: Survey[] = [];
    const survey: SurveyInput = { schemaVersion: 1, id: "p", title: { en: "Hi {name}" }, locales: ["en", "de"], pages: [{ id: "p1", elements: [{ id: "q", type: "text", title: "Q" }] }] };
    const editor = mountEditor(target, { survey, preview: false, onchange: (s) => changes.push(s) });
    flushSync();
    [...target.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "Translations")!.click();
    flushSync();
    const field = () => target.querySelector<HTMLTextAreaElement>(".kv-translations-table tbody tr textarea")!;
    const type = (v: string) => {
      field().value = v;
      field().dispatchEvent(new Event("input", { bubbles: true }));
      flushSync();
    };
    const before = changes.length;
    type("Hallo");
    expect(changes.length).toBe(before);
    expect(field().value).toBe("Hallo");
    expect(field().getAttribute("aria-invalid")).toBe("true");
    const id = field().getAttribute("aria-describedby")!;
    expect(id).toBeTruthy();
    expect(target.querySelector(`[id="${id}"]`)!.textContent).toMatch(/not saved/i);
    type("Hallo {name}");
    expect(changes.length).toBe(before + 1);
    expect(field().getAttribute("aria-invalid")).toBeNull();
    expect(field().getAttribute("aria-describedby")).toBeNull();
    editor.destroy();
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

describe("quotas in the editor", () => {
  it("adds, edits and removes a quota", () => {
    const ui = setup(false);
    const click = (label: string) => {
      ui.$$<HTMLButtonElement>(".kv-props button").find((b) => b.textContent?.trim() === label)!.click();
      flushSync();
    };
    expect(ui.last()?.quotas).toBeUndefined();
    click("Add a quota");
    expect(ui.last().quotas).toMatchObject([{ id: "quota1", name: "Quota 1", limit: 100, action: "end", when: { question: "inner" } }]);

    const quota = () => ui.$(".kv-props-quota");
    const labelled = (text: string) => [...quota().querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith(text))!;
    ui.type(labelled("Limit").querySelector("input")!, "40");
    ui.type(labelled("Name").querySelector("input")!, "Developers");
    ui.type(labelled("Message").querySelector("input")!, "We have enough developers");
    expect(ui.last().quotas?.[0]).toMatchObject({ name: "Developers", limit: 40, message: "We have enough developers" });

    // Skipping needs a page: the last one is picked, and `end` drops it again.
    const action = labelled("When full").querySelector("select")!;
    action.value = "skipToPage";
    action.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(ui.last().quotas?.[0]).toMatchObject({ action: "skipToPage", page: "p1" });
    action.value = "end";
    action.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(ui.last().quotas?.[0]).not.toHaveProperty("page");

    click("Remove this quota");
    expect(ui.last().quotas).toBeUndefined();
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

describe("what the server can do", () => {
  it("disables the CAPTCHA and email settings the server says it can't honour, and says why (audit T1)", () => {
    const ui = setup(false, { capabilities: { challenge: false, mail: false } });
    expect(field(ui, "Require a CAPTCHA").disabled).toBe(true);
    expect(field(ui, "Email new responses to").disabled).toBe(true);
    expect(ui.target.textContent).toContain("This server can't do this");
    ui.editor.destroy();
    // Without a statement from the server nothing is disabled.
    const open = setup(false);
    expect(field(open, "Require a CAPTCHA").disabled).toBe(false);
    expect(open.target.textContent).not.toContain("This server can't do this");
    open.editor.destroy();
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

describe("choice scores, choice conditions and shared lists", () => {
  const quizSurvey: SurveyInput = {
    schemaVersion: 1,
    id: "q",
    title: "Q",
    settings: { quiz: { showScore: true } },
    choiceLists: { sizes: [{ value: "s", label: "Small" }] },
    pages: [
      {
        id: "p1",
        elements: [
          { id: "name", type: "text", title: "Name" },
          { id: "role", type: "single-choice", title: "Role", choices: [{ value: "dev", label: "Dev" }, { value: "ops", label: "Ops" }] },
          { id: "size", type: "dropdown", title: "Size", choices: { list: "sizes" } },
        ],
      },
    ],
  };
  function openQuiz() {
    const target = document.createElement("div");
    document.body.append(target);
    const changes: Survey[] = [];
    const editor = mountEditor(target, { survey: quizSurvey, preview: false, onchange: (s) => changes.push(s) });
    flushSync();
    const $ = <T extends Element = HTMLElement>(sel: string) => target.querySelector<T>(sel)!;
    const $$ = <T extends Element = HTMLElement>(sel: string) => [...target.querySelectorAll<T>(sel)];
    const type = (input: HTMLInputElement, value: string) => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      flushSync();
    };
    return { target, changes, editor, $, $$, type, last: () => changes.at(-1)! };
  }

  it("sets what a choice scores, only in a quiz", () => {
    const ui = openQuiz();
    ui.$('[data-outline="role"] .kv-outline-select').click();
    flushSync();
    ui.type(ui.$$<HTMLInputElement>('[aria-label="option 2 score"]')[0]!, "3");
    expect(ui.last().pages[0]!.elements[1]).toMatchObject({ choices: [{ value: "dev" }, { value: "ops", score: 3 }] });
    ui.type(ui.$<HTMLInputElement>('[aria-label="option 2 score"]'), "");
    expect((ui.last().pages[0]!.elements[1] as { choices: object[] }).choices[1]).not.toHaveProperty("score");
    ui.editor.destroy();

    // Without quiz mode there is no score field.
    const plain = setup(false);
    plain.$('[data-outline="role"] .kv-outline-select').click();
    flushSync();
    expect(plain.$$('[aria-label="option 1 score"]')).toHaveLength(0);
    plain.editor.destroy();
  });

  it("offers a choice only while a condition on an earlier question holds", () => {
    const ui = openQuiz();
    ui.$('[data-outline="role"] .kv-outline-select').click();
    flushSync();
    const first = ui.$$(".kv-choice-conditions")[0]!;
    [...first.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "Offer only when…")!.click();
    flushSync();
    expect(ui.last().pages[0]!.elements[1]).toMatchObject({ choices: [{ value: "dev", visibleIf: { question: "name" } }, { value: "ops" }] });
    [...ui.$$(".kv-choice-conditions")[1]!.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "Make selectable only when…")!.click();
    flushSync();
    expect(ui.last().pages[0]!.elements[1]).toMatchObject({ choices: [{ visibleIf: { question: "name" } }, { value: "ops", enableIf: { question: "name" } }] });
    ui.editor.destroy();
  });

  it("adds, edits and removes shared lists, and keeps one a question uses", () => {
    const ui = openQuiz();
    const area = () => ui.$(".kv-props-list-add");
    ui.type(area().querySelector("input")!, "bad name!");
    [...area().querySelectorAll<HTMLButtonElement>("button")][0]!.click();
    flushSync();
    expect(ui.$(".kv-props-error").textContent).toContain("Use letters");
    ui.type(area().querySelector("input")!, "colors");
    [...area().querySelectorAll<HTMLButtonElement>("button")][0]!.click();
    flushSync();
    expect(Object.keys(ui.last().choiceLists!)).toEqual(["sizes", "colors"]);

    const colors = ui.$('[data-list="colors"]');
    ui.type(colors.querySelector<HTMLInputElement>(".kv-choice-label")!, "Red");
    expect(ui.last().choiceLists!.colors).toEqual([{ value: "option1", label: "Red" }]);
    ui.type(colors.querySelector<HTMLInputElement>('[aria-label="option 1 score"]')!, "2");
    expect(ui.last().choiceLists!.colors![0]).toMatchObject({ score: 2 });

    // "sizes" is used by the dropdown, so it stays; "colors" can go.
    ui.$<HTMLButtonElement>('[aria-label="Remove the list sizes"]').click();
    flushSync();
    expect(ui.last().choiceLists!.sizes).toBeDefined();
    expect(ui.$(".kv-props-error").textContent).toContain("used by a question");
    ui.$<HTMLButtonElement>('[aria-label="Remove the list colors"]').click();
    flushSync();
    expect(Object.keys(ui.last().choiceLists!)).toEqual(["sizes"]);
    ui.editor.destroy();
  });
});

describe("approval steps in the editor", () => {
  const people = [
    { id: "u1", email: "lead@example.com", name: "Lena Lead" },
    { id: "u2", email: null, name: "Ivo" },
    { id: "u3", email: "money@example.com", name: null },
  ];
  function openSteps(members?: typeof people) {
    const target = document.createElement("div");
    document.body.append(target);
    const changes: Survey[] = [];
    const editor = mountEditor(target, { survey, preview: false, ...(members ? { members } : {}), onchange: (s) => changes.push(s) });
    flushSync();
    const buttons = () => [...target.querySelectorAll<HTMLButtonElement>(".kv-props button")];
    const last = () => (changes.at(-1)!.settings as { workflow?: { name: string; approvers: string[]; when?: unknown }[] } | undefined)?.workflow;
    const choose = (select: HTMLSelectElement, value: string) => {
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      flushSync();
    };
    return { target, editor, buttons, last, choose };
  }

  it("adds a step with an approver chosen from the members, by email when there is one", () => {
    const ui = openSteps(people);
    const add = () => ui.buttons().find((b) => b.textContent?.trim() === "Add a step")!;
    expect(add().disabled).toBe(true);
    const who = ui.target.querySelector<HTMLSelectElement>("select.kv-props-step-who")!;
    expect([...who.options].map((o) => o.textContent)).toEqual(["Choose an approver", "Lena Lead", "Ivo", "money@example.com"]);
    ui.choose(who, "lead@example.com");
    add().click();
    flushSync();
    expect(ui.last()).toEqual([{ name: "Step 1", approvers: ["lead@example.com"] }]);

    // More approvers from the list, by email or (without one) by user id; the only approver can't be unticked.
    const boxes = () => [...ui.target.querySelectorAll<HTMLInputElement>(".kv-props-approvers input")];
    expect(boxes().map((b) => [b.checked, b.disabled])).toEqual([[true, true], [false, false], [false, false]]);
    boxes()[1]!.click();
    flushSync();
    boxes()[2]!.click();
    flushSync();
    expect(ui.last()![0]!.approvers).toEqual(["lead@example.com", "u2", "money@example.com"]);
    boxes()[0]!.click();
    flushSync();
    expect(ui.last()![0]!.approvers).toEqual(["u2", "money@example.com"]);
    ui.editor.destroy();
  });

  it("keeps approvers that are not members, and never leaves a step without one", () => {
    const ui = openSteps(people);
    ui.choose(ui.target.querySelector("select.kv-props-step-who")!, "u2");
    ui.buttons().find((b) => b.textContent?.trim() === "Add a step")!.click();
    flushSync();
    const other = ui.target.querySelector<HTMLInputElement>(".kv-props-other-approvers")!;
    other.value = "outside@example.com, auditor-id, outside@example.com";
    other.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(ui.last()![0]!.approvers).toEqual(["u2", "outside@example.com", "auditor-id"]);
    expect(other.value).toBe("outside@example.com, auditor-id");
    // Emptying the field leaves the member; with no member picked it would leave nobody, so it is refused.
    other.value = "";
    other.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(ui.last()![0]!.approvers).toEqual(["u2"]);
    ui.editor.destroy();
  });

  it("works without members: the approver is typed, and steps can be reordered, given a condition and removed", () => {
    const ui = openSteps();
    const typed = ui.target.querySelector<HTMLInputElement>("input.kv-props-step-who")!;
    for (const who of ["a@example.com", "b@example.com"]) {
      typed.value = who;
      typed.dispatchEvent(new Event("input", { bubbles: true }));
      flushSync();
      ui.buttons().find((b) => b.textContent?.trim() === "Add a step")!.click();
      flushSync();
    }
    expect(ui.last()!.map((s) => [s.name, s.approvers])).toEqual([["Step 1", ["a@example.com"]], ["Step 2", ["b@example.com"]]]);
    expect(typed.value).toBe("");

    ui.target.querySelector<HTMLButtonElement>('[aria-label="Move step 2 up"]')!.click();
    flushSync();
    expect(ui.last()!.map((s) => s.name)).toEqual(["Step 2", "Step 1"]);

    const first = ui.target.querySelector(".kv-props-step")!;
    [...first.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "Apply only when…")!.click();
    flushSync();
    expect(ui.last()![0]!.when).toMatchObject({ question: "inner" });

    ui.target.querySelector<HTMLButtonElement>('[aria-label="Remove step 1"]')!.click();
    flushSync();
    ui.target.querySelector<HTMLButtonElement>('[aria-label="Remove step 1"]')!.click();
    flushSync();
    expect(ui.last()).toBeUndefined();
    ui.editor.destroy();
  });
});

describe("host actions in the editor", () => {
  const withActions = (actions?: string[]) => {
    const target = document.createElement("div");
    document.body.append(target);
    const changes: Survey[] = [];
    const editor = mountEditor(target, { survey, preview: false, ...(actions ? { actions } : {}), onchange: (s) => changes.push(s) });
    flushSync();
    const add = (text: string) => {
      [...target.querySelectorAll<HTMLButtonElement>(".kv-props button")].find((b) => b.textContent?.trim() === text)!.click();
      flushSync();
    };
    add("Add a trigger");
    const action = target.querySelector<HTMLSelectElement>('.kv-trigger [aria-label="Action"]')!;
    action.value = "call";
    action.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    return { target, changes, editor };
  };

  it("picks the function name from the registered ones", () => {
    const { target, changes, editor } = withActions(["notify", "track"]);
    expect(changes.at(-1)!.triggers![0]!.action).toEqual({ type: "call", name: "notify" });
    const name = target.querySelector<HTMLSelectElement>('.kv-trigger select[aria-label="Function name"]')!;
    expect([...name.options].map((o) => o.value)).toEqual(["notify", "track"]);
    name.value = "track";
    name.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(changes.at(-1)!.triggers![0]!.action).toEqual({ type: "call", name: "track" });
    editor.destroy();
  });

  it("keeps a name that is not registered, marked as such", () => {
    const { target, changes, editor } = withActions(["notify"]);
    const name = target.querySelector<HTMLSelectElement>('.kv-trigger select[aria-label="Function name"]')!;
    expect(name.options).toHaveLength(1);
    editor.destroy();
    // A trigger that already calls another name shows it first.
    const other = document.createElement("div");
    document.body.append(other);
    const saved = { ...survey, triggers: [{ when: { question: "name", op: "notEmpty" }, action: { type: "call", name: "old" } }] } as SurveyInput;
    const again = mountEditor(other, { survey: saved, preview: false, actions: ["notify"], onchange: (s) => changes.push(s) });
    flushSync();
    const shown = other.querySelector<HTMLSelectElement>('.kv-trigger select[aria-label="Function name"]')!;
    expect([...shown.options].map((o) => o.textContent)).toEqual(["old (not registered)", "notify"]);
    again.destroy();
  });

  it("reports a trigger that calls a name the host doesn't register, in the Issues tab", () => {
    const target = document.createElement("div");
    document.body.append(target);
    const saved = { ...survey, triggers: [{ when: { question: "name", op: "notEmpty" }, action: { type: "call", name: "old" } }] } as SurveyInput;
    const editor = mountEditor(target, { survey: saved, preview: false, actions: ["notify"] });
    flushSync();
    [...target.querySelectorAll<HTMLButtonElement>("[role=tab]")].find((b) => b.textContent?.startsWith("Issues"))!.click();
    flushSync();
    expect(target.querySelector('.kv-issue[data-rule="unknown-action"]')?.textContent).toContain('calls "old"');
    editor.destroy();

    // Without the list nothing is known, so nothing is reported.
    const other = document.createElement("div");
    document.body.append(other);
    const plain = mountEditor(other, { survey: saved, preview: false });
    flushSync();
    [...other.querySelectorAll<HTMLButtonElement>("[role=tab]")].find((b) => b.textContent?.startsWith("Issues"))!.click();
    flushSync();
    expect(other.querySelector('.kv-issue[data-rule="unknown-action"]')).toBeNull();
    plain.destroy();
  });

  it("is a text box when the host lists no actions", () => {
    const { target, changes, editor } = withActions();
    expect(target.querySelector('.kv-trigger select[aria-label="Function name"]')).toBeNull();
    expect(changes.at(-1)!.triggers![0]!.action).toEqual({ type: "call", name: "action" });
    const input = target.querySelector<HTMLInputElement>('.kv-trigger input[aria-label="Function name"]')!;
    input.value = "ping";
    input.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(changes.at(-1)!.triggers![0]!.action).toEqual({ type: "call", name: "ping" });
    editor.destroy();
  });
});

describe("repeating panel layout in the editor", () => {
  it("previews the table layout as soon as it is chosen", () => {
    const target = document.createElement("div");
    document.body.append(target);
    const changes: Survey[] = [];
    const repeating: SurveyInput = {
      schemaVersion: 1,
      id: "r",
      title: "R",
      pages: [{ id: "p1", elements: [{ id: "kids", type: "panel", title: "Kids", repeat: { min: 1 }, elements: [{ id: "kid", type: "text", title: "Name" }] }] }],
    };
    const editor = mountEditor(target, { survey: repeating, onchange: (s) => changes.push(s) });
    flushSync();
    target.querySelector<HTMLElement>('[data-outline="kids"] .kv-outline-select')!.click();
    flushSync();
    expect(target.querySelector(".kv-preview .kv-repeat")).not.toBeNull();
    expect(target.querySelector(".kv-preview .kv-repeat--table")).toBeNull();

    const layout = [...target.querySelectorAll<HTMLLabelElement>(".kv-props label")].find((l) => l.textContent?.trim().startsWith("Layout"))!.querySelector("select")!;
    layout.value = "table";
    layout.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(changes.at(-1)!.pages[0]!.elements[0]).toMatchObject({ repeat: { layout: "table" } });
    expect(target.querySelector(".kv-preview .kv-repeat--table")).not.toBeNull();
    editor.destroy();
  });
});

describe("survey versions in the editor", () => {
  const versionStorage = () => {
    const published: { version: number; createdAt: string; note?: string }[] = [{ version: 1, createdAt: "2026-01-01T10:00:00Z", note: "launch" }];
    const calls: string[] = [];
    const first = { ...survey, title: "First", pages: [{ id: "p1", elements: [{ id: "name", type: "text", title: "Name" }] }] } as Survey;
    return {
      calls,
      storage: {
        publishSurvey: async (_id: string, note?: string) => {
          calls.push("publish:" + (note ?? ""));
          const info = { version: published.length + 1, createdAt: "2026-02-01T10:00:00Z", ...(note ? { note } : {}) };
          published.unshift(info);
          return info;
        },
        listVersions: async () => [...published],
        loadVersion: async () => first,
        rollbackVersion: async (_id: string, version: number) => {
          calls.push("rollback:" + version);
          return { version: 9, createdAt: "2026-03-01T10:00:00Z" };
        },
      },
    };
  };

  async function openVersions() {
    const v = versionStorage();
    const target = document.createElement("div");
    document.body.append(target);
    const changes: Survey[] = [];
    const editor = mountEditor(target, { survey, preview: false, versions: v.storage, onchange: (s) => changes.push(s) });
    flushSync();
    [...target.querySelectorAll<HTMLButtonElement>("[role=tab]")].find((b) => b.textContent === "Versions")!.click();
    await tick();
    return { v, target, changes, editor };
  }

  it("has no Versions tab without version storage", () => {
    const ui = setup(false);
    expect(ui.$$("[role=tab]").some((b) => b.textContent === "Versions")).toBe(false);
    ui.editor.destroy();
  });

  it("lists versions, publishes with a note and shows what differs from the draft", async () => {
    const { v, target, editor } = await openVersions();
    expect(target.querySelector("[data-version='1']")?.textContent).toContain("launch");
    const note = target.querySelector<HTMLInputElement>(".kv-versions-note")!;
    note.value = "second";
    note.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    target.querySelector<HTMLButtonElement>(".kv-versions-publish-button")!.click();
    await tick();
    expect(v.calls).toEqual(["publish:second"]);
    expect(target.querySelectorAll(".kv-versions-item")).toHaveLength(2);

    target.querySelector<HTMLButtonElement>("[data-version='2'] .kv-versions-compare")!.click();
    await tick();
    const diff = target.querySelector("[data-version='2'] .kv-versions-diff")!.textContent!;
    expect(diff).toContain("Survey: title changed");
    expect(diff).toContain('"role" added');
    expect(diff).toContain('"box" added');
    editor.destroy();
  });

  it("goes back to a version only after a second click, and the editor shows it", async () => {
    const { v, target, changes, editor } = await openVersions();
    target.querySelector<HTMLButtonElement>(".kv-versions-restore")!.click();
    flushSync();
    expect(v.calls).toEqual([]);
    target.querySelector<HTMLButtonElement>(".kv-versions-confirm")!.click();
    await tick();
    expect(v.calls).toEqual(["rollback:1"]);
    expect(changes.at(-1)).toMatchObject({ title: "First" });
    expect(target.querySelector("p.kv-editor-muted")?.textContent).toContain("Went back to version 1");
    editor.destroy();
  });
});
