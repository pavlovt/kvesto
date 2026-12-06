import { describe, expect, it } from "vitest";
import { createApp, createSqliteDb, drizzleRepository, openAccess, type Authorize } from "../src/index.js";

const survey = {
  schemaVersion: 1,
  id: "field",
  title: "Field visit",
  pages: [
    {
      id: "p",
      elements: [
        { id: "spot", type: "location", title: "Where are you?", mode: "point", minAccuracy: 50 },
        { id: "route", type: "location", title: "Route", mode: "path" },
        { id: "code", type: "barcode", title: "Asset tag", formats: ["qr_code"] },
        { id: "photo", type: "file", title: "Photo", accept: ["image/*"], capture: "environment", maxImageWidth: 1200 },
      ],
    },
  ],
};

const setup = (authorize: Authorize = openAccess) => {
  const app = createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize });
  const send = (method: string, path: string, body?: unknown) =>
    app.request(`http://kvesto.test${path}`, { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), headers: { "content-type": "application/json" } });
  return { send, ready: send("POST", "/surveys", survey) };
};

const point = { type: "Point", coordinates: [23.32, 42.7], accuracy: 12 };

describe("location and barcode answers", () => {
  it("stores valid GeoJSON and a scanned code", async () => {
    const { send, ready } = setup();
    expect((await ready).status).toBe(201);
    const res = await send("POST", "/surveys/field/responses", { answers: { spot: point, route: { type: "LineString", coordinates: [[1, 2], [3, 4]] }, code: { text: "A-1", format: "qr_code" } } });
    expect(res.status).toBe(201);
    const list = await (await send("GET", "/surveys/field/responses")).json();
    expect(list.items[0].answers.spot).toEqual(point);
  });

  it("rejects invalid GeoJSON, an answer of the wrong shape and a position that is not accurate enough", async () => {
    const { send, ready } = setup();
    await ready;
    const bad: Record<string, unknown>[] = [
      { spot: { type: "Point", coordinates: [500, 0] } },
      { spot: { type: "Point", coordinates: [1, 2], accuracy: 400 } },
      { spot: { type: "LineString", coordinates: [[1, 2], [3, 4]] } },
      { route: { type: "LineString", coordinates: [[1, 2]] } },
      { route: { type: "Point", coordinates: [1, 2] } },
      { spot: "42.7,23.3" },
      { code: { text: "A-1", format: "ean_13" } },
      { code: { text: "" } },
    ];
    for (const answers of bad) expect((await send("POST", "/surveys/field/responses", { answers })).status, JSON.stringify(answers)).toBe(400);
  });

  it("treats a location as personal data unless the survey says otherwise", async () => {
    const noPii: Authorize = (_c, r) => r.action !== "response:read-pii";
    const { send, ready } = setup(noPii);
    await ready;
    await send("POST", "/surveys/field/responses", { answers: { spot: point, code: { text: "A-1" } } });
    const list = await (await send("GET", "/surveys/field/responses")).json();
    expect(JSON.stringify(list.items[0].answers)).not.toContain("42.7");
    expect(list.items[0].answers.code).toEqual({ text: "A-1" });
  });
});
