import { describe, expect, it } from "vitest";
import { columnShape, columnShapeAccumulator, columnShapeKeys, csvWriter, migrateSurvey, responsesToCsv, safeCell } from "../src/index.js";

const abc = [{ value: "a", label: "Apple, red" }, { value: "b", label: 'Banana "yellow"' }];
const survey = migrateSurvey({
  schemaVersion: 1,
  id: "csv",
  title: "CSV",
  hiddenFields: ["src"],
  pages: [
    {
      id: "p1",
      elements: [
        { id: "text", type: "text", title: "Text" },
        { id: "comment", type: "comment", title: "Comment" },
        { id: "one", type: "single-choice", title: "One", choices: abc },
        { id: "many", type: "multiple-choice", title: "Many", choices: abc },
        { id: "drop", type: "dropdown", title: "Drop", choices: abc },
        { id: "rate", type: "rating", title: "Rate" },
        { id: "yes", type: "boolean", title: "Yes?" },
        { id: "m", type: "matrix", title: "M", rows: [{ value: "r", label: "Row" }], columns: abc },
        { id: "g", type: "grid", title: "G", rows: [{ value: "r", label: "Row" }], columns: [{ value: "n", label: "N", cellType: "number" }] },
        { id: "rank", type: "ranking", title: "Rank", choices: abc },
        { id: "file", type: "file", title: "File" },
        { id: "mt", type: "multi-text", title: "MT", items: [{ value: "f", label: "First" }] },
        { id: "slide", type: "slider", title: "Slide" },
        { id: "tags", type: "tags", title: "Tags", choices: abc, allowCustom: true },
        { id: "sum", type: "computed", title: "Sum", expr: "1" },
        { id: "kids", type: "panel", repeat: {}, elements: [{ id: "kid", type: "text", title: "Kid" }] },
      ],
    },
  ],
});
const responses = [
  {
    id: "r1",
    surveyId: "csv",
    createdAt: "2026-01-01T00:00:00.000Z",
    meta: { hidden: { src: "news, letter" } },
    answers: {
      text: 'He said "hi", twice',
      comment: "line one\nline two",
      one: "a",
      many: ["a", "b"],
      drop: "b",
      rate: 4,
      yes: true,
      m: { r: "b" },
      g: { r: { n: 7 } },
      rank: ["b", "a"],
      file: [{ name: "cv.pdf", type: "application/pdf", size: 1, url: "https://x/cv.pdf" }],
      mt: { f: "Ana" },
      slide: 30,
      tags: ["a", "custom"],
      sum: 1,
      kids: [{ kid: "Mila" }, { kid: "=HYPERLINK(evil)" }],
    },
  },
  { id: "r2", surveyId: "csv", createdAt: "2026-01-02T00:00:00.000Z", status: "partial" as const, answers: { text: "@cmd" } },
];

describe("CSV export", () => {
  it("writes every question type with labels, quoting commas, quotes and newlines", () => {
    const lines = responsesToCsv(survey, responses).split("\r\n");
    expect(lines[0]).toBe(
      '﻿id,submitted,status,Text,Comment,One,Many,Drop,Rate,Yes?,M: Row,G: Row / N,Rank,File,MT: First,Slide,Tags,Sum,Kid (1),Kid (2),hidden.src',
    );
    expect(lines[1]).toBe(
      'r1,2026-01-01T00:00:00.000Z,complete,"He said ""hi"", twice","line one\nline two","Apple, red","Apple, red, Banana ""yellow""","Banana ""yellow""",4,Yes,"Banana ""yellow""",7,"Banana ""yellow"", Apple, red",cv.pdf,Ana,30,"Apple, red, custom",1,Mila,\'=HYPERLINK(evil),"news, letter"',
    );
    expect(lines[2]).toBe("r2,2026-01-02T00:00:00.000Z,partial,'@cmd,,,,,,,,,,,,,,,,,");
    expect(lines[3]).toBe("");
  });

  it("writes values and keys instead of labels when asked", () => {
    const [header, first] = responsesToCsv(survey, responses.slice(0, 1), { values: true }).split("\r\n");
    expect(header).toContain(",one,many,drop,rate,yes,m.r,g.r.n,rank,file,mt.f,");
    expect(first).toContain(",a,\"a, b\",b,4,true,b,7,\"b, a\",cv.pdf,Ana,");
  });

  it("defuses formulas", () => {
    expect(["=1+1", "+1", "-2", "@x", "\tx", "ok", "a=b"].map(safeCell)).toEqual(["'=1+1", "'+1", "'-2", "'@x", "'\tx", "ok", "a=b"]);
  });
});

