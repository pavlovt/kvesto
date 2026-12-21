/**
 * Integrations on top of Kvesto's webhooks (M69): a relay that checks a delivery's signature and passes the response
 * on to Google Sheets, Slack or an automation tool. It runs wherever `Request`, `fetch` and WebCrypto do (Node 22,
 * Deno, Bun, Cloudflare Workers). Kvesto masks `pii` answers before it sends a webhook; given the survey, the relay
 * masks them again, so a misconfigured server still never forwards them.
 */
import { exportTable, maskResponse, textOf, type Survey, type SurveyResponse } from "@kvesto/core";

export { googleSheets, slack, slackMessage, automation, automationPayload, type GoogleSheetsOptions, type SlackOptions, type AutomationOptions } from "./targets.js";

/** One answer column of a response, in the survey's order. */
export interface Field {
  /** The column's key: a question id, or a path such as `matrix.row` (`id`, `submitted` and `status` come first). */
  key: string;
  /** The question's title, or the key when there is no survey. */
  label: string;
  /** The answer as text: choice labels, "Yes" and "No", lists joined with commas. Empty when unanswered. */
  value: string;
}

/** A webhook delivery, ready to send on. */
export interface ResponseRecord {
  event: string;
  surveyId: string;
  /** The survey's title, or its id when the relay wasn't given the survey. */
  surveyTitle: string;
  /** The `Kvesto-Delivery` id: the same for every retry of one delivery, so a target can skip one it has seen. */
  deliveryId?: string;
  /** The response as Kvesto sent it, with `pii` answers masked. */
  response: SurveyResponse;
  fields: Field[];
}

/** Where a relay sends records. */
export interface Target {
  name: string;
  send(record: ResponseRecord): Promise<void>;
}

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

/**
 * Checks a `Kvesto-Signature` header (`t=<unix seconds>,v1=<hex HMAC-SHA256 of "t.body">`) against the raw body, the
 * same way the server's `verifyWebhook` does, with WebCrypto. A timestamp more than `toleranceSeconds` away is
 * refused, which stops replays.
 */
