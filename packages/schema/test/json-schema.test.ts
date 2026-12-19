import { readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { SURVEY_JSON_SCHEMA_URL, SurveySchema, surveyJsonSchema } from "../src/index.js";
import { advancedSurvey, feedbackSurvey, panelSurvey, repeatSurvey } from "../../core/test/fixtures.js";
import { surveyTemplates } from "../../core/src/templates.js";

const validate = new Ajv2020({ strict: false }).compile(surveyJsonSchema());

describe("surveyJsonSchema", () => {
  it("accepts the fixture surveys, which SurveySchema also accepts", () => {
    for (const survey of [feedbackSurvey, advancedSurvey, panelSurvey, repeatSurvey, ...surveyTemplates.map((t) => t.survey)]) {
      expect(SurveySchema.safeParse(survey).success).toBe(true);
      expect(validate(survey), JSON.stringify(validate.errors)).toBe(true);
    }
  });

  it("accepts a $schema link in the survey file", () => {
    expect(validate({ ...feedbackSurvey, $schema: SURVEY_JSON_SCHEMA_URL })).toBe(true);
    expect(SurveySchema.parse({ ...feedbackSurvey, $schema: SURVEY_JSON_SCHEMA_URL }).$schema).toBe(SURVEY_JSON_SCHEMA_URL);
  });

  it("rejects invalid documents", () => {
    expect(validate({ ...feedbackSurvey, schemaVersion: 2 })).toBe(false);
    expect(validate({ ...feedbackSurvey, pages: [] })).toBe(false);
    const badType = structuredClone(feedbackSurvey);
    (badType.pages[0]!.elements[0] as { type: string }).type = "nope";
    expect(validate(badType)).toBe(false);
  });

  it("is a fraction of the size it had when every use of a shared shape was written out (165 KB minified)", () => {
    // 46 KB without the descriptions of the fields (M92 2.3), about 69 KB with them.
    expect(JSON.stringify(surveyJsonSchema()).length).toBeLessThan(100_000);
    expect(JSON.stringify(surveyJsonSchema(), null, 2).length).toBeLessThan(200_000);
  });

  it("writes the answer value and the GeoJSON shape once, as definitions", () => {
    const schema = surveyJsonSchema();
    const text = JSON.stringify(schema);
    expect(Object.keys(schema.$defs as object)).toEqual(expect.arrayContaining(["ItemAnswerValue", "LocationAnswer", "Condition", "Validator", "Element"]));
    expect(text.split('"enum":["Point","LineString","Polygon"]')).toHaveLength(2);
    const answerValue = JSON.stringify((schema.$defs as Record<string, unknown>).ItemAnswerValue);
    expect(text.split(answerValue)).toHaveLength(2);
  });

  it("names its definitions: the shared shapes by what they are, the fields by their property, and drops the safe-integer bounds", () => {
    const schema = surveyJsonSchema();
    const names = Object.keys(schema.$defs as object);
    expect(names).toEqual(expect.arrayContaining(["Identifier", "DisplayText", "LocalizedText", "Choice", "title", "visibleIf", "validators"]));
    expect(names.filter((n) => n.startsWith("__schema")).length).toBeLessThanOrEqual(3);
    expect(JSON.stringify(schema)).not.toContain("9007199254740991");
  });

  it("has no definition that nothing refers to, and no reference to a missing one", () => {
    const schema = surveyJsonSchema();
    const defs = Object.keys(schema.$defs as object);
    const text = JSON.stringify(schema);
    const refs = new Set([...text.matchAll(/"#\/\$defs\/([^"]+)"/g)].map((m) => m[1]));
    expect([...refs].filter((r) => !defs.includes(r!))).toEqual([]);
    expect(defs.filter((d) => !refs.has(d))).toEqual([]);
  });

  it("is written to dist/survey.schema.json by the build, minified", () => {
    const raw = readFileSync(new URL("../dist/survey.schema.json", import.meta.url), "utf8");
    expect(raw.trimEnd()).not.toContain("\n");
    const file = JSON.parse(raw);
    expect(file).toEqual(surveyJsonSchema());
    expect(file.$id).toBe(SURVEY_JSON_SCHEMA_URL);
  });
});
