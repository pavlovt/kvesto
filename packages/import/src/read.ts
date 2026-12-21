/**
 * Reading spreadsheets without a library: `.xlsx` (a zip of XML files, unpacked with the platform's
 * `DecompressionStream`) and CSV. Both give rows of cell texts.
 */

export type Rows = string[][];

/** Largest file the readers take, unpacked, in bytes. A spreadsheet of questions is far smaller. */
export const MAX_IMPORT_BYTES = 20 * 1024 * 1024;

const u16 = (b: Uint8Array, at: number) => b[at]! | (b[at + 1]! << 8);
const u32 = (b: Uint8Array, at: number) => (b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16) | (b[at + 3]! << 24)) >>> 0;

/** Rows and columns a sheet can have (Excel's own limits); a reference beyond them is not a real sheet. */
const MAX_ROWS = 1_048_576;
const MAX_COLUMNS = 16_384;
/** Cells in all the rows of all the sheets read, empty ones included: sparse references would otherwise be padded out without bound. */
const MAX_CELLS = 5_000_000;

const tooLarge = () => new Error("The file is too large to import");

/** Unpack one deflated entry, giving up as soon as it would pass `limit` bytes (a zip bomb never gets that far). */
async function inflate(data: Uint8Array, limit: number): Promise<Uint8Array> {
  const reader = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

/** The files in a zip archive, by name. Only stored and deflated entries are supported (what spreadsheets use). */
export async function unzip(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  // The end-of-central-directory record is in the last 64 KB + 22 bytes.
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) {
    if (u32(bytes, i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("Not a zip file (an .xlsx file is one)");
  const count = u16(bytes, end + 10);
  let at = u32(bytes, end + 16);
  const files = new Map<string, Uint8Array>();
  const decoder = new TextDecoder();
  let budget = MAX_IMPORT_BYTES;
  for (let n = 0; n < count; n++) {
    if (u32(bytes, at) !== 0x02014b50) throw new Error("The zip file is damaged");
    const method = u16(bytes, at + 10);
    const size = u32(bytes, at + 20);
    const nameLength = u16(bytes, at + 28);
    const extraLength = u16(bytes, at + 30);
    const commentLength = u16(bytes, at + 32);
    const local = u32(bytes, at + 42);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + extraLength + commentLength;
    if (u32(bytes, local) !== 0x04034b50) throw new Error("The zip file is damaged");
    const start = local + 30 + u16(bytes, local + 26) + u16(bytes, local + 28);
    const data = bytes.subarray(start, start + size);
    if (method === 0 || method === 8) {
      // One budget for the whole archive: many entries that are each small enough still add up.
      const out = method === 0 ? data : await inflate(data, budget);
      budget -= out.byteLength;
      if (budget < 0) throw tooLarge();
      files.set(name, out);
    }
    // Other methods (or encrypted entries) are skipped: a spreadsheet never needs them.
  }
  return files;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescapeXml = (s: string) =>
  s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);/g, (whole, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "�";
    }
    // Own names only: `&constructor;` is not an entity.
    return Object.hasOwn(ENTITIES, e) ? ENTITIES[e]! : whole;
  });

/**
 * The elements called `name` in a fragment, in order: the attribute text after the name and the text between the tags
 * (`undefined` for `<name/>`). Found with `indexOf`, so every part of the text is read once: lazy patterns pair each
 * unclosed tag with the end of the file, which is quadratic (391 KB took 9.6 s). A tag that never closes ends the scan.
 */
function* elements(xml: string, name: string): Generator<{ head: string; body: string | undefined }> {
  const open = `<${name}`;
  const close = `</${name}>`;
  let at = 0;
  for (;;) {
    const start = xml.indexOf(open, at);
    if (start < 0) return;
    const after = start + open.length;
    const next = xml[after];
    // `<c` is not `<col`: the name must end here.
    if (next !== ">" && next !== "/" && next !== " " && next !== "\t" && next !== "\n" && next !== "\r") {
      at = after;
      continue;
    }
    const gt = xml.indexOf(">", after);
    if (gt < 0) return;
    if (xml[gt - 1] === "/") {
      yield { head: xml.slice(after, gt - 1), body: undefined };
      at = gt + 1;
      continue;
    }
    const end = xml.indexOf(close, gt + 1);
    if (end < 0) return;
    yield { head: xml.slice(after, gt), body: xml.slice(gt + 1, end) };
    at = end + close.length;
  }
}

/** All `<t>` texts inside a fragment, joined (rich text has several runs). */
const texts = (xml: string) => [...elements(xml, "t")].map((t) => unescapeXml(t.body ?? "")).join("");

/** The text of a cell's `<v>`, if it has one. */
const valueOf = (body: string) => {
  const start = body.indexOf("<v>");
  const end = start < 0 ? -1 : body.indexOf("</v>", start + 3);
  return end < 0 ? undefined : body.slice(start + 3, end);
};

const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

/** `A` → 0, `AB` → 27. */
const column = (ref: string) => {
  let n = 0;
  for (const c of /^[A-Z]+/.exec(ref)?.[0] ?? "A") n = n * 26 + c.charCodeAt(0) - 64;
  return n - 1;
};

/** What is left of the cell allowance (`MAX_CELLS`) for the whole workbook, all its sheets together. */
interface Budget {
  left: number;
}

function sheetRows(xml: string, shared: string[], budget: Budget): Rows {
  const rows: Rows = [];
  for (const row of elements(xml, "row")) {
    const r = Number(attr(row.head, "r") ?? rows.length + 1) - 1;
    if (!Number.isInteger(r) || r < 0 || r >= MAX_ROWS) throw tooLarge();
    const cells: string[] = [];
    for (const cell of elements(row.body ?? "", "c")) {
      const body = cell.body ?? "";
      const ref = attr(cell.head, "r");
      const at = ref ? column(ref) : cells.length;
      if (at >= MAX_COLUMNS) throw tooLarge();
      const type = attr(cell.head, "t");
      const v = valueOf(body);
      let text = "";
      if (type === "s") text = shared[Number(v)] ?? "";
      else if (type === "inlineStr") text = texts(body);
      else if (type === "b") text = v === "1" ? "TRUE" : v === "0" ? "FALSE" : "";
      else if (v !== undefined) text = unescapeXml(v);
      cells[at] = text;
    }
    budget.left -= cells.length;
    if (budget.left < 0) throw tooLarge();
    rows[r] = Array.from(cells, (c) => c ?? "");
  }
  budget.left -= rows.length;
  if (budget.left < 0) throw tooLarge();
  return Array.from(rows, (r) => r ?? []);
}

/** The sheets of an `.xlsx` workbook, by name, as rows of cell texts (numbers as Excel stores them). */
export async function readXlsx(input: Uint8Array | ArrayBuffer): Promise<Map<string, Rows>> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength > MAX_IMPORT_BYTES) throw new Error("The file is too large to import");
  const files = await unzip(bytes);
  const read = (name: string) => {
    const data = files.get(name);
    return data ? new TextDecoder().decode(data) : undefined;
  };
  const workbook = read("xl/workbook.xml");
  if (!workbook) throw new Error("Not an Excel workbook (.xlsx)");
  const shared = [...elements(read("xl/sharedStrings.xml") ?? "", "si")].map((si) => texts(si.body ?? ""));
  const rels = new Map([...elements(read("xl/_rels/workbook.xml.rels") ?? "", "Relationship")].map((r) => [attr(r.head, "Id") ?? "", attr(r.head, "Target") ?? ""]));
  const sheets = new Map<string, Rows>();
  // One allowance for the workbook: sheets that point at the same file are each charged, though the file is read once.
  const budget: Budget = { left: MAX_CELLS };
  const parsed = new Map<string, { rows: Rows; cost: number }>();
  for (const sheet of elements(workbook, "sheet")) {
    const name = unescapeXml(attr(sheet.head, "name") ?? "");
    const target = rels.get(attr(sheet.head, "r:id") ?? "") ?? "";
    const path = target.startsWith("/") ? target.slice(1) : `xl/${target}`;
    let sheetXml = parsed.get(path);
    if (sheetXml) {
      budget.left -= sheetXml.cost;
      if (budget.left < 0) throw tooLarge();
    } else {
      const xml = read(path);
      if (xml === undefined || xml === "") continue;
      const before = budget.left;
      sheetXml = { rows: sheetRows(xml, shared, budget), cost: before - budget.left };
      parsed.set(path, sheetXml);
    }
    sheets.set(name, sheetXml.rows);
  }
  return sheets;
}

/** CSV rows (RFC 4180 quoting). The separator is a comma, a semicolon or a tab, whichever the first line uses most. */
export function readCsv(text: string): Rows {
  if (text.length > MAX_IMPORT_BYTES) throw new Error("The file is too large to import");
  const body = text.replace(/^\uFEFF/, "");
  const firstLine = body.slice(0, body.search(/\r?\n|$/));
  const counts = [",", ";", "\t"].map((s) => [s, firstLine.split(s).length] as const);
  const sep = counts.reduce((a, b) => (b[1] > a[1] ? b : a))[0];
  const rows: Rows = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (quoted) {
      if (c === '"' && body[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === sep) {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && body[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}
