/**
 * Exports for statistics packages (M62): SPSS (`.sav`, with variable and value labels), Stata (`.dta`, format 118,
 * with Unicode text) and R (a CSV and a script that sets factors and labels), and optional response weights.
 * Choices are coded 1, 2, 3… in the order the survey lists them and labelled with their text; a multiple-choice
 * question becomes one 0/1 variable per choice; ratings, sliders and yes/no are numbers; the rest is text.
 * No dependencies: the binary formats are written here.
 */
import { OTHER_SUFFIX, allQuestions, own, localizeSurvey, responseColumns, responseRow, safeCell, textOf, type Question, type ResponseColumn, type Survey, type SurveyResponse } from "@kvesto/core";

export interface StatsOptions {
  /** Labels in this locale (default: the survey's). */
  locale?: string;
  /**
   * Response weights, by response id or from a function (a response with none gets 1). With this, the file has a
   * `weight` variable, which the SPSS file also names as its weight.
   */
  weights?: Record<string, number> | ((response: SurveyResponse) => number | undefined);
}

export interface StatVariable {
  /** A name that suits every format: letters, digits and `_`, starting with a letter, at most 32 characters. */
  name: string;
  /** What the variable measures: the question title, with the part after it. */
  label: string;
  kind: "number" | "string";
  /** One value per response: null is missing. */
  values: (number | string | null)[];
  /** For a coded variable: what each code stands for. */
  valueLabels?: { value: number; label: string }[];
}

const YES_NO = [
  { value: 0, label: "No" },
  { value: 1, label: "Yes" },
];

function variableName(base: string, taken: Set<string>): string {
  let name = base.replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  if (!/^[A-Za-z]/.test(name)) name = `v_${name}`;
  name = name.slice(0, 28);
  let candidate = name;
  for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = `${name.slice(0, 28 - String(n).length - 1)}_${n}`;
  taken.add(candidate.toLowerCase());
  return candidate;
}

/** The values picked in the answer behind a column (in a repeating panel, that item's answer). */
function pickedValues(response: SurveyResponse, col: ResponseColumn): Set<string> {
  let source: unknown = response.answers;
  for (const at of [col.repeat, col.inner]) {
    if (!at) continue;
    const items = own(source as Record<string, unknown>, at.panelId);
    source = (Array.isArray(items) ? items.filter((x) => typeof x === "object" && x !== null && !Array.isArray(x)) : [])[at.index];
  }
  const value = own(source as Record<string, unknown> | undefined, col.questionId);
  if (value === undefined || value === null) return new Set();
  return new Set(Array.isArray(value) ? value.map(String) : [String(value)]);
}

/** The longest value in bytes, at least 1 and at most `max`. A loop: a spread of every response overflows the stack. */
const textWidth = (values: StatVariable["values"], max: number) => Math.min(max, values.reduce<number>((width, x) => Math.max(width, byteLength(String(x ?? ""))), 1));

