import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { SurveySchema, surveyIssues } from "@kvesto/schema";
import type { SurveyRepository } from "./repository.js";

export interface SeedResult {
  /** Surveys added to the database. */
  created: string[];
  /** Files whose survey was already there, so nothing was changed. */
  existing: string[];
  /** Files that aren't a valid survey, with why. */
  invalid: { file: string; problem: string }[];
}

/**
 * Add the surveys in `dir` (`*.json`) that the database doesn't have yet. A survey that is already there is never
 * touched, so edits made in the app survive a restart. This is how a new project's example survey gets in.
 */
export async function seedSurveys(repository: Pick<SurveyRepository, "surveyExists" | "createSurvey">, dir: string): Promise<SeedResult> {
  const result: SeedResult = { created: [], existing: [], invalid: [] };
  const names = (await readdir(dir)).filter((n) => n.endsWith(".json")).sort();
  for (const name of names) {
    let problem: string | null = null;
    try {
      const parsed = SurveySchema.safeParse(JSON.parse(await readFile(join(dir, name), "utf8")));
      if (parsed.success) {
        if (await repository.surveyExists(parsed.data.id)) result.existing.push(name);
        else {
          await repository.createSurvey(parsed.data);
          result.created.push(parsed.data.id);
        }
      } else problem = surveyIssues(parsed.error).map((i) => `${i.path.join(".") || "(survey)"}: ${i.message}`).join("; ");
    } catch (e) {
      problem = e instanceof Error ? e.message : String(e);
    }
    if (problem) result.invalid.push({ file: name, problem });
  }
  return result;
}
