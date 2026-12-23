import { describe, expect, it } from "vitest";
import { SurveySchema, type SurveyResponse } from "@kvesto/core";
import { responsesToDta, responsesToR, responsesToSav, statTable } from "../src/index.js";

const survey = SurveySchema.parse({
  schemaVersion: 1,
  id: "stats",
  title: "Проучване",
  hiddenFields: ["source"],
  pages: [
    {
      id: "p",
      elements: [
        { id: "role", type: "single-choice", title: "Role", choices: [{ value: "dev", label: "Developer" }, { value: "pm", label: "Продуктов мениджър" }] },
        { id: "likes", type: "multiple-choice", title: "Likes", choices: [{ value: "x", label: "X" }, { value: "y", label: "Y" }] },
        { id: "happy", type: "boolean", title: "Happy?" },
        { id: "score", type: "rating", title: "Score", min: 1, max: 5 },
        { id: "age", type: "text", inputType: "number", title: "Age" },
        { id: "note", type: "comment", title: "A very long variable title that goes on" },
        {
          id: "quality",
          type: "matrix",
          title: "Quality",
          rows: [{ value: "speed", label: "Speed" }],
          columns: [{ value: "bad", label: "Bad" }, { value: "good", label: "Good" }],
        },
      ],
    },
  ],
});

const responses: SurveyResponse[] = [
  { id: "r1", surveyId: "stats", createdAt: "2026-03-01T10:00:00Z", answers: { role: "dev", likes: ["x"], happy: true, score: 4, age: "31", note: "Добре", quality: { speed: "good" } }, meta: { hidden: { source: "mail" } } },
  { id: "r2", surveyId: "stats", createdAt: "2026-03-02T10:00:00Z", answers: { role: "pm", likes: ["x", "y"], happy: false, score: 2, note: "x".repeat(300) } },
  { id: "r3", surveyId: "stats", createdAt: "2026-03-03T10:00:00Z", answers: { happy: true } },
];