/** The responses as variables: the table the three formats are written from. */
export function statTable(survey: Survey, responses: SurveyResponse[], options: StatsOptions = {}): StatVariable[] {
  const localized = localizeSurvey(survey, options.locale);
  const questions = new Map(allQuestions(localized).map((q) => [q.id, q]));
  const columns = responseColumns(survey, responses, options.locale);
  const cells = responses.map((r) => responseRow(survey, columns, r, { values: true, locale: options.locale }));
  // The weight variable keeps its name: a question called `weight` gets another one.
  const taken = new Set<string>(options.weights ? ["weight"] : []);
  const out: StatVariable[] = [];
  const add = (key: string, label: string, kind: "number" | "string", values: (number | string | null)[], valueLabels?: StatVariable["valueLabels"]) =>
    out.push({ name: variableName(key, taken), label, kind, values, ...(valueLabels ? { valueLabels } : {}) });

  add("id", "Response id", "string", responses.map((r) => r.id));
  add("submitted", "Submitted", "string", responses.map((r) => r.createdAt));
  add("status", "Status", "string", responses.map((r) => r.status ?? "complete"));

  const coded = (key: string, label: string, texts: string[], list: { value: string; label: string }[]) => {
    const index = new Map(list.map((c, i) => [c.value, i + 1]));
    add(key, label, "number", texts.map((t) => (t === "" ? null : (index.get(t) ?? null))), list.map((c, i) => ({ value: i + 1, label: c.label })));
  };
  const choiceList = (q: Question): { value: string; label: string }[] | null =>
    "choices" in q && Array.isArray(q.choices) ? (q.choices as { value: string; label: unknown }[]).map((c) => ({ value: c.value, label: textOf(c.label as never) })) : null;

  for (const col of columns) {
    const q = questions.get(col.questionId);
    const texts = cells.map((c) => own(c, col.key) ?? "");
    const key = col.key;
    const label = col.label;
    const path = key.split(".");
    const isOther = !!q && "other" in q && !!q.other && key.endsWith(OTHER_SUFFIX);
    if (!q || isOther) {
      add(key, label, "string", texts);
      continue;
    }
    const list = choiceList(q);
    // One 0/1 variable per choice, from the answer itself: the cell joins it with ", ", which a value may contain.
    const flags = (choices: { value: string; label: string }[], missing: (t: string, i: number) => boolean) => {
      const picks = responses.map((r) => pickedValues(r, col));
      for (const choice of choices) add(`${key}_${choice.value}`, `${label}: ${choice.label}`, "number", texts.map((t, i) => (missing(t, i) ? null : picks[i]!.has(choice.value) ? 1 : 0)), YES_NO);
    };
    switch (q.type) {
      case "single-choice":
      case "dropdown":
      case "image-choice": {
        if (!list || (q.type === "image-choice" && q.multiple)) {
          if (list) flags(list, (t, i) => !t && !responses[i]!.answers[q.id]);
          else add(key, label, "string", texts);
          break;
        }
        coded(key, label, texts, list);
        break;
      }
      case "multiple-choice":
      case "tags":
        if (!list) add(key, label, "string", texts);
        else flags(list, (t) => t === "");
        break;
      case "boolean":
        add(key, label, "number", texts.map((t) => (t === "true" ? 1 : t === "false" ? 0 : null)), YES_NO);
        break;
      case "rating":
      case "slider":
        add(key, label, "number", texts.map((t) => (t === "" || Number.isNaN(Number(t)) ? null : Number(t))));
        break;
      case "matrix":
        if (path.length >= 2 && Array.isArray(q.columns)) coded(key, label, texts, q.columns.map((c) => ({ value: c.value, label: textOf(c.label as never) })));
        else add(key, label, "string", texts);
        break;
      case "constant-sum":
        add(key, label, "number", texts.map((t) => (t === "" || Number.isNaN(Number(t)) ? null : Number(t))));
        break;
      case "card-sort":
        if (path.length >= 2) coded(key, label, texts, q.groups.map((g) => ({ value: g.value, label: textOf(g.label as never) })));
        else add(key, label, "string", texts);
        break;
      case "hotspot": {
        const regions = q.regions.map((r) => ({ value: r.value, label: textOf(r.label as never) }));
        // The values are kept: the labels are the regions' own, so a respondent's picks stay what they clicked.
        if (!q.multiple) coded(key, label, texts, regions);
        else flags(regions, (t) => t === "");
        break;
      }
      case "text":
        if (q.inputType === "number" && texts.every((t) => t === "" || !Number.isNaN(Number(t)))) {
          add(key, label, "number", texts.map((t) => (t === "" ? null : Number(t))));
          break;
        }
        add(key, label, "string", texts);
        break;
      default:
        add(key, label, "string", texts);
    }
  }
  for (const name of survey.hiddenFields ?? []) {
    add(`hidden_${name}`, `Hidden field ${name}`, "string", responses.map((r) => (own(r.meta?.hidden as Record<string, unknown> | undefined, name) as string | undefined) ?? ""));
  }
  if (options.weights) {
    const w = options.weights;
    out.push({ name: "weight", label: "Response weight", kind: "number", values: responses.map((r) => (typeof w === "function" ? w(r) : own(w, r.id)) ?? 1) });
  }
  return out;
}

// ── Writing bytes ──

