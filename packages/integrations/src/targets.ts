/** The relay's targets: each sends a record with plain `fetch` calls to the service's HTTP API, no SDK. */
import type { ResponseRecord, Target } from "./index.js";

const failure = async (service: string, res: Response) => new Error(`${service} answered ${res.status}: ${(await res.text()).slice(0, 300)}`);

/** Redirects are refused on every outgoing request: a service that answers 3xx is not followed to another host. */

/** How long a request may take before it is given up (a hung service must not block the relay). */
const DEFAULT_TIMEOUT_MS = 10_000;
const timeout = (options: { timeoutMs?: number }) => AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);

const META = ["id", "submitted", "status"];
/**
 * The answers of a record, without the `id`, `submitted` and `status` columns. `toRecord` puts those first, so a later
 * field with one of these keys is the answer to a question with that id.
 */
const answersOf = (record: ResponseRecord) => record.fields.filter((f, i) => !(i < META.length && META.includes(f.key)));

/** The deliveries now running to one sheet (spreadsheet and tab), so that two at once do not both add the same column. */
const sheetQueues = new Map<string, Promise<unknown>>();

export interface GoogleSheetsOptions {
  /** The target's name in the relay's answer and in the `seen` keys. Default "google-sheets"; give each target of one kind its own name. Names must be unique in a relay. */
  name?: string;
  /** The id in the spreadsheet's URL: `docs.google.com/spreadsheets/d/<id>/edit`. */
  spreadsheetId: string;
  /** The tab to write to. Default: the first one. */
  sheet?: string;
  /**
   * An OAuth access token with the `https://www.googleapis.com/auth/spreadsheets` scope, or a function that returns
   * a current one (tokens expire after an hour), for example from a service account the spreadsheet is shared with.
   */
  accessToken: string | (() => string | Promise<string>);
  /** Give up on a request after this many milliseconds. Default 10000. */
  timeoutMs?: number;
  fetch?: typeof fetch;
}

/**
 * Appends each response as a row. The first row holds the column titles: a question the sheet has no column for yet
 * gets one at the end, and columns are matched by title, so moving or adding columns in the sheet is fine. Values
 * are written as text (`RAW`), so an answer is never run as a formula.
 */
