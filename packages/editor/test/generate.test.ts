import { flushSync } from "svelte";
import { describe, expect, it, vi } from "vitest";
import type { SurveyInput } from "@kvesto/core";
import { createDocument, generateInto, mountEditor, readGenerated, type GenerateRequest } from "../src/lib/index.js";

const base = (): SurveyInput => ({
  schemaVersion: 1,
  id: "mine",
  title: "Mine",
  pages: [{ id: "p1", elements: [{ id: "q1", type: "text", title: "Name" }, { id: "q2", type: "comment", title: "Notes" }] }],
});

const generated = {
  title: "Support call",
  pages: [{ id: "p", elements: [{ id: "solved", type: "boolean", title: "Was the problem solved?" }, { id: "csat", type: "rating", title: "How satisfied are you?" }] }],
};

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("readGenerated", () => {
  it("reads JSON text, a fenced block in a reply, text before the JSON, and parsed values", () => {
    expect(readGenerated('{"a":1}')).toEqual({ a: 1 });
    expect(readGenerated('Here you go:\n```json\n[{"type":"text"}]\n```\nEnjoy.')).toEqual([{ type: "text" }]);
    expect(readGenerated('Sure! {"a":[1,2]}')).toEqual({ a: [1, 2] });
    const value = { b: 2 };
    expect(readGenerated(value)).toBe(value);
    expect(() => readGenerated("I can't help with that.")).toThrow(/not JSON/);
  });
});

describe("generateInto", () => {
  it("asks with the prompt, the survey and the schema", async () => {
    const doc = createDocument(base());
    const generate = vi.fn((_: GenerateRequest) => JSON.stringify(generated));
    await generateInto(doc, generate, "survey", "after a support call");
    const request = generate.mock.calls[0]![0];
    expect(request).toMatchObject({ kind: "survey", prompt: "after a support call", survey: { id: "mine" } });
    expect((request.schema as { title: string }).title).toMatch(/Kvesto survey/);
    expect(request.expects).toMatch(/complete survey document/);
  });

  it("replaces the survey with a valid one, keeping its id, as one undo step", async () => {
    const doc = createDocument(base());
    const result = await generateInto(doc, async () => "```json\n" + JSON.stringify({ ...generated, id: "other" }) + "\n```", "survey", "x");
    expect(result).toEqual({ ok: true, ids: [] });
    expect(doc.survey).toMatchObject({ id: "mine", title: "Support call", schemaVersion: 1 });
    expect(doc.state.undoLabel).toBe("Generate survey");
    doc.undo();
    expect(doc.survey).toEqual(base());
  });

  it("rejects an invalid survey and leaves the document alone", async () => {
    const doc = createDocument(base());
    const invalid = { title: "Bad", pages: [{ id: "p", elements: [{ id: "q", type: "telepathy" }] }] };
    for (const output of [invalid, "no json here", { title: "No pages" }, '{"pages": "nope"}']) {
      const result = await generateInto(doc, () => output, "survey", "x");
      expect(result.ok).toBe(false);
      expect(doc.survey).toEqual(base());
      expect(doc.state.canUndo).toBe(false);
    }
    const result = await generateInto(doc, () => invalid, "survey", "x");
    expect(result.ok === false && result.errors.join("\n")).toMatch(/pages\.0\.elements\.0/);
  });

  it("names the field that is wrong in a generated survey", async () => {
    const doc = createDocument(base());
    const bad = { title: "Bad", pages: [{ id: "p", elements: [{ id: "q", type: "text", title: "Q", visibleIf: { question: "a", op: "zz", value: 1 } }] }] };
    const result = await generateInto(doc, () => bad, "survey", "x");
    expect(result.ok === false && result.errors[0]).toMatch(/^pages\.0\.elements\.0\.visibleIf\.op: /);
  });

  it("adds suggested questions after the selection, with fresh ids, as one undo step", async () => {
    const doc = createDocument(base());
    doc.select("q1");
    const result = await generateInto(
      doc,
      () => ({ elements: [{ id: "q2", type: "rating", title: "How likely?" }, { type: "boolean", title: "Again?" }] }),
      "questions",
      "",
    );
    expect(result).toEqual({ ok: true, ids: ["q3", "boolean2"] });
    expect(doc.survey.pages[0]!.elements.map((e) => e.id)).toEqual(["q1", "q3", "boolean2", "q2"]);
    expect(doc.state.selected).toBe("q3");
    expect(doc.state.undoLabel).toBe("Add suggested questions");
    doc.undo();
    expect(doc.survey).toEqual(base());
  });

  it("rejects suggested questions that are not valid, adding none of them", async () => {
    const doc = createDocument(base());
    for (const output of [
      [{ id: "ok", type: "text", title: "Fine" }, { id: "bad", type: "rating", title: "Bad", min: "one" }],
      [{ title: "No type" }],
      [],
      { nothing: true },
    ]) {
      const result = await generateInto(doc, () => output, "questions", "");
      expect(result.ok).toBe(false);
      expect(doc.survey).toEqual(base());
      expect(doc.state.canUndo).toBe(false);
    }
  });

  it("reports a generator that fails", async () => {
    const doc = createDocument(base());
    const result = await generateInto(doc, async () => {
      throw new Error("The model is busy");
    }, "questions", "");
    expect(result).toEqual({ ok: false, errors: ["The model is busy"] });
  });
});

describe("the Generate tab", () => {
  it("is shown only with a generate function, and adds what it returns", async () => {
    const without = document.createElement("div");
    mountEditor(without, { survey: base(), preview: false });
    flushSync();
    expect([...without.querySelectorAll("[role=tab]")].map((t) => t.textContent)).not.toContain("Generate");

    const target = document.createElement("div");
    const generate = vi.fn(async () => [{ id: "nps", type: "rating", title: "Recommend us?" }]);
    mountEditor(target, { survey: base(), preview: false, view: "generate", generate });
    flushSync();
    const write = target.querySelector<HTMLButtonElement>(".kv-generate-survey")!;
    expect(write.disabled).toBe(true); // needs a description
    target.querySelector<HTMLButtonElement>(".kv-generate-questions")!.click();
    await tick();
    flushSync();
    expect(generate).toHaveBeenCalledOnce();
    expect(target.textContent).toContain("Added 1 suggested question. Undo takes it out.");
    expect(target.querySelector(".kv-editor-tab-on")?.textContent).toBe("Design");
    expect(target.querySelector(".kv-editor-undo")?.getAttribute("title")).toBe("Undo Add suggested question");
  });

  it("shows why nothing changed when the answer is invalid", async () => {
    const target = document.createElement("div");
    mountEditor(target, { survey: base(), preview: false, view: "generate", generate: () => '{"pages": [{"id": "p", "elements": [{"id": "x", "type": "nope"}]}]}' });
    flushSync();
    const prompt = target.querySelector<HTMLTextAreaElement>(".kv-generate-prompt")!;
    prompt.value = "anything";
    prompt.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    target.querySelector<HTMLButtonElement>(".kv-generate-survey")!.click();
    await tick();
    flushSync();
    expect(target.querySelector(".kv-generate-errors")?.textContent).toMatch(/Nothing was changed:.*pages\.0\.elements\.0/s);
    expect(target.querySelector<HTMLButtonElement>(".kv-editor-undo")!.disabled).toBe(true);
  });
});
