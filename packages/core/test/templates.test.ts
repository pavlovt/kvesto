// @vitest-environment happy-dom
import axe from "axe-core";
import { describe, expect, it } from "vitest";
import { createSurvey, getTemplate, libraryElement, findUnknownKeys, lintSurvey, localStorageStorage, memoryStorage, renderSurvey, SurveySchema, surveyTemplates } from "../src/index.js";

describe("survey templates", () => {
  it("has the four starters", () => {
    expect(surveyTemplates.map((t) => t.id)).toEqual(["customer-feedback", "nps", "event-registration", "job-application"]);
  });

  for (const template of surveyTemplates) {
    describe(template.name, () => {
      it("passes the schema, with its own id, and has nothing to lint", () => {
        const parsed = SurveySchema.safeParse(template.survey);
        expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
        expect(template.survey.id).toBe(template.id);
        expect(findUnknownKeys(template.survey)).toEqual([]);
        expect(template.description.length).toBeGreaterThan(0);
        expect(lintSurvey(SurveySchema.parse(template.survey)).filter((i) => i.severity === "warning")).toEqual([]);
      });

      it("has no axe violations on any page", async () => {
        const survey = SurveySchema.parse(template.survey);
        for (let page = 0; page < survey.pages.length; page++) {
          const target = document.createElement("main");
          document.body.append(target);
          const model = createSurvey({ survey });
          renderSurvey(target, model);
          for (let i = 0; i < page; i++) model.next();
          const result = await axe.run(target, { resultTypes: ["violations"], rules: { "color-contrast": { enabled: false } } });
          expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
          target.remove();
        }
      });
    });
  }

  it("gives a copy that can be edited without changing the template", () => {
    const copy = getTemplate("nps")!;
    copy.survey.title = "Changed";
    expect(getTemplate("nps")!.survey.title).not.toBe("Changed");
    expect(getTemplate("missing")).toBeUndefined();
  });
});

describe("the question library", () => {
  const panel = {
    id: "contact",
    type: "panel" as const,
    title: "Contact",
    visibleIf: { question: "x", op: "eq" as const, value: 1 },
    elements: [{ id: "email", type: "text" as const, title: "Email", requiredIf: { question: "x", op: "eq" as const, value: 1 }, resetIf: { question: "x", op: "eq" as const, value: 2 } }],
  };

  it("takes the conditions out of an element, and out of what is inside a panel", () => {
    const copy = libraryElement(panel) as unknown as { visibleIf?: unknown; elements: Record<string, unknown>[] };
    expect(copy.visibleIf).toBeUndefined();
    expect(copy.elements[0]).toEqual({ id: "email", type: "text", title: "Email" });
    expect(panel.visibleIf).toBeDefined(); // the original is untouched
  });

  for (const name of ["memory", "localStorage"] as const) {
    it(`is kept by the ${name} storage`, async () => {
      const store = name === "memory" ? memoryStorage() : localStorageStorage({ storage: fakeStorage() });
      expect(await store.listLibrary()).toEqual([]);
      const saved = await store.saveLibraryItem({ name: "Contact", element: libraryElement(panel) });
      expect(saved).toMatchObject({ name: "Contact" });
      expect((await store.listLibrary()).map((i) => i.id)).toEqual([saved.id]);
      await store.deleteLibraryItem(saved.id);
      expect(await store.listLibrary()).toEqual([]);
    });
  }
});

function fakeStorage(): Storage {
  const map = new Map<string, string>();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: (k) => void map.delete(k), clear: () => map.clear(), key: () => null, length: 0 } as Storage;
}
