/**
 * XLSForm (the spreadsheet format of ODK, KoBoToolbox, Ona and SurveyCTO) to a Kvesto survey: the `survey`,
 * `choices` and `settings` sheets. https://xlsform.org/
 */
import { BUILTIN_FUNCTIONS, LOCALE_PATTERN, parseExpression, SURVEY_LIMITS, type ElementInput, type SurveyInput } from "@kvesto/core";
import { finish, Ids, slug, truthy, type ImportIssue, type ImportResult, type Origins } from "./build.js";
import type { Rows } from "./read.js";

/** Language names XLSForm files use without a code, as locale codes. */
const LANGUAGE_NAMES: Record<string, string> = {
  english: "en", french: "fr", français: "fr", francais: "fr", spanish: "es", español: "es", espanol: "es",
  portuguese: "pt", português: "pt", portugues: "pt", german: "de", deutsch: "de", italian: "it", italiano: "it",
  dutch: "nl", nederlands: "nl", polish: "pl", polski: "pl", russian: "ru", bulgarian: "bg", arabic: "ar",
  swahili: "sw", kiswahili: "sw", chinese: "zh", japanese: "ja", hindi: "hi", bengali: "bn", amharic: "am",
  hausa: "ha", somali: "so", nepali: "ne", turkish: "tr", ukrainian: "uk", romanian: "ro", greek: "el",
};

/** Question types that are device or session metadata: Kvesto records its own, or none. */
const METADATA = new Set([
  "start", "end", "today", "deviceid", "subscriberid", "simserial", "phonenumber", "username", "email", "audit",
  "start-geopoint", "background-geopoint", "background-audio", "uri:subscriberid", "uri:email", "uri:deviceid",
  "uri:phonenumber", "uri:username",
]);

/** Appearances that only change how something looks in ODK: nothing to report. */
const QUIET_APPEARANCES = /^(field-list|w\d+|compact|horizontal|horizontal-compact|quick|no-calendar|label|list-nolabel|list|table-list|numbers|thousands-sep|multiline|minimal|autocomplete|search|likert|signature|rating|draw|annotate|new|new-front|vertical|picker|no-ticks|month-year|year|maps|placement-map|quickcompact)$/;

type Text = string | Record<string, string>;

interface Header {
  /** Plain column names (lower case) to column index. */
  plain: Map<string, number>;
  /** `label::English (en)` and the like: base name → locale → column index. */
  translated: Map<string, Map<string, number>>;
}

function readHeader(row: string[], languages: Set<string>, issues: ImportIssue[], sheet: string): Header {
  const plain = new Map<string, number>();
  const translated = new Map<string, Map<string, number>>();
  row.forEach((raw, i) => {
    const name = raw.trim();
    if (!name) return;
    const [base, lang] = name.split(/::|:(?=[A-Za-z])/) as [string, string | undefined];
    const key = base.trim().toLowerCase().replace(/ /g, "_");
    if (lang === undefined) {
      if (!plain.has(key)) plain.set(key, i);
      return;
    }
    const code = /\(([^)]+)\)\s*$/.exec(lang)?.[1]?.trim() ?? LANGUAGE_NAMES[lang.trim().toLowerCase()];
    if (!code || !LOCALE_PATTERN.test(code)) {
      if (["label", "hint"].includes(key)) issues.push({ sheet, row: 1, message: `The column "${name}" was left out: give the language a code, as in "label::English (en)".` });
      return;
    }
    languages.add(code);
    if (!translated.has(key)) translated.set(key, new Map());
    translated.get(key)!.set(code, i);
  });
  return { plain, translated };
}

/**
 * An XLSForm expression (XPath) in the Kvesto expression language, or the reason it can't be. `${q}` references
 * become `{id}`, `.` becomes the question itself, and the common functions are renamed.
 */