describe("csvWriter", () => {
  it("writes the same CSV a page at a time as responsesToCsv does at once, keeping only the answers that decide the columns", () => {
    const more = [...responses, { ...responses[0]!, id: "r3", createdAt: "2026-01-03T00:00:00.000Z", answers: { ...responses[0]!.answers, kids: [{ kid: "A" }, { kid: "B" }, { kid: "C" }] } }];
    const keys = columnShapeKeys(survey);
    // The repeating panel is what the columns depend on here; the grid has no "add rows".
    expect(keys).toEqual(["kids"]);
    const shape = more.map((r) => columnShape(r, keys));
    expect(shape.every((r) => Object.keys(r.answers).every((k) => k === "kids") && r.meta === undefined)).toBe(true);
    for (const options of [{}, { values: true }]) {
      const writer = csvWriter(survey, shape, options);
      // Fed one response at a time, as a streamed export does.
      expect(writer.head + more.map((r) => writer.row(r)).join("")).toBe(responsesToCsv(survey, more, options));
    }
    expect(csvWriter(survey, shape).head).toContain("Kid (3)");
  });
  it("needs nothing to know the columns of a survey whose layout does not depend on the answers", () => {
    const plain = migrateSurvey({ schemaVersion: 1, id: "p", title: "P", pages: [{ id: "p1", elements: [{ id: "t", type: "text", title: "T" }] }] });
    expect(columnShapeKeys(plain)).toEqual([]);
    expect(csvWriter(plain, []).head).toBe("\uFEFFid,submitted,status,T\r\n");
    const grid = migrateSurvey({ schemaVersion: 1, id: "g", title: "G", pages: [{ id: "p1", elements: [{ id: "g", type: "grid", title: "G", addRows: true, rows: [{ value: "r", label: "R" }], columns: [{ value: "c", label: "C", cellType: "text" }] }] }] });
    expect(columnShapeKeys(grid)).toEqual(["g"]);
  });
});

describe("columnShapeAccumulator", () => {
  const rich = migrateSurvey({
    schemaVersion: 1,
    id: "rich",
    title: "Rich",
    hiddenFields: ["src"],
    pages: [
      {
        id: "p1",
        elements: [
          { id: "t", type: "text", title: "T" },
          { id: "m", type: "matrix", title: "M", rows: [{ value: "r", label: "Row" }], columns: abc },
          { id: "file", type: "file", title: "File" },
          { id: "g", type: "grid", title: "G", addRows: true, rows: [{ value: "r", label: "Row" }], columns: [{ value: "c", label: "C", cellType: "text" }] },
          { id: "g2", type: "grid", title: "G2", addRows: true, rows: [{ value: "r", label: "Row" }], columns: [{ value: "c", label: "C", cellType: "text" }] },
          { id: "kids", type: "panel", repeat: {}, elements: [{ id: "kid", type: "text", title: "Kid" }, { id: "toys", type: "panel", repeat: {}, elements: [{ id: "toy", type: "text", title: "Toy" }] }] },
          { id: "pets", type: "panel", repeat: {}, elements: [{ id: "pet", type: "text", title: "Pet" }] },
        ],
      },
    ],
  });
  const at = (n: number) => `2026-01-${String(n).padStart(2, "0")}T00:00:00.000Z`;
  const base = (id: string, n: number, answers: Record<string, unknown>, hidden?: Record<string, unknown>) => ({ id, surveyId: "rich", createdAt: at(n), ...(hidden ? { meta: { hidden } } : {}), answers }) as never;
  const data = [
    base("a", 1, { t: "x", m: { r: "a" }, g: { r: { c: "1" }, b: { c: "2" }, "7": { c: "3" } }, kids: [{ kid: "A", toys: [{ toy: "t1" }] }, { kid: "B" }] }, { src: "s" }),
    base("b", 2, { g: { "3": { c: "z" }, b: {}, a: { c: "q" } }, g2: { w: { c: "1" } }, kids: [{ kid: "C", toys: [{ toy: "1" }, { toy: "2" }, { toy: "3" }] }], pets: [{ pet: "p" }, { pet: "q" }, { pet: "r" }] }),
    // Garbage in every place the layout reads.
    base("c", 3, { g: "nope", g2: ["x"], kids: "many", pets: [1, null, [], { pet: "z" }], file: [{ name: "a.png", url: "u" }], m: 5, t: "=1+1" }),
    base("d", 4, { g: null, kids: [null, "x", { toys: "none" }, { toys: [1, { toy: "k" }] }], pets: {} }, { src: 5 }),
    base("e", 5, { g2: { __proto__x: { c: "1" }, "2": {}, "10": {} }, kids: [{ toys: [{}, {}, {}, {}] }] }),
  ];
  const sets: { name: string; rows: ReturnType<typeof base>[] }[] = [
    { name: "varied data", rows: data },
    { name: "reversed", rows: [...data].reverse() },
    { name: "no responses", rows: [] },
    { name: "one response", rows: [data[2]!] },
  ];
  for (const { name, rows } of sets) {
    it(`gives the same CSV as the shape of every response does (${name})`, () => {
      const keys = columnShapeKeys(rich);
      const every = rows.map((r) => columnShape(r, keys));
      const acc = columnShapeAccumulator(rich);
      // Added in pages, as the export reads them.
      for (const r of rows) acc.add(r);
      expect(acc.shape().length).toBeLessThan(rows.length + 20);
      if (name === "varied data") expect(csvWriter(rich, acc.shape()).head).toContain("Toy (2.4)"); // the widest panel items, from different responses
      for (const options of [{}, { values: true }, { locale: "bg" }]) {
        const full = csvWriter(rich, every, options);
        const slim = csvWriter(rich, acc.shape(), options);
        expect(slim.head).toBe(full.head);
        expect(rows.map(slim.row).join("")).toBe(rows.map(full.row).join(""));
        expect(slim.head + rows.map(slim.row).join("")).toBe(responsesToCsv(rich, rows, options));
      }
    });
  }
  it("keeps nothing for a survey whose layout does not depend on the answers", () => {
    const plain = migrateSurvey({ schemaVersion: 1, id: "p", title: "P", pages: [{ id: "p1", elements: [{ id: "t", type: "text", title: "T" }] }] });
    const acc = columnShapeAccumulator(plain);
    acc.add(data[0]!);
    expect(acc.shape()).toEqual([]);
  });
});