describe("statTable", () => {
  it("codes choices, expands multiple choice and keeps text as text", () => {
    const table = statTable(survey, responses);
    const by = (name: string) => table.find((v) => v.name === name)!;
    expect(table.map((v) => v.name)).toEqual(["id", "submitted", "status", "role", "likes_x", "likes_y", "happy", "score", "age", "note", "quality_speed", "hidden_source"]);
    expect(by("role")).toMatchObject({ kind: "number", values: [1, 2, null], valueLabels: [{ value: 1, label: "Developer" }, { value: 2, label: "Продуктов мениджър" }] });
    expect(by("likes_x").values).toEqual([1, 1, null]);
    expect(by("likes_y").values).toEqual([0, 1, null]);
    expect(by("happy").values).toEqual([1, 0, 1]);
    expect(by("score").values).toEqual([4, 2, null]);
    expect(by("age")).toMatchObject({ kind: "number", values: [31, null, null] });
    expect(by("note").kind).toBe("string");
    expect(by("quality_speed")).toMatchObject({ values: [2, null, null], valueLabels: [{ value: 1, label: "Bad" }, { value: 2, label: "Good" }] });
    expect(by("hidden_source").values).toEqual(["mail", "", ""]);
  });

  it("keeps a pick whose value contains the separator of a joined cell", () => {
    const choices = [{ value: "a", label: "A" }, { value: "b, c", label: "B, C" }, { value: "b", label: "B" }];
    const s = SurveySchema.parse({
      schemaVersion: 1,
      id: "c",
      title: "C",
      pages: [
        {
          id: "p",
          elements: [
            { id: "m", type: "multiple-choice", title: "M", choices },
            { id: "i", type: "image-choice", title: "I", multiple: true, choices: choices.map((c) => ({ ...c, imageUrl: "https://x/i.png" })) },
            { id: "h", type: "hotspot", title: "H", multiple: true, image: "https://x/h.png", alt: "H", regions: choices.map((c) => ({ ...c, shape: "rect", x: 0, y: 0, width: 10, height: 10 })) },
            { id: "kids", type: "panel", title: "K", repeat: {}, elements: [{ id: "k", type: "multiple-choice", title: "K", choices }] },
          ],
        },
      ],
    });
    const answers = { m: ["b, c"], i: ["b, c"], h: ["b, c"], kids: [{ k: ["a"] }, { k: ["b, c"] }] };
    const table = statTable(s, [{ id: "r", surveyId: "c", createdAt: "2026-03-01T10:00:00Z", answers }]);
    expect(table.filter((v) => v.values[0] === 1).map((v) => v.label)).toEqual(["M: B, C", "I: B, C", "H: B, C", "K (1): A", "K (2): B, C"]);
  });

  it("writes SPSS and Stata files for more responses than a call takes arguments", () => {
    const s = SurveySchema.parse({ schemaVersion: 1, id: "big", title: "Big", pages: [{ id: "p", elements: [{ id: "q", type: "text", title: "Q" }] }] });
    const rs: SurveyResponse[] = Array.from({ length: 200_000 }, (_, i) => ({ id: `r${i}`, surveyId: "big", createdAt: "2026-03-01T10:00:00Z", answers: { q: "x" } }));
    expect(responsesToSav(s, rs).length).toBeGreaterThan(rs.length);
    expect(responsesToDta(s, rs).length).toBeGreaterThan(rs.length);
  }, 60_000);

  it("adds a weight variable from a map or a function", () => {
    expect(statTable(survey, responses, { weights: { r1: 2, r2: 0.5 } }).at(-1)).toMatchObject({ name: "weight", values: [2, 0.5, 1] });
    expect(statTable(survey, responses, { weights: (r) => (r.id === "r3" ? 3 : undefined) }).at(-1)!.values).toEqual([1, 1, 3]);
  });

  it("keeps the weight variable's name unique when a question is named weight", () => {
    const s = SurveySchema.parse({ schemaVersion: 1, id: "w", title: "W", pages: [{ id: "p", elements: [{ id: "weight", type: "rating", title: "Weight", min: 1, max: 5 }] }] });
    const rs: SurveyResponse[] = [{ id: "a", surveyId: "w", createdAt: "2026-03-01T10:00:00Z", answers: { weight: 3 } }];
    const table = statTable(s, rs, { weights: { a: 2 } });
    const names = table.map((v) => v.name);
    expect(new Set(names).size).toBe(names.length);
    expect(table.filter((v) => v.name === "weight")).toMatchObject([{ label: "Response weight", values: [2] }]);
    expect(table.find((v) => v.label !== "Response weight" && v.values[0] === 3)!.name).not.toBe("weight");
    expect(responsesToR(s, rs, { weights: { a: 2 } }).script).toContain("weights = ~weight");
  });

  it("writes a negative number in the R csv without a leading quote, and still neutralises text", () => {
    const s = SurveySchema.parse({ schemaVersion: 1, id: "n", title: "N", pages: [{ id: "p", elements: [{ id: "t", type: "text", inputType: "number", title: "T" }, { id: "c", type: "comment", title: "C" }] }] });
    const rs: SurveyResponse[] = [{ id: "a", surveyId: "n", createdAt: "2026-03-01T10:00:00Z", answers: { t: "-5", c: "-cmd" } }];
    const csv = responsesToR(s, rs).csv;
    expect(csv).toContain(",-5,");
    expect(csv).toContain("'-cmd");
  });
});

