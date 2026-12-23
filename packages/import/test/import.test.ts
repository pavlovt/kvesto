import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { SurveySchema, type Survey } from "@kvesto/core";
import { responsesToXlsx } from "@kvesto/export";
import { fromXlsForm, importSurvey, MAX_IMPORT_BYTES, readCsv, readXlsx, splitChoices, xpathToExpression } from "../src/index.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));

type El = { id: string; type: string; elements?: El[] } & Record<string, unknown>;
const elements = (survey: Survey) => survey.pages.flatMap((p) => p.elements) as unknown as El[];
const all = (els: El[]): El[] => els.flatMap((e) => [e, ...all(e.elements ?? [])]);
const byId = (survey: Survey, id: string) => all(elements(survey)).find((e) => e.id === id);

describe("XLSForm (household.xlsx)", () => {
  it("maps the form: settings, languages, types, groups and repeats", async () => {
    const { survey, format } = await importSurvey(fixture("household.xlsx"), { fileName: "household.xlsx" });
    expect(format).toBe("xlsform");
    expect(SurveySchema.safeParse(survey).success).toBe(true);
    expect(survey).toMatchObject({ id: "household_2026", title: "Household survey", defaultLocale: "en", locales: ["en", "fr"] });
    expect(byId(survey, "hh_name")).toMatchObject({ type: "text", required: true, title: { en: "Head of household", fr: "Chef de ménage" }, description: { en: "Full name" } });
    const kinds = Object.fromEntries(
      all(elements(survey)).map((e) => [e.id, [e.type, e.inputType ?? e.mode ?? e.media ?? (e.accept as string[] | undefined)?.join() ?? ""].join(" ").trim()]),
    );
    expect(kinds).toEqual({
      hh_name: "text",
      age: "text number",
      farmer: "single-choice",
      crops: "multiple-choice",
      crop_count: "text number",
      phone: "text",
      home: "panel",
      home_note: "content",
      built: "text date",
      location: "location point",
      photo: "file image/*",
      story: "recording audio",
      rooms: "dropdown",
      members: "text number",
      person: "panel",
      pname: "text",
      pworks: "single-choice",
      satisfaction: "slider",
      remark: "text",
      consent: "boolean",
      priorities: "ranking",
      tag: "barcode",
      later_ref: "text",
    });
    expect(byId(survey, "crops")).toMatchObject({ other: {}, choices: [{ value: "maize", label: { en: "Maize", fr: "Maïs" } }, { value: "beans" }, { value: "cassava", label: { en: "Cassava & yams" } }] });
    expect(byId(survey, "rooms")).toMatchObject({ choices: [{ value: "1" }, { value: "2" }, { value: "3" }] });
    expect(byId(survey, "photo")).toMatchObject({ capture: "environment", maxFiles: 1 });
    expect(byId(survey, "person")).toMatchObject({ repeat: { count: "{members}" } });
    expect(byId(survey, "satisfaction")).toMatchObject({ min: 0, max: 10, step: 1 });
    expect(byId(survey, "consent")).toMatchObject({ consent: true, required: true });
    expect(survey.variables).toEqual([{ name: "age_months", expr: "{age} * 12" }]);
  });

  it("translates conditions and constraints into Kvesto expressions", async () => {
    const { survey } = await importSurvey(fixture("household.xlsx"));
    expect(byId(survey, "crops")!.visibleIf).toEqual({ expr: "{farmer} = 'yes'" });
    expect(byId(survey, "crop_count")!.visibleIf).toEqual({ expr: "contains({crops}, 'maize') and count({crops}) > 1" });
    expect(byId(survey, "age")!.validators).toEqual([{ type: "expression", expr: "{age} >= 0 and {age} < 120", message: { en: "Between 0 and 119" } }]);
    expect(byId(survey, "phone")!.validators).toEqual([{ type: "pattern", pattern: "^[0-9]{9}$", message: { en: "Nine digits" } }]);
  });

  it("reports what it left out, with sheet and row", async () => {
    const { issues } = await importSurvey(fixture("household.xlsx"));
    const messages = issues.map((i) => `${i.sheet}:${i.row ?? "-"} ${i.message}`);
    expect(messages).toEqual([
      'choices:7 The choice "beans" appears twice in the list "crops"; the second was left out.',
      'survey:22 The choice filter of "pworks" was left out: every choice is offered.',
      expect.stringMatching(/^survey:25 The calculation "jr:choice-name\(.*\)" was left out: Kvesto can't read it/),
      `survey:27 "village" takes its choices from the file "villages.csv", which isn't part of the form; it was left out.`,
      `survey:28 The condition "/data/age > 18" was left out: it uses an XPath path, which Kvesto doesn't have.`,
      `survey:29 "building" has the type "osm building", which Kvesto doesn't have; it was left out.`,
      "survey:- Metadata fields were left out (start, end, deviceid): Kvesto records the start and end time of every response itself.",
    ]);
  });

  it("keeps at most the schema's limit of calculations and says how many it left out (M93)", () => {
    const rows = Array.from({ length: 1005 }, (_, i) => ["calculate", `c${i}`, "", "1 + 1"]);
    const { survey, issues } = fromXlsForm(new Map([["survey", [["type", "name", "label", "calculation"], ["text", "a", "A", ""], ...rows]]]));
    expect(survey.variables).toHaveLength(1000);
    expect(survey.variables![999]!.name).toBe("c999");
    expect(issues).toEqual([
      { sheet: "survey", row: 1003, message: "Kvesto allows at most 1000 variables in a survey: the calculations from \"c1000\" on (5 of them) were left out." },
    ]);
    // Exactly the limit is fine.
    const exact = fromXlsForm(new Map([["survey", [["type", "name", "label", "calculation"], ["text", "a", "A", ""], ...rows.slice(0, 1000)]]]));
    expect(exact.survey.variables).toHaveLength(1000);
    expect(exact.issues).toEqual([]);
  });

  it("drops a condition the schema refuses, such as one on a later question, and says so", () => {
    const sheets = new Map([
      ["survey", [["type", "name", "label", "relevant"], ["text", "first", "First", "${second} = 'x'"], ["text", "second", "Second", ""], ["begin group", "g", "G"]]],
    ]);
    const { survey, issues } = fromXlsForm(sheets);
    expect(byId(survey, "first")!.visibleIf).toBeUndefined();
    expect(issues).toEqual([
      { sheet: "survey", message: '"begin group" for "g" has no matching end; the rest of the form went inside it.' },
      { sheet: "survey", row: 2, message: expect.stringMatching(/^The condition of "first" was left out: /) },
    ]);
  });

  it("refuses a workbook that is not an XLSForm survey", () => {
    expect(() => fromXlsForm(new Map([["survey", [["name", "label"], ["a", "A"]]]]))).toThrow('no "type" column');
    expect(() => fromXlsForm(new Map([["survey", []]]))).toThrow('needs a "survey" sheet');
  });

  it("asks for a language code where a label column has none it can work out", () => {
    const { survey, issues } = fromXlsForm(new Map([["survey", [["type", "name", "label::Klingon", "label::English"], ["text", "a", "nuqneH", "Hello"]]]]));
    expect(byId(survey, "a")!.title).toEqual({ en: "Hello" });
    expect(issues[0]!.message).toContain('"label::Klingon"');
  });
});

describe("xpathToExpression", () => {
  const ids = new Map([["age", "age"], ["crops", "crops"], ["first.name", "first_name"]]);
  const ok = (x: string, self?: string) => (xpathToExpression(x, ids, self) as { expr: string }).expr;
  const error = (x: string, self?: string) => (xpathToExpression(x, ids, self) as { error: string }).error;
  it("renames references, the current answer and the common functions", () => {
    expect(ok("${age} >= 18 and not(selected(${crops}, 'maize'))")).toBe("{age} >= 18 and not(contains({crops}, 'maize'))");
    expect(ok("if(${age} > 65, 'senior', 'adult')")).toBe("iif({age} > 65, 'senior', 'adult')");
    expect(ok(". > 0 and . <= 10.5", "age")).toBe("{age} > 0 and {age} <= 10.5");
    expect(ok("string-length(${first.name}) > 1 or true()")).toBe("length({first_name}) > 1 or true");
    expect(ok("${age} div 2 mod 3")).toBe("{age} / 2 % 3");
    // Text inside quotes is left as it is.
    expect(ok("${crops} = 'selected(x) and . div'")).toBe("{crops} = 'selected(x) and . div'");
  });
  it("says why it can't translate the rest", () => {
    expect(error("${nope} = 1")).toContain('"nope"');
    expect(error(". > 1")).toContain("current answer");
    expect(error("/data/age > 1")).toContain("XPath path");
    expect(error("../age > 1")).toContain("XPath path");
    expect(error("coalesce(${age}, 0)")).toContain("coalesce()");
    expect(error("${age} >")).toContain("can't read it");
  });
});

describe("question lists", () => {
  it("reads a CSV list (questions.csv): types, choices, scales and ids", async () => {
    const { survey, format, issues } = await importSurvey(fixture("questions.csv"), { fileName: "team_feedback.csv" });
    expect(format).toBe("questions");
    expect(survey).toMatchObject({ id: "team-feedback", title: "Team feedback" });
    expect(elements(survey)).toEqual([
      {
        id: "q-role",
        type: "single-choice",
        title: "Your role; and team",
        required: true,
        choices: [{ value: "developer", label: "Developer" }, { value: "designer", label: "Designer" }, { value: "product-manager", label: '"Product" manager' }],
      },
      { id: "rate-the-docs", type: "rating", title: "Rate the docs", min: 0, max: 10 },
      { id: "when-did-you-start", type: "text", inputType: "date", title: "When did you start?" },
      { id: "rate-again", type: "rating", title: "Rate again", min: 1, max: 5 },
      { id: "which-tools", type: "text", title: "Which tools?" },
    ]);
    expect(issues).toEqual([
      { row: 5, message: `The scale of "Rate again" (1 to 99) can't be used; it goes from 1 to 5.` },
      { row: 6, message: `The type "teleport" isn't known; "Which tools?" became a text question.` },
    ]);
  });

  it("reads a workbook without a survey sheet (questions.xlsx, uncompressed) as a list, one page per section", async () => {
    const { survey, issues } = await importSurvey(fixture("questions.xlsx"), { fileName: "questions.xlsx" });
    expect(survey.pages.map((p) => [p.id, p.title, p.elements.map((e) => e.id)])).toEqual([
      ["about-you", "About you", ["your-name", "your-email", "favourite-colour"]],
      ["feedback", "Feedback", ["how-was-it", "anything-else"]],
    ]);
    expect(byId(survey, "favourite-colour")).toMatchObject({ type: "multiple-choice", required: true, choices: [{ value: "red" }, { value: "green" }, { value: "blue" }] });
    expect(byId(survey, "your-email")).toMatchObject({ inputType: "email", description: "We reply here" });
    expect(byId(survey, "anything-else")).toMatchObject({ type: "comment" });
    expect(issues).toEqual([{ sheet: "Form questions", row: 1, message: "These columns were not used: Owner." }]);
  });

  it("takes CSV text, guesses single choice from choices, and refuses a list without questions", async () => {
    const { survey } = await importSurvey("Title,Choices\nPick one,\"A, B\"\nPick one,\n");
    expect(elements(survey).map((e) => [e.id, e.type])).toEqual([["pick-one", "single-choice"], ["pick-one2", "text"]]);
    await expect(importSurvey("Owner,Notes\nana,x\n")).rejects.toThrow('No question column: name one "question" or "title" (found "Owner", "Notes")');
    await expect(importSurvey(new TextEncoder().encode("not a workbook"), { fileName: "old.xls" })).rejects.toThrow("isn't an .xlsx file");
  });

  it("splits choices on bars, semicolons or line breaks before commas", () => {
    expect(splitChoices("Red|Green, light|Blue")).toEqual(["Red", "Green, light", "Blue"]);
    expect(splitChoices("Red, Green")).toEqual(["Red", "Green"]);
    expect(splitChoices("Yes\nNo\n")).toEqual(["Yes", "No"]);
  });
});

describe("readers", () => {
  it("reads CSV quoting, separators and line endings", () => {
    expect(readCsv('a,b\r\n"x, ""y""",2\n"multi\nline",3')).toEqual([["a", "b"], ['x, "y"', "2"], ["multi\nline", "3"]]);
    expect(readCsv("\uFEFFa;b\n1;2\n")).toEqual([["a", "b"], ["1", "2"]]);
    expect(readCsv("a\tb\n1\t2")).toEqual([["a", "b"], ["1", "2"]]);
  });

  it("reads a workbook written by @kvesto/export (another writer of the format)", async () => {
    const survey = SurveySchema.parse({ schemaVersion: 1, id: "s", title: "S", pages: [{ id: "p", elements: [{ id: "name", type: "text", title: "Name" }, { id: "n", type: "rating", title: "N" }] }] });
    const bytes = responsesToXlsx(survey, [{ id: "r1", surveyId: "s", createdAt: "2026-12-01T10:00:00.000Z", answers: { name: "Ana & <Bo>", n: 4 } }] as never);
    const sheets = await readXlsx(bytes);
    const rows = [...sheets.values()][0]!;
    expect(rows[0]).toEqual(expect.arrayContaining(["Name", "N"]));
    expect(rows[1]).toEqual(expect.arrayContaining(["Ana & <Bo>", "4"]));
  });

  it("refuses something that is not a zip", async () => {
    await expect(readXlsx(new Uint8Array(100))).rejects.toThrow("Not a zip file");
  });

  /** A one-sheet workbook whose files are deflated; `sheet` is the text of the sheet, `extra` more files of zeros. */
  const workbook = async (sheet: string, extra: Record<string, number> = {}, own: { workbook?: string; shared?: string } = {}) => {
    const enc = new TextEncoder();
    const deflate = async (data: Uint8Array) =>
      new Uint8Array(await new Response(new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer());
    const files: [string, Uint8Array][] = [
      ["xl/workbook.xml", enc.encode(own.workbook ?? '<workbook><sheets><sheet name="S" r:id="rId1"/></sheets></workbook>')],
      ["xl/_rels/workbook.xml.rels", enc.encode('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>')],
      ["xl/worksheets/sheet1.xml", enc.encode(sheet)],
      ...(own.shared === undefined ? [] : [["xl/sharedStrings.xml", enc.encode(own.shared)] as [string, Uint8Array]]),
      ...Object.entries(extra).map(([name, size]) => [name, new Uint8Array(size)] as [string, Uint8Array]),
    ];
    const parts: Uint8Array[] = [];
    const central: Uint8Array[] = [];
    let offset = 0;
    for (const [name, data] of files) {
      const packed = await deflate(data);
      const nameBytes = enc.encode(name);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(8, 8, true);
      local.setUint16(26, nameBytes.length, true);
      const head = new DataView(new ArrayBuffer(46));
      head.setUint32(0, 0x02014b50, true);
      head.setUint16(10, 8, true);
      head.setUint32(20, packed.length, true);
      head.setUint32(24, data.length, true);
      head.setUint16(28, nameBytes.length, true);
      head.setUint32(42, offset, true);
      parts.push(new Uint8Array(local.buffer), nameBytes, packed);
      central.push(new Uint8Array(head.buffer), nameBytes);
      offset += 30 + nameBytes.length + packed.length;
    }
    const centralSize = central.reduce((n, c) => n + c.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, centralSize, true);
    end.setUint32(16, offset, true);
    return new Uint8Array(await new Blob([...parts, ...central, new Uint8Array(end.buffer)] as BlobPart[]).arrayBuffer());
  };

  it("reads a workbook built by the helper", async () => {
    const sheets = await readXlsx(await workbook('<sheetData><row r="1"><c r="B1"><v>7</v></c></row></sheetData>'));
    expect(sheets.get("S")).toEqual([["", "7"]]);
  });

  it("caps the unpacked size over all the files, not just each one", async () => {
    const file = await workbook("<sheetData/>", { "a.bin": 12 * 1024 * 1024, "b.bin": 12 * 1024 * 1024 });
    await expect(readXlsx(file)).rejects.toThrow("too large");
  });

  it("refuses a sheet that points far outside what a spreadsheet can hold", async () => {
    await expect(readXlsx(await workbook('<sheetData><row r="2000000"><c r="A2000000"><v>1</v></c></row></sheetData>'))).rejects.toThrow("too large");
    await expect(readXlsx(await workbook('<sheetData><row r="1"><c r="ZZZZ1"><v>1</v></c></row></sheetData>'))).rejects.toThrow("too large");
  });
  it("scans unclosed tags in linear time", async () => {
    // Lazy patterns paired every unclosed <c> or <t> with the end of the file: 391 KB took 9.6 s.
    const cells = await workbook(`<sheetData><row r="1">${'<c r="A1">'.repeat(40_000)}</row></sheetData>`);
    const shared = await workbook("<sheetData/>", {}, { shared: `<sst><si>${"<t>".repeat(100_000)}</si></sst>` });
    const started = performance.now();
    expect((await readXlsx(cells)).get("S")).toEqual([[]]);
    expect((await readXlsx(shared)).get("S")).toEqual([]);
    expect(performance.now() - started).toBeLessThan(1500);
  }, 60_000);

  it("keeps the cell budget for the whole workbook, not for each sheet", async () => {
    // Each sheet holds 100 rows of 16 384 cells (1.6 million): fine alone, but four of them are over 5 million.
    const rows = Array.from({ length: 100 }, (_, i) => `<row r="${i + 1}"><c r="XFD${i + 1}"><v>1</v></c></row>`).join("");
    const sheet = `<sheetData>${rows}</sheetData>`;
    const names = (n: number) => `<workbook><sheets>${Array.from({ length: n }, (_, i) => `<sheet name="S${i}" r:id="rId1"/>`).join("")}</sheets></workbook>`;
    expect((await readXlsx(await workbook(sheet, {}, { workbook: names(2) }))).size).toBe(2);
    await expect(readXlsx(await workbook(sheet, {}, { workbook: names(4) }))).rejects.toThrow("too large");
  }, 60_000);

  it("checks the byte length before decoding it as text", async () => {
    const decode = vi.spyOn(TextDecoder.prototype, "decode");
    try {
      await expect(importSurvey(new Uint8Array(MAX_IMPORT_BYTES + 1).fill(0x61), { fileName: "big.csv" })).rejects.toThrow("too large");
      expect(decode.mock.calls.length).toBe(0);
    } finally {
      decode.mockRestore();
    }
  });

  it("looks entities up by their own names only", async () => {
    const sheets = await readXlsx(await workbook('<sheetData><row r="1"><c r="A1"><v>&constructor; &amp; &lt;</v></c></row></sheetData>'));
    expect(sheets.get("S")).toEqual([["&constructor; & <"]]);
  });
});

describe("questions named like XPath operators", () => {
  const ids = new Map([["div", "div"], ["mod", "mod"]]);

  it("keeps their references, and still translates the operators", () => {
    expect(xpathToExpression("${div} div ${mod} > 1 and ${mod} mod 2 = 0", ids)).toEqual({ expr: "{div} / {mod} > 1 and {mod} % 2 = 0" });
    expect(xpathToExpression(". mod 2 = 0", ids, "div")).toEqual({ expr: "{div} % 2 = 0" });
  });

  it("keeps a condition on one in an imported form", () => {
    const { survey, issues } = fromXlsForm(new Map([["survey", [["type", "name", "label", "relevant"], ["integer", "mod", "Mod", ""], ["text", "note", "Note", "${mod} > 1"]]]]));
    expect(byId(survey, "note")!.visibleIf).toEqual({ expr: "{mod} > 1" });
    expect(issues).toEqual([]);
  });
});
