import { describe, expect, it } from "vitest";
import { responsesToGeoJson } from "../src/index.js";

const survey = {
  schemaVersion: 1,
  id: "field",
  title: "Field",
  pages: [{ id: "p", elements: [
    { id: "spot", type: "location", title: "Spot", mode: "point" },
    { id: "route", type: "location", title: "Route", mode: "path" },
    { id: "name", type: "text", title: "Name" },
  ] }],
} as never;
const response = (id: string, answers: Record<string, unknown>) => ({ id, surveyId: "field", createdAt: "2026-01-01T00:00:00Z", answers }) as never;

describe("responsesToGeoJson", () => {
  it("makes one feature per location answer, with where it came from", () => {
    const out = responsesToGeoJson(survey, [
      response("r1", { spot: { type: "Point", coordinates: [23.3, 42.7], accuracy: 9 }, route: { type: "LineString", coordinates: [[1, 2], [3, 4]] }, name: "Ana" }),
      response("r2", { spot: { type: "Point", coordinates: [24, 43] } }),
    ]);
    expect(out.type).toBe("FeatureCollection");
    expect(out.features).toHaveLength(3);
    expect(out.features[0]).toEqual({
      type: "Feature",
      geometry: { type: "Point", coordinates: [23.3, 42.7] },
      properties: { responseId: "r1", questionId: "spot", question: "Spot", createdAt: "2026-01-01T00:00:00Z", accuracy: 9 },
    });
    expect(responsesToGeoJson(survey, [response("r1", { spot: { type: "Point", coordinates: [1, 2] }, route: { type: "LineString", coordinates: [[1, 2], [3, 4]] } })], { questionId: "route" }).features).toHaveLength(1);
  });

  it("leaves out missing, masked and invalid answers", () => {
    const out = responsesToGeoJson(survey, [response("r1", { spot: "●●●" }), response("r2", {}), response("r3", { spot: { type: "Point", coordinates: [999, 0] } })]);
    expect(out.features).toEqual([]);
  });
});