class Writer {
  private parts: Uint8Array[] = [];
  length = 0;
  bytes(b: Uint8Array) {
    this.parts.push(b);
    this.length += b.length;
  }
  private view(n: number, fill: (v: DataView) => void) {
    const b = new Uint8Array(n);
    fill(new DataView(b.buffer));
    this.bytes(b);
  }
  i8(x: number) { this.view(1, (v) => v.setInt8(0, x)); }
  u8(x: number) { this.view(1, (v) => v.setUint8(0, x)); }
  i16(x: number) { this.view(2, (v) => v.setInt16(0, x, true)); }
  u16(x: number) { this.view(2, (v) => v.setUint16(0, x, true)); }
  i32(x: number) { this.view(4, (v) => v.setInt32(0, x, true)); }
  u32(x: number) { this.view(4, (v) => v.setUint32(0, x, true)); }
  u64(x: number) { this.view(8, (v) => v.setBigUint64(0, BigInt(x), true)); }
  f64(x: number) { this.view(8, (v) => v.setFloat64(0, x, true)); }
  /** Text in UTF-8, cut to `width` bytes (never in the middle of a character) and padded with `pad`. */
  text(s: string, width: number, pad = 0x20) {
    this.bytes(fit(s, width, pad));
  }
  raw(s: string) {
    this.bytes(new TextEncoder().encode(s));
  }
  done(): Uint8Array {
    const out = new Uint8Array(this.length);
    let at = 0;
    for (const p of this.parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  }
}

const encoder = new TextEncoder();
/** UTF-8 bytes of `s`, cut to at most `width` bytes on a character boundary, then padded. */
function fit(s: string, width: number, pad: number): Uint8Array {
  let bytes = encoder.encode(s);
  if (bytes.length > width) {
    let end = width;
    while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
    bytes = bytes.slice(0, end);
  }
  const out = new Uint8Array(width).fill(pad);
  out.set(bytes);
  return out;
}
const byteLength = (s: string) => encoder.encode(s).length;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (n: number) => String(n).padStart(2, "0");

// ── SPSS .sav ──

/** The value SPSS reads as missing for a number. */
export const SAV_SYSMIS = -Number.MAX_VALUE;

/**
 * Responses as an SPSS data file: uncompressed `.sav`, UTF-8, with variable labels, value labels for coded
 * variables, long variable names, and the `weight` variable (if any) as the file's weight. Text is cut at 255 bytes.
 */
export function responsesToSav(survey: Survey, responses: SurveyResponse[], options: StatsOptions = {}, now = new Date()): Uint8Array {
  const variables = statTable(survey, responses, options);
  const widths = variables.map((v) => (v.kind === "number" ? 0 : textWidth(v.values, 255)));
  // Every variable takes one 8-byte slot, a text one a slot for each 8 bytes of width.
  const slots = widths.map((w) => (w === 0 ? 1 : Math.ceil(w / 8)));
  const firstSlot: number[] = [];
  slots.reduce((at, n, i) => ((firstSlot[i] = at), at + n), 1);
  const caseSize = slots.reduce((a, b) => a + b, 0);
  const shortName = (i: number) => `V${i + 1}`;
  const w = new Writer();

  // Header record: 176 bytes.
  w.raw("$FL2");
  w.text("@(#) SPSS DATA FILE - Kvesto", 60);
  w.i32(2);
  w.i32(caseSize);
  w.i32(0); // not compressed
  w.i32(options.weights ? firstSlot[variables.findIndex((v) => v.name === "weight")]! : 0);
  w.i32(responses.length);
  w.f64(100);
  w.text(`${two(now.getUTCDate())} ${MONTHS[now.getUTCMonth()]} ${two(now.getUTCFullYear() % 100)}`, 9);
  w.text(`${two(now.getUTCHours())}:${two(now.getUTCMinutes())}:${two(now.getUTCSeconds())}`, 8);
  w.text(textOf(localizeSurvey(survey, options.locale).title), 64);
  w.text("", 3);

  // One record for each variable (and a continuation record for each further 8 bytes of a text).
  variables.forEach((v, i) => {
    const width = widths[i]!;
    const format = width === 0 ? (5 << 16) | (8 << 8) | (v.values.every((x) => x === null || Number.isInteger(x)) ? 0 : 2) : (1 << 16) | (Math.min(width, 255) << 8);
    const label = fit(v.label, 255, 0x20);
    const used = label.slice(0, byteLengthTrim(v.label, 255));
    w.i32(2);
    w.i32(width);
    w.i32(used.length ? 1 : 0);
    w.i32(0);
    w.i32(format);
    w.i32(format);
    w.text(shortName(i), 8);
    if (used.length) {
      w.i32(used.length);
      w.bytes(used);
      const pad = (4 - (used.length % 4)) % 4;
      w.bytes(new Uint8Array(pad));
    }
    for (let extra = 1; extra < slots[i]!; extra++) {
      w.i32(2);
      w.i32(-1);
      w.i32(0);
      w.i32(0);
      w.i32(0);
      w.i32(0);
      w.text("", 8);
    }
  });

  // Value labels: a set for each coded variable.
  variables.forEach((v, i) => {
    if (!v.valueLabels?.length) return;
    w.i32(3);
    w.i32(v.valueLabels.length);
    for (const { value, label } of v.valueLabels) {
      w.f64(value);
      const bytes = fit(label, 120, 0x20);
      const len = byteLengthTrim(label, 120);
      const total = Math.ceil((1 + len) / 8) * 8;
      w.u8(len);
      w.bytes(bytes.slice(0, len));
      w.bytes(new Uint8Array(total - 1 - len));
    }
    w.i32(4);
    w.i32(1);
    w.i32(firstSlot[i]!);
  });

  // Information records: integer info, floating-point info, long variable names.
  w.i32(7);
  w.i32(3);
  w.i32(4);
  w.i32(8);
  for (const x of [20, 0, 0, -1, 1, 1, 2, 65001]) w.i32(x);
  w.i32(7);
  w.i32(4);
  w.i32(8);
  w.i32(3);
  w.f64(SAV_SYSMIS);
  w.f64(Number.MAX_VALUE);
  w.f64(-Number.MAX_VALUE);
  const longNames = encoder.encode(variables.map((v, i) => `${shortName(i)}=${v.name}`).join("\t"));
  w.i32(7);
  w.i32(13);
  w.i32(1);
  w.i32(longNames.length);
  w.bytes(longNames);

  // End of the dictionary, then the cases.
  w.i32(999);
  w.i32(0);
  for (let r = 0; r < responses.length; r++) {
    variables.forEach((v, i) => {
      const x = v.values[r];
      if (v.kind === "number") w.f64(typeof x === "number" ? x : SAV_SYSMIS);
      else {
        w.text(String(x ?? ""), widths[i]!);
        w.bytes(new Uint8Array(slots[i]! * 8 - widths[i]!).fill(0x20));
      }
    });
  }
  return w.done();
}

/** How many bytes of `s` survive being cut to `width` (on a character boundary). */
function byteLengthTrim(s: string, width: number): number {
  const bytes = encoder.encode(s);
  if (bytes.length <= width) return bytes.length;
  let end = width;
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  return end;
}

// ── Stata .dta (format 118) ──

const DTA_MISSING = new Uint8Array([0, 0, 0, 0, 0, 0, 0xe0, 0x7f]);

/**
 * Responses as a Stata data file (format 118, Stata 14 and later): UTF-8, variable labels, value labels for coded
 * variables, numbers as doubles. Text is cut at 2045 bytes. The weight is the `weight` variable: analyse with `[pw=weight]`.
 */
export function responsesToDta(survey: Survey, responses: SurveyResponse[], options: StatsOptions = {}, now = new Date()): Uint8Array {
  const variables = statTable(survey, responses, options);
  const widths = variables.map((v) => (v.kind === "number" ? 0 : textWidth(v.values, 2045)));
  const labelName = (i: number) => (variables[i]!.valueLabels?.length ? `l_${variables[i]!.name}`.slice(0, 32) : "");
  const sections: { tag: string; body: Uint8Array }[] = [];
  const section = (tag: string, fill: (w: Writer) => void) => {
    const w = new Writer();
    fill(w);
    sections.push({ tag, body: w.done() });
  };

  const header = new Writer();
  header.raw("<release>118</release><byteorder>LSF</byteorder>");
  header.raw("<K>");
  header.u16(variables.length);
  header.raw("</K><N>");
  header.u64(responses.length);
  header.raw("</N><label>");
  const title = fit(textOf(localizeSurvey(survey, options.locale).title), 80, 0).slice(0, byteLengthTrim(textOf(localizeSurvey(survey, options.locale).title), 80));
  header.u16(title.length);
  header.bytes(title);
  header.raw("</label><timestamp>");
  const stamp = `${two(now.getUTCDate())} ${MONTHS[now.getUTCMonth()]} ${now.getUTCFullYear()} ${two(now.getUTCHours())}:${two(now.getUTCMinutes())}`;
  header.u8(stamp.length);
  header.raw(stamp);
  header.raw("</timestamp>");

  section("variable_types", (w) => widths.forEach((width) => w.u16(width === 0 ? 65526 : width)));
  section("varnames", (w) => variables.forEach((v) => w.text(v.name, 129, 0)));
  section("sortlist", (w) => {
    for (let i = 0; i <= variables.length; i++) w.u16(0);
  });
  section("formats", (w) => variables.forEach((v, i) => w.text(widths[i] === 0 ? "%10.0g" : `%${widths[i]}s`, 57, 0)));
  section("value_label_names", (w) => variables.forEach((_, i) => w.text(labelName(i), 129, 0)));
  section("variable_labels", (w) => variables.forEach((v) => w.text(v.label, 321, 0)));
  section("characteristics", () => {});
  section("data", (w) => {
    for (let r = 0; r < responses.length; r++) {
      variables.forEach((v, i) => {
        const x = v.values[r];
        if (v.kind === "number") {
          if (typeof x === "number") w.f64(x);
          else w.bytes(DTA_MISSING);
        } else w.text(String(x ?? ""), widths[i]!, 0);
      });
    }
  });
  section("strls", () => {});
  section("value_labels", (w) => {
    variables.forEach((v, i) => {
      if (!v.valueLabels?.length) return;
      const texts = v.valueLabels.map((l) => fit(l.label, 32000, 0).slice(0, byteLengthTrim(l.label, 32000)));
      const offsets: number[] = [];
      let at = 0;
      for (const t of texts) {
        offsets.push(at);
        at += t.length + 1;
      }
      const body = new Writer();
      body.i32(v.valueLabels.length);
      body.i32(at);
      offsets.forEach((o) => body.i32(o));
      v.valueLabels.forEach((l) => body.i32(l.value));
      texts.forEach((t) => {
        body.bytes(t);
        body.u8(0);
      });
      const table = body.done();
      w.raw("<lbl>");
      w.i32(table.length);
      w.text(labelName(i), 129, 0);
      w.bytes(new Uint8Array(3));
      w.bytes(table);
      w.raw("</lbl>");
    });
  });

  // The map: where each section starts, counted from the first byte of the file.
  const OPEN = (tag: string) => `<${tag}>`.length;
  const CLOSE = (tag: string) => `</${tag}>`.length;
  const start = "<stata_dta>".length;
  const headerTagged = OPEN("header") + header.length + CLOSE("header");
  const mapTagged = OPEN("map") + 14 * 8 + CLOSE("map");
  const offsets: number[] = [0, start + headerTagged];
  let at = start + headerTagged + mapTagged;
  for (const s of sections) {
    offsets.push(at);
    at += OPEN(s.tag) + s.body.length + CLOSE(s.tag);
  }
  offsets.push(at, at + CLOSE("stata_dta"));
  const out = new Writer();
  out.raw("<stata_dta><header>");
  out.bytes(header.done());
  out.raw("</header><map>");
  offsets.forEach((o) => out.u64(o));
  out.raw("</map>");
  for (const s of sections) {
    out.raw(`<${s.tag}>`);
    out.bytes(s.body);
    out.raw(`</${s.tag}>`);
  }
  out.raw("</stata_dta>");
  return out.done();
}

// ── R ──

const csvCell = (v: string) => {
  const s = safeCell(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
/** A number is written as it is: a `'` before a negative one would make R read the column as text. */
const csvNumber = (x: number | string | null | undefined) => (typeof x === "number" ? String(x) : "");
const rString = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "")}"`;

/**
 * Responses for R: the data as CSV (codes, empty for missing) and a script that reads it and turns coded variables
 * into labelled factors, with variable labels as the `label` attribute. Save both in one folder and run the script.
 */
export function responsesToR(survey: Survey, responses: SurveyResponse[], options: StatsOptions & { csvName?: string } = {}): { csv: string; script: string } {
  const variables = statTable(survey, responses, options);
  const csvName = options.csvName ?? `${survey.id}.csv`;
  const csv =
    "﻿" +
    [variables.map((v) => csvCell(v.name)), ...responses.map((_, r) => variables.map((v) => (v.kind === "number" ? csvNumber(v.values[r]) : csvCell(v.values[r] === null || v.values[r] === undefined ? "" : String(v.values[r])))))]
      .map((row) => row.join(","))
      .join("\r\n") +
    "\r\n";
  const lines = [
    "# Kvesto export: read the responses, then label them.",
    `data <- read.csv(${rString(csvName)}, fileEncoding = "UTF-8-BOM", stringsAsFactors = FALSE, na.strings = "")`,
  ];
  for (const v of variables) {
    // Text variables: an empty cell is an empty answer, not a missing value.
    if (v.kind === "string") lines.push(`data[[${rString(v.name)}]][is.na(data[[${rString(v.name)}]])] <- ""`);
    if (v.valueLabels?.length) {
      const levels = v.valueLabels.map((l) => l.value).join(", ");
      const labels = v.valueLabels.map((l) => rString(l.label)).join(", ");
      lines.push(`data[[${rString(v.name)}]] <- factor(data[[${rString(v.name)}]], levels = c(${levels}), labels = c(${labels}))`);
    }
    lines.push(`attr(data[[${rString(v.name)}]], "label") <- ${rString(v.label)}`);
  }
  if (variables.some((v) => v.name === "weight")) lines.push("# Weighted analysis: for example survey::svydesign(ids = ~1, weights = ~weight, data = data)");
  return { csv, script: `${lines.join("\n")}\n` };
}