export async function verifySignature(secret: string, header: string | null | undefined, body: string, toleranceSeconds = 300, now = Date.now()): Promise<boolean> {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(",").map((p) => p.trim().split("=") as [string, string]));
  const t = Number(parts.t);
  if (!Number.isFinite(t) || Math.abs(now / 1000 - t) > toleranceSeconds || !parts.v1) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${body}`)));
  const given = parts.v1;
  // Compared in constant time, so the time taken says nothing about how much of a guess was right.
  let diff = expected.length ^ given.length;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ given.charCodeAt(i % Math.max(given.length, 1));
  return diff === 0;
}

const plain = (v: unknown): string => {
  if (v === undefined || v === null) return "";
  if (Array.isArray(v) && v.every((x) => typeof x !== "object" || x === null)) return v.join(", ");
  return typeof v === "object" ? JSON.stringify(v) : String(v);
};

/**
 * The record for a webhook payload (`{ event, surveyId, response, … }`). With the survey, the fields have the
 * questions' titles and answers read as the CSV export reads them, and `pii` answers are masked here too; without it,
 * the fields are the answers' keys and raw values.
 */
export function toRecord(payload: { event: string; surveyId: string; response: SurveyResponse }, survey?: Survey, options: { locale?: string; deliveryId?: string } = {}): ResponseRecord {
  const response = survey ? maskResponse(survey, payload.response) : payload.response;
  let fields: Field[];
  if (survey) {
    const labelled = exportTable(survey, [response], { locale: options.locale });
    const keys = exportTable(survey, [response], { values: true, locale: options.locale }).header;
    fields = labelled.header.map((label, i) => ({ key: keys[i]!, label, value: labelled.rows[0]![i] ?? "" }));
  } else {
    fields = [
      { key: "id", label: "id", value: response.id },
      { key: "submitted", label: "submitted", value: response.createdAt },
      { key: "status", label: "status", value: response.status ?? "complete" },
      ...Object.entries(response.answers ?? {}).map(([key, v]) => ({ key, label: key, value: plain(v) })),
    ];
  }
  return {
    event: payload.event,
    surveyId: payload.surveyId,
    surveyTitle: (survey && textOf(survey.title, options.locale)) || payload.surveyId,
    ...(options.deliveryId ? { deliveryId: options.deliveryId } : {}),
    response,
    fields,
  };
}

const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;

/** The request's body as text, or undefined when it is longer than `max` bytes (read in chunks, so a lying length header does not help). */
async function readText(request: Request, max: number): Promise<string | undefined> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

export interface RelayOptions {
  /** The webhook's signing secret (`whsec_…`), shown once when the webhook is made. */
  secret: string;
  targets: Target[];
  /** The survey, for column titles, choice labels and masking; or a function that finds it by id. */
  survey?: Survey | ((surveyId: string) => Survey | undefined | Promise<Survey | undefined>);
  /** Only pass on these events. Default: all. */
  events?: string[];
  /** Labels in this locale. */
  locale?: string;
  /** How old a signature may be. Default 300 seconds. */
  toleranceSeconds?: number;
  /** The largest body, in bytes, the relay reads; a bigger one is answered with 413. Default 1048576 (1 MiB). */
  maxBodyBytes?: number;
  /**
   * Remembers which target got which delivery, so a retry after one target failed goes only to the targets that
   * have not got it yet (instead of the same row twice in a sheet). Keys are `<SHA-256 hex of the signed body>:<target name>`
   * (not the unsigned `Kvesto-Delivery` header, which anyone could change).
   * Any set will do: a `Set`, a KV namespace, a table. Without it a retry goes to every target again.
   */
  seen?: { has(key: string): boolean | Promise<boolean>; add(key: string): unknown };
}

/**
 * A handler for the URL a Kvesto webhook calls: `(request) => Promise<Response>`. It refuses a request without a
 * valid signature (401) and answers 502 when a target fails, so Kvesto retries the delivery later (a retry goes to
 * every target again unless `seen` is given). Mount it in any framework that speaks `Request` and `Response`, such as Hono:
 * `app.post("/kvesto", (c) => relay(c.req.raw))`.
 */
export function createRelay(options: RelayOptions): (request: Request) => Promise<Response> {
  const names = new Set<string>();
  for (const t of options.targets) {
    if (names.has(t.name)) throw new Error(`Duplicate target name "${t.name}": give each target its own name`);
    names.add(t.name);
  }
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const reply = (status: number, body: Record<string, unknown>) => Response.json(body, { status });
  return async (request) => {
    if (request.method !== "POST") return reply(405, { error: "Use POST" });
    const declared = Number(request.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > maxBodyBytes) return reply(413, { error: "Body too large" });
    const body = await readText(request, maxBodyBytes);
    if (body === undefined) return reply(413, { error: "Body too large" });
    if (!(await verifySignature(options.secret, request.headers.get("kvesto-signature"), body, options.toleranceSeconds))) {
      return reply(401, { error: "Bad or missing Kvesto-Signature" });
    }
    let payload: { event: string; surveyId: string; response: SurveyResponse };
    try {
      payload = JSON.parse(body);
      if (typeof payload?.event !== "string" || typeof payload.surveyId !== "string" || typeof payload.response !== "object" || payload.response === null) throw new Error();
    } catch {
      return reply(400, { error: "Not a Kvesto webhook payload" });
    }
    if (options.events && !options.events.includes(payload.event)) return reply(200, { skipped: payload.event });
    const survey = typeof options.survey === "function" ? await options.survey(payload.surveyId) : options.survey;
    if (survey && survey.id !== payload.surveyId) return reply(400, { error: `This relay is for the survey "${survey.id}"` });
    const record = toRecord(payload, survey, { locale: options.locale, deliveryId: request.headers.get("kvesto-delivery") ?? undefined });
    const { seen } = options;
    const bodyHash = seen ? hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body))) : "";
    const results = await Promise.allSettled(
      options.targets.map(async (t) => {
        const key = seen ? `${bodyHash}:${t.name}` : undefined;
        if (key && (await seen!.has(key))) return;
        await t.send(record);
        if (key) await seen!.add(key);
      }),
    );
    const failed = results.flatMap((r, i) => (r.status === "rejected" ? [`${options.targets[i]!.name}: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`] : []));
    return failed.length ? reply(502, { error: "Sending failed", failed }) : reply(200, { sent: options.targets.map((t) => t.name) });
  };
}
