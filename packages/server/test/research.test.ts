import { describe, expect, it } from "vitest";
import { createApp, createSqliteDb, drizzleRepository, openAccess } from "../src/index.js";

const abc = [{ value: "a", label: "Apple" }, { value: "b", label: "Banana" }, { value: "c", label: "Cherry" }];
const survey = {
  schemaVersion: 1,
  id: "research",
  title: "Research",
  pages: [
    {
      id: "p",
      elements: [
        { id: "split", type: "constant-sum", title: "Split", choices: abc, total: 100, required: true },
        { id: "spot", type: "hotspot", title: "Spot", image: "/p.png", alt: "Plan", regions: [{ shape: "circle", value: "hall", label: "Hall", x: 50, y: 50, radius: 10 }] },
        { id: "sort", type: "card-sort", title: "Sort", cards: abc, groups: [{ value: "g1", label: "One" }, { value: "g2", label: "Two" }] },
        { id: "md", type: "maxdiff", title: "MaxDiff", choices: abc, sets: 2, perSet: 3 },
      ],
    },
  ],
};

describe("research question types (M55)", () => {
  const setup = async () => {
    const app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess });
    const json = { "content-type": "application/json" };
    expect((await app.request("/surveys", { method: "POST", body: JSON.stringify(survey), headers: json })).status).toBe(201);
    return (answers: unknown) => app.request("/surveys/research/responses", { method: "POST", body: JSON.stringify({ answers }), headers: json });
  };
  const good = { split: { a: "50", b: "30", c: "20" }, spot: "hall", sort: { a: "g1", b: "g2" }, md: { "1": ["a", "b", "c"], "2": ["c", "a", "b"] } };

  it("accepts valid answers and refuses the ones that break a rule", async () => {
    const answer = await setup();
    expect((await answer(good)).status).toBe(201);
    // The shares don't add up, a share is negative, an option is unknown.
    expect((await answer({ ...good, split: { a: "50", b: "30" } })).status).toBe(400);
    expect((await answer({ ...good, split: { a: "-5", b: "55", c: "50" } })).status).toBe(400);
    expect((await answer({ ...good, split: { z: "100" } })).status).toBe(400);
    expect((await answer({ ...good, spot: "attic" })).status).toBe(400);
    expect((await answer({ ...good, sort: { a: "g3" } })).status).toBe(400);
    expect((await answer({ ...good, md: { "1": ["a", "a", "b"] } })).status).toBe(400);
    expect((await answer({ ...good, md: { "3": ["a", "b", "c"] } })).status).toBe(400);
    expect((await answer({ spot: "hall" })).status).toBe(400); // the required split is missing
  });

  it("refuses a survey whose research question is malformed", async () => {
    const app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess });
    const bad = { ...survey, id: "bad", pages: [{ id: "p", elements: [{ id: "md", type: "maxdiff", title: "M", choices: abc, perSet: 5 }] }] };
    expect((await app.request("/surveys", { method: "POST", body: JSON.stringify(bad), headers: { "content-type": "application/json" } })).status).toBe(400);
  });
});
