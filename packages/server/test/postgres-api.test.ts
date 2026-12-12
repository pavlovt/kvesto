import { describe, expect, it } from "vitest";
import { createApp, openAccess } from "../src/index.js";
import { backends } from "./backends.js";

const survey = {
  schemaVersion: 1,
  id: "pg",
  title: "Postgres",
  settings: { maxResponses: 2 },
  pages: [{ id: "p", elements: [{ id: "name", type: "text", title: "Name", pii: true }, { id: "score", type: "rating", title: "Score", max: 5 }] }],
};
const json = { "content-type": "application/json" };

// The HTTP API over each Postgres: the same flows the SQLite tests run, in short.
describe.each(backends.filter((b) => b.name.startsWith("postgres")))("the API on $name", ({ make }) => {
  it("creates a survey, takes responses with a limit, filters them and exports", async () => {
    const app = createApp({ repository: await make(), authorize: openAccess });
    expect((await app.request("/surveys", { method: "POST", body: JSON.stringify(survey), headers: json })).status).toBe(201);
    expect((await app.request("/surveys", { method: "POST", body: JSON.stringify(survey), headers: json })).status).toBe(409);
    const send = (answers: unknown, status = "complete") => app.request("/surveys/pg/responses", { method: "POST", body: JSON.stringify({ answers, status }), headers: json });
    const first = await send({ name: "Ann", score: 5 });
    expect(first.status).toBe(201);
    expect((await send({ name: "Bob", score: 2 })).status).toBe(201);
    expect((await send({ name: "Cy", score: 3 })).status).toBe(409); // the survey takes two
    const list = (await (await app.request("/surveys/pg/responses?answer=score:5")).json()) as { items: { answers: { name: string } }[] };
    expect(list.items.map((r) => r.answers.name)).toEqual(["Ann"]);
    const all = (await (await app.request("/surveys/pg/responses")).json()) as { items: unknown[] };
    expect(all.items).toHaveLength(2);
    const csv = await (await app.request("/surveys/pg/responses.csv")).text();
    expect(csv).toContain("Ann");
    expect((await app.request("/surveys")).status).toBe(200);
    expect((await app.request("/surveys/pg", { method: "DELETE" })).status).toBe(204);
  });

  it("resumes a partial response with its token and completes it once", async () => {
    const app = createApp({ repository: await make(), authorize: openAccess });
    await app.request("/surveys", { method: "POST", body: JSON.stringify({ ...survey, settings: {} }), headers: json });
    const made = await app.request("/surveys/pg/responses", { method: "POST", body: JSON.stringify({ answers: { name: "Ann" }, status: "partial" }), headers: json });
    expect(made.status).toBe(201);
    const { id, resumeToken } = (await made.json()) as { id: string; resumeToken: string };
    const patch = (body: unknown) => app.request(`/surveys/pg/responses/${id}`, { method: "PATCH", body: JSON.stringify(body), headers: json });
    expect((await patch({ answers: { name: "Ann", score: 4 }, status: "complete" })).status).toBe(400); // no token
    const done = await patch({ token: resumeToken, answers: { name: "Ann", score: 4 }, status: "complete" });
    expect(done.status).toBe(200);
    const again = await patch({ token: resumeToken, answers: { name: "Ann", score: 1 }, status: "complete" });
    expect(again.status).toBe(409);
  });
});
