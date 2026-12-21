// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import type { SurveyInput } from "@kvesto/schema";
import {
  SurveySchema,
  answersJsonSchema,
  buildReport,
  generateResponses,
  createSurvey,
  crossTab,
  mountSurvey,
  pipeText,
  resolveLogic,
  responseRow,
  responseColumns,
  responsesToCsv,
  summarizeResponses,
  validateAnswers,
  type SurveyResponse,
} from "../src/index.js";

/**
 * Ids that are also names on `Object.prototype` (S26). The format allows them, so every lookup by id must read own
 * properties only: an unanswered `constructor` is not the `Object` function, and an answer to `__proto__` is data.
 */
export const prototypeSurvey: SurveyInput = {
  schemaVersion: 1,
  id: "proto",
  title: "Prototype ids",
  pages: [
    {
      id: "constructor",
      elements: [
        { id: "constructor", type: "text", title: "Name" },
        {
          id: "__proto__",
          type: "single-choice",
          title: "Pick one",
          required: true,
          choices: [
            { value: "toString", label: "To string" },
            { value: "hasOwnProperty", label: "Has own" },
          ],
        },
        {
          id: "toString",
          type: "text",
          title: "You picked {__proto__}, {constructor}",
          visibleIf: { question: "__proto__", op: "eq", value: "toString" },
        },
        {
          id: "hasOwnProperty",
          type: "matrix",
          title: "Rate",
          rows: [
            { value: "constructor", label: "Row C" },
            { value: "__proto__", label: "Row P" },
          ],
          columns: [
            { value: "valueOf", label: "Good" },
            { value: "toString", label: "Bad" },
          ],
        },
      ],
    },
    { id: "__proto__", elements: [{ id: "valueOf", type: "comment", title: "Last {hasOwnProperty.constructor}" }] },
  ],
};

const survey = SurveySchema.parse(prototypeSurvey);
const own = (o: object) => Object.keys(o).sort();
/** Answers as they arrive over the wire: `JSON.parse` makes `__proto__` an own property. */
const wire = (json: string) => JSON.parse(json) as Record<string, unknown>;
const response = (answers: Record<string, unknown>, i: number): SurveyResponse => ({
  id: String(i),
  surveyId: "proto",
  createdAt: new Date(i).toISOString(),
  answers: answers as SurveyResponse["answers"],
});

