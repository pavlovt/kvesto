import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createSqliteDb, drizzleRepository } from "../src/index.js";
import { seedSurveys } from "../src/seed.js";

const survey = (id: string, title = "T") => JSON.stringify({ schemaVersion: 1, id, title, pages: [{ id: "p", elements: [{ id: "q", type: "text", title: "Q" }] }] });
const dirs: string[] = [];
const folder = (files: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), "kvesto-seed-"));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

describe("seedSurveys", () => {
  it("adds surveys that aren't there yet, and never changes one that is", async () => {
    const repo = drizzleRepository(createSqliteDb(":memory:"));
    const dir = folder({ "a.json": survey("a", "From file"), "b.json": survey("b"), "notes.txt": "ignored" });
    expect(await seedSurveys(repo, dir)).toEqual({ created: ["a", "b"], existing: [], invalid: [] });
    await repo.saveSurvey(JSON.parse(survey("a", "Edited in the app")));
    expect(await seedSurveys(repo, dir)).toEqual({ created: [], existing: ["a.json", "b.json"], invalid: [] });
    expect((await repo.loadSurvey("a"))!.title).toBe("Edited in the app");
  });

  it("reports files that are not valid surveys, and carries on with the rest", async () => {
    const repo = drizzleRepository(createSqliteDb(":memory:"));
    const dir = folder({ "bad.json": "{ nope", "wrong.json": JSON.stringify({ id: "x" }), "good.json": survey("good") });
    const result = await seedSurveys(repo, dir);
    expect(result.created).toEqual(["good"]);
    expect(result.invalid.map((i) => i.file)).toEqual(["bad.json", "wrong.json"]);
    expect(result.invalid[1]!.problem).toContain("schemaVersion");
  });

  it("says which field of which question is wrong", async () => {
    const repo = drizzleRepository(createSqliteDb(":memory:"));
    const bad = JSON.stringify({ schemaVersion: 1, id: "x", title: "T", pages: [{ id: "p", elements: [{ id: "q", type: "text", title: "Q", visibleIf: { op: "nope" } }] }] });
    const result = await seedSurveys(repo, folder({ "bad.json": bad }));
    expect(result.invalid[0]!.problem).toContain("pages.0.elements.0.visibleIf");
  });
});