// ── A reader for the SPSS .sav layout, written from the published format description, independent of the writer ──
function readSav(bytes: Uint8Array) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dec = new TextDecoder();
  const str = (at: number, n: number) => dec.decode(bytes.slice(at, at + n));
  expect(str(0, 4)).toBe("$FL2");
  const header = { layout: v.getInt32(64, true), caseSize: v.getInt32(68, true), compression: v.getInt32(72, true), weight: v.getInt32(76, true), cases: v.getInt32(80, true), bias: v.getFloat64(84, true) };
  let at = 176;
  const vars: { short: string; type: number; label: string; slot: number; format: number }[] = [];
  const labelSets: { values: Map<number, string>; slots: number[] }[] = [];
  let longNames = new Map<string, string>();
  let slot = 1;
  for (;;) {
    const type = v.getInt32(at, true);
    if (type === 2) {
      const width = v.getInt32(at + 4, true);
      const hasLabel = v.getInt32(at + 8, true);
      const format = v.getInt32(at + 16, true);
      const short = str(at + 24, 8).trim();
      at += 32;
      let label = "";
      if (hasLabel) {
        const n = v.getInt32(at, true);
        label = str(at + 4, n);
        at += 4 + Math.ceil(n / 4) * 4;
      }
      if (width !== -1) vars.push({ short, type: width, label, slot, format });
      slot++;
    } else if (type === 3) {
      const n = v.getInt32(at + 4, true);
      at += 8;
      const values = new Map<number, string>();
      for (let i = 0; i < n; i++) {
        const value = v.getFloat64(at, true);
        const len = v.getUint8(at + 8);
        values.set(value, str(at + 9, len));
        at += Math.ceil((1 + len) / 8) * 8 + 8;
      }
      expect(v.getInt32(at, true)).toBe(4);
      const count = v.getInt32(at + 4, true);
      const slots = Array.from({ length: count }, (_, i) => v.getInt32(at + 8 + i * 4, true));
      at += 8 + count * 4;
      labelSets.push({ values, slots });
    } else if (type === 7) {
      const subtype = v.getInt32(at + 4, true);
      const size = v.getInt32(at + 8, true);
      const count = v.getInt32(at + 12, true);
      if (subtype === 13) longNames = new Map(str(at + 16, size * count).split("\t").map((p) => p.split("=") as [string, string]));
      at += 16 + size * count;
    } else if (type === 999) {
      at += 8;
      break;
    } else throw new Error(`unknown record ${type} at ${at}`);
  }
  const cases: (number | string)[][] = [];
  for (let c = 0; c < header.cases; c++) {
    const row: (number | string)[] = [];
    for (const variable of vars) {
      if (variable.type === 0) {
        row.push(v.getFloat64(at, true));
        at += 8;
      } else {
        const slots = Math.ceil(variable.type / 8);
        row.push(str(at, slots * 8).replace(/ +$/, ""));
        at += slots * 8;
      }
    }
    cases.push(row);
  }
  expect(at).toBe(bytes.length);
  return { header, vars: vars.map((x) => ({ ...x, name: longNames.get(x.short)! })), labelSets, cases };
}