export function xpathToExpression(xpath: string, ids: Map<string, string>, self?: string): { expr: string } | { error: string } {
  let out = "";
  // Strings are copied as they are; only the code between them is translated.
  const parts = xpath.trim().split(/('(?:[^'])*'|"(?:[^"])*")/);
  for (let i = 0; i < parts.length; i++) {
    let part = parts[i]!;
    if (i % 2 === 1) {
      out += part;
      continue;
    }
    let missing = "";
    part = part.replace(/\$\{([^}]+)\}/g, (_, name: string) => {
      const id = ids.get(name.trim());
      if (!id) missing ||= name;
      return `{${id ?? name}}`;
    });
    if (missing) return { error: `it refers to "${missing}", which isn't a question in the form` };
    if (/(^|[^\w.{])\.\.|\/[A-Za-z_]/.test(part)) return { error: "it uses an XPath path, which Kvesto doesn't have" };
    if (/(^|[^\w.}])\.(?![\w.])/.test(part)) {
      if (!self) return { error: "it refers to the current answer (.) outside a constraint" };
      part = part.replace(/(^|[^\w.}])\.(?![\w.])/g, `$1{${self}}`);
    }
    const renamed = (code: string) =>
      code
        .replace(/\bcount-selected\s*\(/g, "count(")
        .replace(/\bstring-length\s*\(/g, "length(")
        .replace(/\bselected\s*\(/g, "contains(")
        .replace(/\bif\s*\(/g, "iif(")
        .replace(/\btrue\s*\(\s*\)/g, "true")
        .replace(/\bfalse\s*\(\s*\)/g, "false")
        .replace(/\bdiv\b/g, "/")
        .replace(/\bmod\b/g, "%");
    // The `{id}` references stay as they are: a question may be named like an operator (`div`, `mod`).
    out += part.split(/(\{[^}]*\})/).map((piece, j) => (j % 2 ? piece : renamed(piece))).join("");
  }
  try {
    const calls: string[] = [];
    const walk = (n: ReturnType<typeof parseExpression>): void => {
      if (n.type === "call") {
        calls.push(n.name);
        n.args.forEach(walk);
      } else if (n.type === "unary") walk(n.arg);
      else if (n.type === "binary") {
        walk(n.left);
        walk(n.right);
      }
    };
    walk(parseExpression(out));
    const unknown = calls.find((c) => !BUILTIN_FUNCTIONS.includes(c));
    if (unknown) return { error: `it uses the function ${unknown}(), which Kvesto doesn't have` };
  } catch (e) {
    return { error: `Kvesto can't read it (${e instanceof Error ? e.message : String(e)})` };
  }
  return { expr: out };
}

export function fromXlsForm(sheets: Map<string, Rows>, options: { id?: string; title?: string } = {}): ImportResult {
  const issues: ImportIssue[] = [];
  const origins: Origins = new Map();
  const find = (name: string) => [...sheets.entries()].find(([n]) => n.trim().toLowerCase() === name)?.[1];
  const surveyRows = find("survey");
  if (!surveyRows?.length) throw new Error('An XLSForm needs a "survey" sheet');
  const languages = new Set<string>();
  const head = readHeader(surveyRows[0]!, languages, issues, "survey");
  if (!head.plain.has("type")) throw new Error('The "survey" sheet has no "type" column');

  // Settings.
  const settingsRows = find("settings");
  const settings = new Map<string, string>();
  if (settingsRows && settingsRows.length > 1) {
    settingsRows[0]!.forEach((h, i) => settings.set(h.trim().toLowerCase(), settingsRows[1]![i]?.trim() ?? ""));
  }
  const declared = settings.get("default_language") ?? "";
  const declaredCode = /\(([^)]+)\)\s*$/.exec(declared)?.[1] ?? LANGUAGE_NAMES[declared.toLowerCase()] ?? (LOCALE_PATTERN.test(declared) ? declared : undefined);

  // Choices: list name → choices, with the column layout of the choices sheet.
  const choiceRows = find("choices") ?? [];
  const choiceHead = choiceRows.length ? readHeader(choiceRows[0]!, languages, issues, "choices") : null;
  const defaultLocale = declaredCode && languages.has(declaredCode) ? declaredCode : [...languages][0];

  const textFrom = (h: Header, row: string[], key: string): Text | undefined => {
    const out: Record<string, string> = {};
    for (const [code, col] of h.translated.get(key) ?? []) {
      const v = row[col]?.trim();
      if (v) out[code] = v;
    }
    const plain = h.plain.has(key) ? row[h.plain.get(key)!]?.trim() : undefined;
    if (!Object.keys(out).length) return plain || undefined;
    if (plain && defaultLocale && !out[defaultLocale]) out[defaultLocale] = plain;
    return out;
  };
  const textString = (t: Text | undefined) => (t === undefined ? "" : typeof t === "string" ? t : (defaultLocale && t[defaultLocale]) || Object.values(t)[0] || "");

  const lists = new Map<string, { value: string; label: Text }[]>();
  if (choiceHead) {
    const col = (row: string[], name: string) => row[choiceHead.plain.get(name) ?? -1]?.trim() ?? "";
    choiceRows.slice(1).forEach((row, i) => {
      const list = col(row, "list_name") || col(row, "list name");
      const value = col(row, "name") || col(row, "value");
      if (!list || !value) return;
      const label = textFrom(choiceHead, row, "label") ?? value;
      if (!lists.has(list)) lists.set(list, []);
      const choices = lists.get(list)!;
      if (choices.some((c) => c.value === value)) {
        issues.push({ sheet: "choices", row: i + 2, message: `The choice "${value}" appears twice in the list "${list}"; the second was left out.` });
        return;
      }
      choices.push({ value, label });
    });
  }

  const col = (row: string[], name: string) => row[head.plain.get(name) ?? -1]?.trim() ?? "";
  const ids = new Map<string, string>(); // XLSForm name → Kvesto id
  const idGen = new Ids();

  // First pass: every name gets its id, so expressions can refer to any question.
  surveyRows.slice(1).forEach((row) => {
    const name = col(row, "name");
    if (name && !ids.has(name)) ids.set(name, idGen.take(name.replace(/\./g, "_")));
  });

  type Container = { elements: ElementInput[]; kind: "page" | "group" | "repeat"; id: string };
  const root: Container = { elements: [], kind: "page", id: "" };
  const stack: Container[] = [root];
  const variables: { name: string; expr: string }[] = [];
  let overLimit: { sheet: string; row: number; name: string; count: number } | undefined;
  const hiddenFields: string[] = [];
  const metadata: string[] = [];

  const translate = (where: { sheet: string; row: number }, what: string, src: string, self?: string) => {
    const result = xpathToExpression(src, ids, self);
    if ("error" in result) {
      issues.push({ ...where, message: `The ${what} "${src}" was left out: ${result.error}.` });
      return undefined;
    }
    return result.expr;
  };

  surveyRows.slice(1).forEach((row, index) => {
    const at = { sheet: "survey", row: index + 2 };
    const typeText = col(row, "type").replace(/\s+/g, " ");
    if (!typeText) return;
    const tokens = typeText.toLowerCase().replace(/^(begin|end)[_ ](group|repeat)$/, "$1 $2").split(" ");
    const [kind, arg] = [tokens[0]!, typeText.split(" ")[1]];
    const name = col(row, "name");

    if (kind === "end" && (tokens[1] === "group" || tokens[1] === "repeat")) {
      if (stack.length > 1) stack.pop();
      else issues.push({ ...at, message: `"${typeText}" has no matching begin.` });
      return;
    }
    if (METADATA.has(kind)) {
      metadata.push(name || kind);
      return;
    }
    if (kind === "calculate") {
      const expr = translate(at, "calculation", col(row, "calculation"));
      if (name && expr) {
        // The schema refuses a survey with more variables than this, so stop here and say so once.
        if (variables.length >= SURVEY_LIMITS.variables) {
          if (!overLimit) {
            overLimit = { ...at, name: ids.get(name)!, count: 0 };
          }
          overLimit.count++;
          return;
        }
        variables.push({ name: ids.get(name)!, expr });
        origins.set(`$${ids.get(name)}`, at);
      }
      return;
    }
    if (kind === "hidden") {
      if (name) hiddenFields.push(ids.get(name)!);
      return;
    }
    if (!name) {
      issues.push({ ...at, message: `The "${typeText}" row has no name and was left out.` });
      return;
    }
    const id = ids.get(name)!;
    origins.set(id, at);
    const title = textFrom(head, row, "label");
    const hint = textFrom(head, row, "hint");
    const appearance = col(row, "appearance").toLowerCase();
    const base: Record<string, unknown> = { id, title: title ?? name };
    if (hint) base.description = hint;

    const relevant = col(row, "relevant");
    if (relevant) {
      const expr = translate(at, "condition", relevant);
      if (expr) base.visibleIf = { expr };
    }

    if (kind === "begin" && (tokens[1] === "group" || tokens[1] === "repeat")) {
      const panel: Record<string, unknown> = { id, type: "panel", elements: [] };
      if (title) panel.title = title;
      if (base.visibleIf) panel.visibleIf = base.visibleIf;
      if (tokens[1] === "repeat") {
        panel.repeat = {};
        const count = col(row, "repeat_count");
        if (count) {
          if (/^\d+$/.test(count)) panel.repeat = { min: Number(count), max: Math.max(1, Number(count)) };
          else {
            const expr = translate(at, "repeat count", count);
            if (expr) panel.repeat = { count: expr };
          }
        }
        if (stack.filter((c) => c.kind === "repeat").length >= 2) {
          issues.push({ ...at, message: `The repeat "${name}" is inside two others; Kvesto nests repeats two deep, so it was made a group.` });
          delete panel.repeat;
        }
      }
      stack.at(-1)!.elements.push(panel as unknown as ElementInput);
      stack.push({ elements: panel.elements as ElementInput[], kind: tokens[1] === "repeat" && panel.repeat ? "repeat" : "group", id });
      return;
    }

    let element: Record<string, unknown> | null = null;
    switch (kind) {
      case "text":
        element = { ...base, type: appearance === "multiline" ? "comment" : "text" };
        break;
      case "integer":
      case "decimal":
        element = { ...base, type: "text", inputType: "number" };
        break;
      case "date":
        element = { ...base, type: "text", inputType: "date" };
        break;
      case "time":
        element = { ...base, type: "text", inputType: "time" };
        break;
      case "datetime":
        element = { ...base, type: "text", inputType: "date" };
        issues.push({ ...at, message: `"${name}" asks for a date and time; Kvesto asks for the date only.` });
        break;
      case "note":
        element = { id, type: "content", markdown: textString(title) || name, ...(base.visibleIf ? { visibleIf: base.visibleIf } : {}) };
        break;
      case "acknowledge":
      case "trigger":
        element = { ...base, type: "boolean", consent: true };
        break;
      case "select_one":
      case "select_multiple":
      case "rank": {
        const list = arg ? lists.get(arg) : undefined;
        if (!list?.length) {
          issues.push({ ...at, message: `"${name}" uses the choice list "${arg ?? ""}", which is empty or not on the choices sheet; it was left out.` });
          return;
        }
        const choices = list.map((c) => ({ value: c.value, label: c.label }));
        if (kind === "rank") element = { ...base, type: "ranking", choices };
        else if (kind === "select_multiple") element = { ...base, type: "multiple-choice", choices };
        else if (/minimal|autocomplete|search/.test(appearance)) element = { ...base, type: "dropdown", choices, ...(appearance.includes("autocomplete") || appearance.includes("search") ? { searchable: true } : {}) };
        else element = { ...base, type: "single-choice", choices };
        if (tokens.includes("or_other") && kind !== "rank") element.other = {};
        if (col(row, "choice_filter")) issues.push({ ...at, message: `The choice filter of "${name}" was left out: every choice is offered.` });
        break;
      }
      case "select_one_from_file":
      case "select_multiple_from_file":
        issues.push({ ...at, message: `"${name}" takes its choices from the file "${arg ?? ""}", which isn't part of the form; it was left out.` });
        return;
      case "geopoint":
        element = { ...base, type: "location", mode: "point" };
        break;
      case "geotrace":
        element = { ...base, type: "location", mode: "path" };
        break;
      case "geoshape":
        element = { ...base, type: "location", mode: "area" };
        break;
      case "image":
        element = appearance === "signature" ? { ...base, type: "signature" } : { ...base, type: "file", accept: ["image/*"], maxFiles: 1, ...(/new/.test(appearance) ? { capture: appearance.includes("front") ? "user" : "environment" } : {}) };
        break;
      case "audio":
        element = { ...base, type: "recording", media: "audio" };
        break;
      case "video":
        element = { ...base, type: "recording", media: "video" };
        break;
      case "file":
        element = { ...base, type: "file", maxFiles: 1 };
        break;
      case "barcode":
        element = { ...base, type: "barcode" };
        break;
      case "range": {
        const params = Object.fromEntries([...col(row, "parameters").matchAll(/(\w+)\s*=\s*([-\d.]+)/g)].map((m) => [m[1]!.toLowerCase(), Number(m[2])]));
        const min = params.start ?? 1;
        const max = params.end ?? 10;
        const step = params.step ?? 1;
        element =
          appearance === "rating" && Number.isInteger(min) && Number.isInteger(max) && step === 1 && max - min <= 20
            ? { ...base, type: "rating", min, max }
            : { ...base, type: "slider", min, max, step: Math.abs(step) || 1 };
        break;
      }
      default:
        issues.push({ ...at, message: `"${name}" has the type "${typeText}", which Kvesto doesn't have; it was left out.` });
        return;
    }

    if (element.type !== "content") {
      const required = col(row, "required");
      if (truthy(required)) element.required = true;
      else if (required && !/^(no|false|false\(\)|0)$/i.test(required)) {
        const expr = translate(at, "required condition", required);
        if (expr) element.requiredIf = { expr };
      }
      if (truthy(col(row, "read_only"))) element.readOnly = true;
      const constraint = col(row, "constraint");
      if (constraint) {
        const message = textFrom(head, row, "constraint_message");
        const regex = /^regex\(\s*\.\s*,\s*(['"])(.*)\1\s*\)$/.exec(constraint);
        if (regex && (element.type === "text" || element.type === "comment")) {
          element.validators = [{ type: "pattern", pattern: regex[2]!, ...(message ? { message } : {}) }];
        } else {
          const expr = translate(at, "constraint", constraint, id);
          if (expr) element.validators = [{ type: "expression", expr, ...(message ? { message } : {}) }];
        }
      }
      const fallback = col(row, "default");
      if (fallback) {
        if (/\$\{|\(/.test(fallback)) {
          const expr = translate(at, "default", fallback);
          if (expr) element.defaultExpr = expr;
        } else if (element.type === "multiple-choice") element.defaultValue = fallback.split(/\s+/);
        else if (element.inputType === "number" || element.type === "slider" || element.type === "rating") element.defaultValue = Number(fallback);
        else element.defaultValue = fallback;
      }
      // Calculations shown to the respondent become computed questions.
      const calculation = col(row, "calculation");
      if (calculation) issues.push({ ...at, message: `The calculation of "${name}" was left out: use a calculate row for it.` });
      for (const a of appearance.split(/\s+/).filter(Boolean)) {
        if (!QUIET_APPEARANCES.test(a)) issues.push({ ...at, message: `The appearance "${a}" of "${name}" was left out.` });
      }
    }
    stack.at(-1)!.elements.push(element as unknown as ElementInput);
  });

  if (overLimit) {
    const { count, name, ...where } = overLimit;
    issues.push({ ...where, message: `Kvesto allows at most ${SURVEY_LIMITS.variables} variables in a survey: the calculations from "${name}" on (${count} of them) were left out.` });
  }
  if (stack.length > 1) issues.push({ sheet: "survey", message: `"begin ${stack.at(-1)!.kind}" for "${stack.at(-1)!.id}" has no matching end; the rest of the form went inside it.` });
  if (metadata.length) issues.push({ sheet: "survey", message: `Metadata fields were left out (${metadata.join(", ")}): Kvesto records the start and end time of every response itself.` });
  if (hiddenFields.length) issues.push({ sheet: "survey", message: `Hidden fields (${hiddenFields.join(", ")}) are filled from the page that shows the survey, not from a default.` });

  const title = options.title ?? (settings.get("form_title") || "Imported survey");
  const survey: SurveyInput = {
    schemaVersion: 1,
    id: options.id ?? slug(settings.get("form_id") || title, "imported"),
    title,
    pages: [{ id: "page1", elements: root.elements.length ? root.elements : [{ id: "intro", type: "content", markdown: "This form had no questions Kvesto could use." } as ElementInput] }],
    ...(variables.length ? { variables } : {}),
    ...(hiddenFields.length ? { hiddenFields } : {}),
    ...(languages.size ? { defaultLocale: defaultLocale!, locales: [...languages] } : {}),
  } as SurveyInput;
  return { survey: finish(survey, origins, issues), format: "xlsform", issues };
}