describe("question ids that are Object.prototype names (S26)", () => {
  it("the schema accepts the ids", () => {
    expect(survey.pages[0]!.elements.map((e) => e.id)).toEqual(["constructor", "__proto__", "toString", "hasOwnProperty"]);
  });

  it("validates required and unanswered optional questions", () => {
    expect(validateAnswers(survey, {}).issues.map((i) => i.questionId)).toEqual(["__proto__"]);
    const answers = wire('{"__proto__":"hasOwnProperty"}');
    expect(validateAnswers(survey, answers as never).issues).toEqual([]);
    const full = wire('{"__proto__":"toString","constructor":"Ann","toString":"x","hasOwnProperty":{"constructor":"valueOf","__proto__":"toString"},"valueOf":"y"}');
    expect(validateAnswers(survey, full as never).issues).toEqual([]);
    expect(validateAnswers(survey, wire('{"__proto__":"valueOf"}') as never).issues.map((i) => i.questionId)).toEqual(["__proto__"]);
  });

  it("evaluates conditions and pipes answers", () => {
    expect(resolveLogic(survey, {}).visibleQuestions.has("toString")).toBe(false);
    const answers = wire('{"__proto__":"toString"}') as never;
    expect(resolveLogic(survey, answers).visibleQuestions.has("toString")).toBe(true);
    expect(pipeText("You picked {__proto__}, {constructor}.", survey, answers)).toBe("You picked To string, .");
    expect(pipeText("{toString}|{hasOwnProperty.constructor}|{valueOf}", survey, {})).toBe("||");
  });

  it("runs the model: required errors, answers and completion", async () => {
    const onComplete = vi.fn();
    const model = createSurvey({ survey: prototypeSurvey, onComplete });
    expect(model.next()).toBe(false);
    expect(own(model.snapshot.errors)).toEqual(["__proto__"]);
    model.setValue("__proto__", "toString");
    model.setValue("constructor", "Ann");
    model.setValue("hasOwnProperty", { constructor: "valueOf" });
    expect(model.isVisible("toString")).toBe(true);
    expect(model.getValue("toString")).toBeUndefined();
    expect(model.text("{constructor}/{toString}")).toBe("Ann/");
    expect(model.next()).toBe(true);
    model.setValue("valueOf", "done");
    await model.complete();
    const answers = onComplete.mock.calls[0]![0].response.answers;
    expect(own(answers)).toEqual(["__proto__", "constructor", "hasOwnProperty", "valueOf"]);
    expect(Object.hasOwn(answers, "__proto__")).toBe(true);
    expect(JSON.parse(JSON.stringify(answers)).__proto__).toBe("toString");
    expect(({} as Record<string, unknown>).toString).toBe(Object.prototype.toString);
  });

  it("starts from initial answers parsed from JSON", () => {
    const model = createSurvey({ survey: prototypeSurvey, initialAnswers: wire('{"__proto__":"hasOwnProperty"}') as never });
    expect(model.snapshot.answers.__proto__ as unknown).toBe("hasOwnProperty");
    expect(model.next()).toBe(true);
  });

  it("renders, shows the required error and completes", async () => {
    const target = document.createElement("div");
    document.body.append(target);
    const onComplete = vi.fn();
    const { destroy } = mountSurvey(target, { survey: prototypeSurvey, onComplete });
    const form = target.querySelector("form")!;
    const shown = (id: string) => !target.querySelector<HTMLElement>(`[data-question="${id}"]`)!.hidden;
    expect(shown("toString")).toBe(false);
    form.requestSubmit();
    expect(target.querySelector<HTMLElement>('[data-question="__proto__"] .kv-error')?.hidden).toBe(false);
    expect(target.querySelector<HTMLElement>('[data-question="constructor"] .kv-error')?.hidden ?? true).toBe(true);
    const pick = target.querySelector<HTMLInputElement>('[data-question="__proto__"] input[value="toString"]')!;
    pick.checked = true;
    pick.dispatchEvent(new Event("change"));
    expect(shown("toString")).toBe(true);
    expect(target.querySelector('[data-question="toString"]')!.textContent).toContain("You picked To string, ");
    expect(target.querySelector('[data-question="toString"]')!.textContent).not.toContain("function");
    const cell = target.querySelector<HTMLInputElement>('[data-question="hasOwnProperty"] input[aria-label="Row P: Bad"]')!;
    cell.checked = true;
    cell.dispatchEvent(new Event("change"));
    form.requestSubmit();
    expect(target.querySelector('[data-question="valueOf"]')).not.toBeNull();
    form.requestSubmit();
    await new Promise((r) => setTimeout(r, 0));
    expect(onComplete).toHaveBeenCalledOnce();
    const answers = onComplete.mock.calls[0]![0].response.answers;
    expect(own(answers)).toEqual(["__proto__", "hasOwnProperty"]);
    expect(JSON.stringify(answers)).toBe('{"__proto__":"toString","hasOwnProperty":{"__proto__":"toString"}}');
    destroy();
  });

  it("summarizes, tabulates, exports and reports", () => {
    const responses = [
      response(wire('{"__proto__":"toString","constructor":"Ann","hasOwnProperty":{"constructor":"valueOf"}}'), 1),
      response(wire('{"__proto__":"hasOwnProperty"}'), 2),
      response({}, 3),
    ];
    const byId = new Map(summarizeResponses(survey, responses).map((s) => [s.question.id, s]));
    expect(byId.get("__proto__")!.answered).toBe(2);
    expect(byId.get("__proto__")!.counts!.map((c) => c.count)).toEqual([1, 1]);
    expect(byId.get("constructor")!.answered).toBe(1);
    expect(byId.get("toString")!.answered).toBe(0);
    expect(byId.get("valueOf")!.answered).toBe(0);

    const columns = responseColumns(survey);
    const row = responseRow(survey, columns, responses[1]!);
    expect(JSON.stringify(row)).not.toMatch(/function|\[object/);
    expect(Object.values(row)).toContain("Has own");
    const csv = responsesToCsv(survey, responses);
    expect(csv).not.toMatch(/function|\[object/);
    expect(csv).toContain("Has own");
    expect(csv).toContain("Ann");

    const table = crossTab(survey, responses, "__proto__", "__proto__")!;
    expect(table.base).toBe(2);
    expect(table.rowTotals).toEqual([1, 1]);
    const report = buildReport(survey, responses, {}, 1);
    expect(JSON.stringify(report)).not.toMatch(/function|\[object/);
  });
  it("generates valid responses and describes the answers as JSON Schema", () => {
    const [answers] = generateResponses(survey, { count: 1, seed: "s26" });
    expect(Object.hasOwn(answers!, "__proto__")).toBe(true);
    expect(validateAnswers(survey, answers!).issues).toEqual([]);
    const schema = answersJsonSchema(survey) as { properties: Record<string, unknown>; required?: string[] };
    expect(Object.keys(schema.properties)).toEqual(expect.arrayContaining(["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"]));
    expect(schema.required).toEqual(["__proto__"]);
  });
});