describe("SPSS .sav", () => {
  const sav = readSav(responsesToSav(survey, responses, { weights: { r1: 2, r2: 0.5 } }, new Date(Date.UTC(2026, 11, 6, 12, 30, 5))));
  const names = sav.vars.map((v) => v.name);

  it("has the header, one variable per column, the weight and the right number of cases", () => {
    expect(sav.header).toMatchObject({ layout: 2, compression: 0, cases: 3, bias: 100 });
    expect(names).toEqual(["id", "submitted", "status", "role", "likes_x", "likes_y", "happy", "score", "age", "note", "quality_speed", "hidden_source", "weight"]);
    // The weight is named by its slot: id (1 slot), submitted (3), status (2)… counted up to `weight`.
    expect(sav.header.weight).toBe(sav.vars.find((v) => v.name === "weight")!.slot);
    expect(sav.vars.find((v) => v.name === "role")!.label).toBe("Role");
  });

  it("writes numbers, text (also non-Latin, cut at 255 bytes) and missing values", () => {
    const col = (name: string) => sav.cases.map((row) => row[names.indexOf(name)]);
    expect(col("id")).toEqual(["r1", "r2", "r3"]);
    expect(col("role")).toEqual([1, 2, -Number.MAX_VALUE]);
    expect(col("score")).toEqual([4, 2, -Number.MAX_VALUE]);
    expect(col("age")).toEqual([31, -Number.MAX_VALUE, -Number.MAX_VALUE]);
    expect(col("weight")).toEqual([2, 0.5, 1]);
    expect(col("note")).toEqual(["Добре", "x".repeat(255), ""]);
    expect(col("submitted")[0]).toBe("2026-03-01T10:00:00Z");
  });

  it("attaches value labels to the right variables", () => {
    const labelled = Object.fromEntries(sav.labelSets.map((s) => [sav.vars.find((v) => v.slot === s.slots[0])!.name, [...s.values.entries()]]));
    expect(labelled.role).toEqual([[1, "Developer"], [2, "Продуктов мениджър"]]);
    expect(labelled.happy).toEqual([[0, "No"], [1, "Yes"]]);
    expect(labelled.quality_speed).toEqual([[1, "Bad"], [2, "Good"]]);
    expect(labelled.score).toBeUndefined();
  });
});

// ── A reader for the Stata 118 layout: it finds the sections through the map, as Stata's own readers do ──
function readDta(bytes: Uint8Array) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dec = new TextDecoder();
  const text = (at: number, n: number) => dec.decode(bytes.slice(at, at + n));
  const cstr = (at: number, n: number) => text(at, n).replace(/\0.*$/s, "");
  expect(text(0, 11)).toBe("<stata_dta>");
  expect(text(bytes.length - 12, 12)).toBe("</stata_dta>");
  const headerAt = text(11, 8) === "<header>" ? 19 : -1;
  expect(headerAt).toBeGreaterThan(0);
  const k = (() => {
    const i = text(headerAt, 200).indexOf("<K>");
    return { at: headerAt + i, nvar: v.getUint16(headerAt + i + 3, true), nobs: Number(v.getBigUint64(headerAt + i + 3 + 2 + 4 + 3, true)) };
  })();
  const needle = new TextEncoder().encode("<map>");
  const mapAt = bytes.findIndex((_, i) => needle.every((b, j) => bytes[i + j] === b));
  const offsets = Array.from({ length: 14 }, (_, i) => Number(v.getBigUint64(mapAt + 5 + i * 8, true)));
  expect(offsets[0]).toBe(0);
  expect(offsets[13]).toBe(bytes.length);
  expect(text(offsets[1]!, 5)).toBe("<map>");
  const names = ["variable_types", "varnames", "sortlist", "formats", "value_label_names", "variable_labels", "characteristics", "data", "strls", "value_labels"];
  names.forEach((name, i) => expect(text(offsets[2 + i]!, name.length + 2)).toBe(`<${name}>`));
  const body = (i: number) => offsets[2 + i]! + names[i]!.length + 2;
  const { nvar, nobs } = k;
  const types = Array.from({ length: nvar }, (_, i) => v.getUint16(body(0) + i * 2, true));
  const varnames = Array.from({ length: nvar }, (_, i) => cstr(body(1) + i * 129, 129));
  const labelNames = Array.from({ length: nvar }, (_, i) => cstr(body(4) + i * 129, 129));
  const labels = Array.from({ length: nvar }, (_, i) => cstr(body(5) + i * 321, 321));
  let at = body(7);
  const rows: (number | string | null)[][] = [];
  for (let r = 0; r < nobs; r++) {
    rows.push(
      types.map((t) => {
        if (t === 65526) {
          const x = v.getFloat64(at, true);
          at += 8;
          return Number.isNaN(x) || x > 8.9e307 ? null : x;
        }
        const s = cstr(at, t);
        at += t;
        return s;
      }),
    );
  }
  expect(text(at, 7)).toBe("</data>");
  // Value labels.
  const sets = new Map<string, [number, string][]>();
  let lat = body(9);
  while (text(lat, 5) === "<lbl>") {
    const len = v.getInt32(lat + 5, true);
    const name = cstr(lat + 9, 129);
    const t = lat + 9 + 129 + 3;
    const n = v.getInt32(t, true);
    const txtlen = v.getInt32(t + 4, true);
    const offs = Array.from({ length: n }, (_, i) => v.getInt32(t + 8 + i * 4, true));
    const vals = Array.from({ length: n }, (_, i) => v.getInt32(t + 8 + n * 4 + i * 4, true));
    const txtAt = t + 8 + n * 8;
    sets.set(name, vals.map((val, i) => [val, cstr(txtAt + offs[i]!, txtlen - offs[i]!)]));
    lat += 5 + 4 + 129 + 3 + len + 6;
  }
  expect(text(lat, 15)).toBe("</value_labels>");
  return { nvar, nobs, types, varnames, labelNames, labels, rows, sets };
}

