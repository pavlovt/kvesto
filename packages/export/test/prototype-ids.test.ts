import { describe, expect, it } from "vitest";
import { SurveySchema, type SurveyResponse } from "@kvesto/core";
import { responsesToGeoJson, responsesToR, statTable } from "../src/index.js";

/** Question ids that are also names on `Object.prototype` (S26): an unanswered one is empty, not a function. */
const survey = SurveySchema.parse({
  schemaVersion: 1,
  id: "proto",
  title: "Prototype ids",
  hiddenFields: ["valueOf"],
  pages: [
    {
      id: "constructor",
      elements: [
        { id: "constructor", type: "text", title: "Name" },
        { id: "__proto__", type: "single-choice", title: "Pick", choices: [{ value: "toString", label: "To string" }, { value: "valueOf", label: "Value of" }] },
        { id: "hasOwnProperty", type: "matrix", title: "Rate", rows: [{ value: "__proto__", label: "Row P" }], columns: [{ value: "constructor", label: "C" }] },
        { id: "toString", type: "location", title: "Where" },
      ],
    },
  ],
});

const responses: SurveyResponse[] = [
  { id: "r1", surveyId: "proto", createdAt: "2026-01-01T00:00:00Z", answers: JSON.parse('{"__proto__":"valueOf","constructor":"Ann","hasOwnProperty":{"__proto__":"constructor"},"toString":{"type":"Point","coordinates":[23,42]}}') },
  { id: "r2", surveyId: "proto", createdAt: "2026-01-02T00:00:00Z", answers: {}, meta: { hidden: {} } },
];

describe("question ids that are Object.prototype names (S26)", () => {
  it("exports answers and leaves unanswered ones empty", () => {
    const table = statTable(survey, responses);
    const byLabel = new Map(table.map((v) => [v.label, v.values]));
    expect(byLabel.get("Name")).toEqual(["Ann", ""]);
    expect(byLabel.get("Pick")).toEqual([2, null]);
    expect(byLabel.get("Rate: Row P")).toEqual([1, null]);
    expect(byLabel.get("Hidden field valueOf")).toEqual(["", ""]);
    const { csv } = responsesToR(survey, responses);
    expect(csv).not.toMatch(/function|\[object/);
  });

  it("exports a location answered under a prototype id", () => {
    const collection = responsesToGeoJson(survey, responses);
    expect(collection.features).toHaveLength(1);
  });
});