export function googleSheets(options: GoogleSheetsOptions): Target {
  const f = options.fetch ?? fetch;
  const queueKey = `${options.spreadsheetId}\n${options.sheet ?? ""}`;
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(options.spreadsheetId)}/values/`;
  const range = (cells: string) => encodeURIComponent(options.sheet ? `'${options.sheet.replace(/'/g, "''")}'!${cells}` : cells);
  const call = async (method: string, path: string, body?: unknown) => {
    const token = typeof options.accessToken === "function" ? await options.accessToken() : options.accessToken;
    const res = await f(base + path, {
      method,
      signal: timeout(options),
      redirect: "error",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) throw await failure("Google Sheets", res);
    return (await res.json()) as { values?: unknown[][] };
  };
  const write = async (record: ResponseRecord) => {
    const header = ((await call("GET", range("1:1"))).values?.[0] ?? []).map(String);
    const width = header.length;
    const taken = new Set<number>();
    const positions = record.fields.map((field) => {
      let at = header.findIndex((title, i) => title === field.label && !taken.has(i));
      if (at < 0) at = header.push(field.label) - 1;
      taken.add(at);
      return at;
    });
    if (header.length > width) await call("PUT", `${range("1:1")}?valueInputOption=RAW`, { values: [header] });
    const row = header.map(() => "");
    positions.forEach((at, i) => (row[at] = record.fields[i]!.value));
    await call("POST", `${range("A1")}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { values: [row] });
  };
  return {
    name: options.name ?? "google-sheets",
    // Reading the header and writing it back is not one step at Google: two deliveries at once would add the same
    // column twice. So one at a time per sheet in this process (several processes writing one sheet still can).
    send(record) {
      const run = (sheetQueues.get(queueKey) ?? Promise.resolve()).catch(() => undefined).then(() => write(record));
      sheetQueues.set(queueKey, run);
      return run.finally(() => {
        if (sheetQueues.get(queueKey) === run) sheetQueues.delete(queueKey);
      });
    },
  };
}

export interface SlackOptions {
  /** The target's name in the relay's answer and in the `seen` keys. Default "slack"; give each target of one kind its own name. Names must be unique in a relay. */
  name?: string;
  /** An incoming webhook URL (`https://hooks.slack.com/services/…`); it decides the channel. */
  webhookUrl: string;
  /** Leave out the answers and only say that a response came in. Default false. */
  answers?: boolean;
  /** Give up on a request after this many milliseconds. Default 10000. */
  timeoutMs?: number;
  fetch?: typeof fetch;
}

const HEADINGS: Record<string, string> = { "response.completed": "New response", "response.updated": "Response updated", "response.reviewed": "Response reviewed" };
const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** Slack's limits: 50 blocks a message, 10 fields a section, 2000 characters a field. */
const MAX_SECTIONS = 45;

/** The Slack message for a record: a heading, the answered questions in sections of ten, and the response's id. */
export function slackMessage(record: ResponseRecord, withAnswers = true) {
  const heading = `${HEADINGS[record.event] ?? record.event}: ${record.surveyTitle}`;
  const answered = withAnswers ? answersOf(record).filter((f) => f.value !== "") : [];
  const fields = answered.map((f) => ({ type: "mrkdwn", text: cut(`*${escape(f.label)}*\n${escape(f.value)}`, 2000) }));
  const sections = [];
  for (let i = 0; i < fields.length && sections.length < MAX_SECTIONS; i += 10) sections.push({ type: "section", fields: fields.slice(i, i + 10) });
  const left = fields.length - MAX_SECTIONS * 10;
  const submitted = record.fields.find((f) => f.key === "submitted")?.value;
  return {
    text: heading,
    blocks: [
      { type: "header", text: { type: "plain_text", text: cut(heading, 150) } },
      ...sections,
      ...(left > 0 ? [{ type: "context", elements: [{ type: "mrkdwn", text: `${left} more answers are not shown.` }] }] : []),
      { type: "context", elements: [{ type: "mrkdwn", text: escape(`Response ${record.response.id}${submitted ? ` · ${submitted}` : ""}`) }] },
    ],
  };
}

/** Posts each response to a Slack channel through an incoming webhook. */
export function slack(options: SlackOptions): Target {
  const f = options.fetch ?? fetch;
  return {
    name: options.name ?? "slack",
    async send(record) {
      const res = await f(options.webhookUrl, {
        method: "POST",
        signal: timeout(options),
        redirect: "error",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(slackMessage(record, options.answers !== false)),
      });
      if (!res.ok) throw await failure("Slack", res);
    },
  };
}

export interface AutomationOptions {
  /** The target's name in the relay's answer and in the `seen` keys. Default "automation"; give each target of one kind its own name. Names must be unique in a relay. */
  name?: string;
  /** The URL the tool gave you: a Zapier "Catch Hook", a Make custom webhook, an n8n Webhook node, … */
  url: string;
  /** Extra request headers, such as a key the tool checks. */
  headers?: Record<string, string>;
  /** Give up on a request after this many milliseconds. Default 10000. */
  timeoutMs?: number;
  fetch?: typeof fetch;
}

/**
 * The flat JSON an automation tool gets: the response's id, time and status, `answers` (text, by question key) and
 * `titles` (the question titles, by the same keys), so each answer is one field to map.
 */
export function automationPayload(record: ResponseRecord) {
  const answers = answersOf(record);
  const value = (key: string) => record.fields.find((f) => f.key === key)?.value ?? "";
  return {
    event: record.event,
    surveyId: record.surveyId,
    surveyTitle: record.surveyTitle,
    ...(record.deliveryId ? { deliveryId: record.deliveryId } : {}),
    responseId: value("id"),
    submitted: value("submitted"),
    status: value("status"),
    answers: Object.fromEntries(answers.map((f) => [f.key, f.value])),
    titles: Object.fromEntries(answers.map((f) => [f.key, f.label])),
  };
}

/** Posts each response, as flat JSON, to the webhook of an automation tool (Zapier, Make, n8n, Pipedream, …). */
export function automation(options: AutomationOptions): Target {
  const f = options.fetch ?? fetch;
  return {
    name: options.name ?? "automation",
    async send(record) {
      const res = await f(options.url, {
        method: "POST",
        signal: timeout(options),
        redirect: "error",
        headers: { "content-type": "application/json", ...options.headers },
        body: JSON.stringify(automationPayload(record)),
      });
      if (!res.ok) throw await failure("The automation webhook", res);
    },
  };
}