describe("Stata .dta (format 118)", () => {
  const dta = readDta(responsesToDta(survey, responses, { weights: { r1: 2, r2: 0.5 } }, new Date(Date.UTC(2026, 11, 6, 12, 30))));
  const col = (name: string) => dta.rows.map((row) => row[dta.varnames.indexOf(name)]);

  it("has every variable, with its label, type and values", () => {
    expect(dta.nobs).toBe(3);
    expect(dta.varnames).toEqual(["id", "submitted", "status", "role", "likes_x", "likes_y", "happy", "score", "age", "note", "quality_speed", "hidden_source", "weight"]);
    expect(dta.labels[dta.varnames.indexOf("score")]).toBe("Score");
    expect(col("role")).toEqual([1, 2, null]);
    expect(col("age")).toEqual([31, null, null]);
    expect(col("weight")).toEqual([2, 0.5, 1]);
    expect(col("id")).toEqual(["r1", "r2", "r3"]);
    expect(col("note")).toEqual(["Добре", "x".repeat(300), ""]);
  });

  it("attaches value labels by name", () => {
    expect(dta.labelNames[dta.varnames.indexOf("role")]).toBe("l_role");
    expect(dta.sets.get("l_role")).toEqual([[1, "Developer"], [2, "Продуктов мениджър"]]);
    expect(dta.sets.get("l_happy")).toEqual([[0, "No"], [1, "Yes"]]);
    expect(dta.labelNames[dta.varnames.indexOf("score")]).toBe("");
  });
});

describe("R", () => {
  it("writes a CSV of codes and a script that labels them", () => {
    const { csv, script } = responsesToR(survey, responses, { weights: { r1: 2 } });
    const lines = csv.replace(/^﻿/, "").split("\r\n");
    expect(lines[0]).toBe("id,submitted,status,role,likes_x,likes_y,happy,score,age,note,quality_speed,hidden_source,weight");
    expect(lines[1]).toBe("r1,2026-03-01T10:00:00Z,complete,1,1,0,1,4,31,Добре,2,mail,2");
    expect(lines[3]).toBe("r3,2026-03-03T10:00:00Z,complete,,,,1,,,,,,1");
    expect(script).toContain('data <- read.csv("stats.csv", fileEncoding = "UTF-8-BOM"');
    expect(script).toContain('data[["role"]] <- factor(data[["role"]], levels = c(1, 2), labels = c("Developer", "Продуктов мениджър"))');
    expect(script).toContain('attr(data[["score"]], "label") <- "Score"');
    expect(script).toContain("weight");
  });

  it("does not let an answer start a formula in the CSV", () => {
    const evil = [{ id: "r1", surveyId: "stats", createdAt: "2026-03-01T10:00:00Z", answers: { note: "=1+1" } }] as SurveyResponse[];
    expect(responsesToR(survey, evil).csv).toContain("'=1+1");
  });
});
