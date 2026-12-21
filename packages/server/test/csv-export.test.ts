import { describe, expect, it } from "vitest";
import { responsesToCsv } from "@kvesto/core";
import type { Survey } from "@kvesto/schema";
import { anyAuthorize, createApp, createSqliteDb, drizzleRepository, tokenAuth } from "../src/index.js";

const ADMIN = "admin-key-for-csv-export-tests";
const survey = {
  schemaVersion: 1,
  id: "csv",
  title: "CSV",
  hiddenFields: ["src"],
  pages: [
    {
      id: "p",
      elements: [
        { id: "name", type: "text", title: "Name" },
        { id: "g", type: "grid", title: "G", addRows: true, rows: [{ value: "r", label: "Row" }], columns: [{ value: "c", label: "C", cellType: "text" }] },
        { id: "kids", type: "panel", repeat: {}, elements: [{ id: "kid", type: "text", title: "Kid" }, { id: "toys", type: "panel", repeat: {}, elements: [{ id: "toy", type: "text", title: "Toy" }] }] },
      ],
    },
  ],
} as unknown as Survey;

describe("CSV export over several pages", () => {
  it("is the CSV of all the responses at once, for the first answers too, with the shape read as a union", async () => {
    const repository = drizzleRepository(createSqliteDb(":memory:"));
    await repository.createSurvey(survey);
    const app = createApp({ repository, publicUrl: "http://k.test", authorize: anyAuthorize(tokenAuth({ store: repository, adminKeys: [ADMIN] })) });
    const ids: string[] = [];
    for (let i = 0; i < 1100; i++) {
      const answers: Record<string, unknown> = { name: `n${i}` };
      if (i % 97 === 0) answers.g = { r: { c: "1" }, [`extra${i % 3}`]: { c: "2" }, "5": { c: "3" } };
      if (i % 211 === 0) answers.kids = Array.from({ length: 1 + (i % 4) }, (_, k) => ({ kid: `k${k}`, toys: Array.from({ length: k }, () => ({ toy: "t" })) }));
      if (i === 3) answers.g = "garbage";
      if (i === 5) answers.kids = [null, "x", { toys: 4 }];
      ids.push((await repository.saveResponse("csv", { answers } as never, i % 50 === 0 ? { hidden: { src: `s${i}` } } : undefined)).id);
    }
    const edited = [ids[0]!, ids[97]!, ids[211]!, ids[1000]!];
    for (const id of edited) await repository.editAnswers("csv", id, { name: "changed", g: { late: { c: "9" } }, kids: [{ kid: "z", toys: [{}, {}, {}, {}, {}] }] }, "ann", null);
    const get = async (query: string) => "\uFEFF" + (await (await app.request(`http://k.test/surveys/csv/responses.csv${query}`, { headers: { authorization: `Bearer ${ADMIN}` } })).text());
    const all = async () => {
      const out = [];
      for (let offset = 0; ; offset += 500) {
        const page = await repository.listResponsesPage("csv", { limit: 500, offset });
        out.push(...page);
        if (page.length < 500) return out;
      }
    };
    const current = await all();
    expect(await get("")).toBe(responsesToCsv(survey, current));
    const originals = await repository.originalAnswers("csv");
    expect(originals.size).toBe(edited.length);
    const first = current.map((r) => (originals.has(r.id) ? { ...r, answers: originals.get(r.id)! } : r));
    expect(await get("?answers_as=original")).toBe(responsesToCsv(survey, first));
    expect(await get("?answers_as=original&values=true")).toBe(responsesToCsv(survey, first, { values: true }));
  });
});
