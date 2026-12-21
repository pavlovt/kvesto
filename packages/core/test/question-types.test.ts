// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSurvey,
  migrateSurvey,
  registerQuestionType,
  renderSurvey,
  summarizeResponses,
  unregisterQuestionType,
  validateAnswers,
  z,
  type QuestionTypeDefinition,
} from "../src/index.js";

/** A test type: a colour picker answering with "#rrggbb". */
export const colour: QuestionTypeDefinition = {
  type: "x-colour",
  label: "colour",
  schema: z.looseObject({ palette: z.array(z.string().regex(/^#[0-9a-f]{6}$/)).optional() }),
  validate: (_q, value) => (typeof value === "string" && /^#[0-9a-f]{6}$/.test(value) ? null : "Pick a colour."),
  render: ({ value, setValue, document, id, labelId }) => {
    const input = document.createElement("input");
    input.type = "color";
    input.id = id;
    input.setAttribute("aria-labelledby", labelId);
    input.value = typeof value === "string" ? value : "#000000";
    input.addEventListener("input", () => setValue(input.value));
    return { element: input, update: (v) => void (input.value = typeof v === "string" ? v : "#000000") };
  },
  summarize: (_q, values) => ({ samples: values.map(String), counts: [{ value: "dark", label: "Dark", count: values.filter((v) => v === "#000000").length }] }),
  editorDefaults: { palette: ["#ff0000"] },
};

const survey = {
  schemaVersion: 1,
  id: "c",
  title: "C",
  pages: [{ id: "p1", elements: [{ id: "fav", type: "x-colour", title: "Favourite colour", required: true, palette: ["#ff0000"] }] }],
};

afterEach(() => unregisterQuestionType("x-colour"));

describe("custom question types", () => {
  it("refuse surveys using an unregistered type, or breaking the type's schema", () => {
    expect(() => createSurvey({ survey })).toThrow('unknown question type "x-colour": register it with registerQuestionType');
    registerQuestionType(colour);
    const bad = structuredClone(survey);
    (bad.pages[0]!.elements[0] as { palette: string[] }).palette = ["red"];
    expect(() => createSurvey({ survey: bad })).toThrow('"fav" (palette.0)');
    expect(() => registerQuestionType({ type: "colour" as never })).toThrow('named "x-"');
  });

  it("render, validate and summarise through the registered definition", () => {
    registerQuestionType(colour);
    const target = document.createElement("div");
    const model = createSurvey({ survey });
    renderSurvey(target, model);
    const input = target.querySelector<HTMLInputElement>('[data-question="fav"] input[type="color"]')!;
    input.value = "#00ff00";
    input.dispatchEvent(new Event("input"));
    expect(model.getValue("fav")).toBe("#00ff00");

    const parsed = migrateSurvey(survey);
    expect(validateAnswers(parsed, { fav: "green" }).issues[0]!.message).toBe("Pick a colour.");
    expect(validateAnswers(parsed, { fav: "#123456" }).issues).toEqual([]);
    expect(validateAnswers(parsed, {}).issues[0]!.message).toBe("This question is required.");

    const responses = ["#000000", "#ffffff"].map((fav, i) => ({ id: String(i), surveyId: "c", createdAt: "", answers: { fav } }));
    expect(summarizeResponses(parsed, responses)[0]).toMatchObject({ answered: 2, counts: [{ value: "dark", count: 1 }] });
  });

  it("fall back to a text input and accept any answer without render and validate", () => {
    registerQuestionType({ type: "x-colour" });
    const target = document.createElement("div");
    renderSurvey(target, createSurvey({ survey }));
    expect(target.querySelector('[data-question="fav"] input[type="text"]')).not.toBeNull();
    expect(validateAnswers(migrateSurvey(survey), { fav: "anything" }).issues).toEqual([]);
  });

  describe("destroy on the view (G4)", () => {
    /** A type whose views count how often they are released, by question key. */
    const counted = () => {
      const made: string[] = [];
      const destroyed: string[] = [];
      registerQuestionType({
        type: "x-colour",
        render: ({ id, document }) => {
          made.push(id);
          return { element: document.createElement("span"), destroy: () => void destroyed.push(id) };
        },
      });
      return { made, destroyed };
    };
    const twoPages = {
      schemaVersion: 1,
      id: "c",
      title: "C",
      pages: [
        { id: "p1", elements: [{ id: "fav", type: "x-colour", title: "Favourite colour" }] },
        { id: "p2", elements: [{ id: "note", type: "text", title: "Note" }] },
      ],
    };

    it("is called when the page changes away from the question, and again for the view drawn on coming back", async () => {
      const { made, destroyed } = counted();
      const model = createSurvey({ survey: twoPages });
      renderSurvey(document.createElement("div"), model);
      expect(destroyed).toEqual([]);
      await model.next();
      expect(destroyed).toEqual(["kv-c-fav"]);
      model.prev();
      expect(made).toHaveLength(2);
      expect(destroyed).toHaveLength(1);
      await model.next();
      expect(destroyed).toHaveLength(2);
    });

    it("is called when the rendered survey is destroyed, and when the form gives way to the end screen", async () => {
      const { destroyed } = counted();
      const view = renderSurvey(document.createElement("div"), createSurvey({ survey }));
      view.destroy();
      expect(destroyed).toEqual(["kv-c-fav"]);

      const single = { ...survey, pages: [{ id: "p1", elements: [{ id: "fav", type: "x-colour", title: "Favourite colour" }] }] };
      const model = createSurvey({ survey: single });
      const shown = renderSurvey(document.createElement("div"), model);
      await model.complete();
      expect(model.snapshot.status).toBe("completed");
      expect(destroyed).toHaveLength(2);
      shown.destroy();
      expect(destroyed).toHaveLength(2); // once each
    });

    it("is called for the views of a repeating panel's items when the items are rebuilt", () => {
      const { made, destroyed } = counted();
      const repeated = {
        ...survey,
        pages: [{ id: "p1", elements: [{ id: "people", type: "panel", repeat: { min: 0 }, elements: [{ id: "fav", type: "x-colour", title: "Colour" }] }] }],
      };
      const model = createSurvey({ survey: repeated });
      const view = renderSurvey(document.createElement("div"), model);
      model.addItem("people");
      model.addItem("people");
      expect(made).toEqual(["kv-c-people.0.fav", "kv-c-people.0.fav", "kv-c-people.1.fav"]);
      expect(destroyed).toEqual(["kv-c-people.0.fav"]);
      model.removeItem("people", 0);
      expect(destroyed).toEqual(["kv-c-people.0.fav", "kv-c-people.0.fav", "kv-c-people.1.fav"]);
      view.destroy();
      expect(destroyed).toHaveLength(4);
      expect(made).toHaveLength(4);
    });

    it("is optional, and one that throws doesn't stop the others", async () => {
      registerQuestionType({ type: "x-colour", render: ({ document }) => ({ element: document.createElement("span"), destroy: () => { throw new Error("broken"); } }) });
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      const model = createSurvey({ survey: twoPages });
      const target = document.createElement("div");
      renderSurvey(target, model);
      await model.next();
      expect(target.querySelector('[data-question="note"]')).not.toBeNull();
      expect(errors).toHaveBeenCalled();
      errors.mockRestore();
    });
  });

  it("refuse answers to a type that is no longer registered", () => {
    const parsed = migrateSurvey(survey);
    expect(validateAnswers(parsed, { fav: "#000000" }).issues[0]!.message).toContain('unknown question type "x-colour"');
  });
});
