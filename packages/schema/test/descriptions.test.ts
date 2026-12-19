import { describe, expect, it } from "vitest";
import { BuiltinQuestionSchema, surveyJsonSchema } from "../src/index.js";

type Json = Record<string, unknown>;

describe("descriptions", () => {
  it("every field of every built-in question type, inherited ones included, has a description", () => {
    const missing: string[] = [];
    for (const option of BuiltinQuestionSchema.options) {
      for (const [key, field] of Object.entries(option.shape)) {
        if (key === "type") continue;
        const description = (field as { meta(): { description?: string } | undefined }).meta()?.description;
        if (!description) missing.push(`${option.shape.type.value}.${key}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("reach the JSON Schema: every property of every question type has one, directly or through its $ref", () => {
    const schema = surveyJsonSchema() as Json;
    const defs = schema.$defs as Record<string, Json>;
    const describe = (node: Json): string | undefined => {
      if (typeof node.description === "string") return node.description;
      const ref = typeof node.$ref === "string" ? defs[node.$ref.replace("#/$defs/", "")] : undefined;
      return ref ? describe(ref) : undefined;
    };
    // The question types are the alternatives of the element union that have a `type` constant.
    const shapes: Json[] = [];
    const visit = (node: unknown): void => {
      if (!node || typeof node !== "object") return;
      const n = node as Json;
      if (typeof n.$ref === "string") return visit(defs[n.$ref.replace("#/$defs/", "")]);
      for (const list of [n.anyOf, n.oneOf]) if (Array.isArray(list)) list.forEach(visit);
      const type = (n.properties as Json | undefined)?.type as Json | undefined;
      if (type && typeof type.const === "string" && type.const !== "panel" && type.const !== "content" && type.const !== "image") shapes.push(n);
    };
    visit(defs.Element);
    expect(shapes.length).toBe(BuiltinQuestionSchema.options.length);
    const missing: string[] = [];
    for (const shape of shapes) {
      for (const [key, property] of Object.entries(shape.properties as Record<string, Json>)) {
        if (key !== "type" && !describe(property)) missing.push(`${(shape.properties as Json).type && ((shape.properties as Record<string, Json>).type!.const as string)}.${key}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
