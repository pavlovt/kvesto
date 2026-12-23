/**
 * Webhook deliveries: each event becomes a stored delivery, sent with an
 * HMAC-SHA256 signature and retried with growing delays until it succeeds or
 * runs out of attempts. The delivery log is what the deliveries route shows.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Survey, SurveyResponse } from "@kvesto/core";
import { guardOutboundUrl, OutboundUrlError, postGuarded, type OutboundOptions } from "./outbound.js";
import type { SurveyRepository } from "./repository.js";

/** `response.reviewed` (M78): a review status, assignee, tag or approval decision changed. */
export const WEBHOOK_EVENTS = ["response.completed", "response.updated", "response.reviewed"] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export interface WebhookOptions {
  /**
   * How requests are sent. Default: `node:https`, checking the address the connection uses. A `fetch` given here
   * (say for a proxy) resolves names itself, without that check.
   */
  fetch?: typeof fetch;
  /** Delays before each retry, in milliseconds. Default 10 s, 1 min, 5 min, 30 min, 2 h. */
  retryDelays?: number[];
  /** Give up on one attempt after this long. Default 10 s. */
  timeoutMs?: number;
  /** Which URLs may be called. Default: public https only. */
  outbound?: OutboundOptions;
  /**
   * Also look for due deliveries this often, so retries left waiting by a process that stopped go out on a server
   * nobody is calling. Without it they wait for the next request. `kvesto-server` uses 60. At most about 24.8 days.
   */
  pollEverySeconds?: number;
}

/** A new signing secret for a webhook. */
export const newWebhookSecret = () => `whsec_${randomBytes(24).toString("base64url")}`;

/** The `Kvesto-Signature` value for a body: `t=<unix seconds>,v1=<hex HMAC-SHA256 of "t.body">`. */
export function signWebhook(secret: string, body: string, timestamp = Math.floor(Date.now() / 1000)): string {
  const mac = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return `t=${timestamp},v1=${mac}`;
}

/**
 * Check a delivery's `Kvesto-Signature` header on the receiving side: the
 * HMAC must match and the timestamp be at most `toleranceSeconds` old (it
 * stops replays). Use the raw request body, before any JSON parsing.
 */
export function verifyWebhook(secret: string, header: string | null | undefined, body: string, toleranceSeconds = 300, now = Date.now()): boolean {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(",").map((p) => p.trim().split("=") as [string, string]));
  const t = Number(parts.t);
  if (!Number.isFinite(t) || Math.abs(now / 1000 - t) > toleranceSeconds || !parts.v1) return false;
  const expected = Buffer.from(createHmac("sha256", secret).update(`${t}.${body}`).digest("hex"));
  const given = Buffer.from(parts.v1);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export interface WebhookDispatcher {
  /** Queue an event for the survey's webhooks and start sending. */
  emit(survey: Survey, event: WebhookEvent, response: SurveyResponse, extra?: Record<string, unknown>): Promise<void>;
  /** Send everything that is due now, until nothing is (for tests and shutdown). */
  flush(): Promise<void>;
  /**
   * Start sending what is due, at most once a minute, without waiting. The app calls it on every request, so
   * deliveries left waiting by a process that stopped (their retry timers went with it) still go out.
   */
  poll(): void;
  /** Stop the retry and polling timers. */
  stop(): void;
  /** Deliveries this process gave up on (no retries left, or a refused URL) since it started. */
  readonly failed: number;
}

/** How often `poll()` looks for due deliveries, such as retries left waiting by a process that stopped. */
const POLL_MS = 60_000;
/** The longest delay a Node timer takes (about 24.8 days): a longer one is replaced with 1 ms. */
export const MAX_TIMER_MS = 2_147_483_647;

const DEFAULT_DELAYS = [10_000, 60_000, 300_000, 1_800_000, 7_200_000];

export function createWebhookDispatcher(repo: SurveyRepository, options: WebhookOptions = {}, log: Pick<Console, "error"> = console): WebhookDispatcher {
  const delays = options.retryDelays ?? DEFAULT_DELAYS;
  const custom = options.fetch;
  const post = async (url: URL, request: { headers: Record<string, string>; body: string; signal: AbortSignal }) =>
    // A redirect could point anywhere, so none are followed.
    custom ? (await custom(url, { ...request, method: "POST", redirect: "manual" })).status : postGuarded(url, request, options.outbound);
  let running: Promise<void> | null = null;
  let again = false;
  let lastPoll = -Infinity;
  let failed = 0;
  const timers = new Set<ReturnType<typeof setTimeout>>();

  const later = (ms: number) => {
    const t = setTimeout(() => {
      timers.delete(t);
      background();
    }, ms);
    // Retries never keep the process alive on their own.
    (t as { unref?: () => void }).unref?.();
    timers.add(t);
  };

  async function attempt(d: Awaited<ReturnType<SurveyRepository["dueDeliveries"]>>[number]) {
    const attempts = d.attempts + 1;
    let statusCode: number | null = null;
    let error: string | null = null;
    let retry = true;
    try {
      // Checked again on every attempt, so a host that now resolves to a private address is caught.
      const url = await guardOutboundUrl(d.url, options.outbound);
      const status = await post(url, {
        headers: {
          "content-type": "application/json",
          "user-agent": "Kvesto-Webhooks/1",
          "kvesto-event": d.event,
          "kvesto-delivery": d.id,
          "kvesto-signature": signWebhook(d.secret, d.payload),
        },
        body: d.payload,
        signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
      });
      statusCode = status;
      if (status >= 200 && status < 300) {
        await repo.updateDelivery(d.id, { status: "succeeded", attempts, lastStatusCode: statusCode, lastError: null, nextAttemptAt: null });
        return;
      }
      error = `HTTP ${status}`;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      if (e instanceof OutboundUrlError) retry = false;
    }
    const delay = delays[attempts - 1];
    if (!retry || delay === undefined) {
      await repo.updateDelivery(d.id, { status: "failed", attempts, lastStatusCode: statusCode, lastError: error, nextAttemptAt: null });
      failed++;
      return;
    }
    await repo.updateDelivery(d.id, {
      attempts,
      lastStatusCode: statusCode,
      lastError: error,
      nextAttemptAt: new Date(Date.now() + delay).toISOString(),
    });
    later(delay);
  }

  // A delivery being sent is claimed for this long (a timed-out attempt and a minute to record it), so other servers on
  // the database leave it alone; if this process stops before recording the attempt, another one sends it after that.
  const leaseMs = (options.timeoutMs ?? 10_000) + 60_000;

  async function run() {
    for (;;) {
      const due = await repo.dueDeliveries(new Date().toISOString(), 20, new Date(Date.now() + leaseMs).toISOString());
      if (!due.length) return;
      await Promise.all(due.map(attempt));
    }
  }

  /** A kick nobody waits for: a failure (say the database is down) is logged, never left unhandled. */
  function background() {
    lastPoll = Date.now();
    kick().catch((e) => log.error("[kvesto] delivering webhooks failed", e));
  }

  /** One run at a time; a kick during a run makes it go round once more. */
  function kick(): Promise<void> {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      do {
        again = false;
        await run();
      } while (again);
    })().finally(() => (running = null));
    return running;
  }

  const interval = options.pollEverySeconds ? setInterval(background, Math.min(options.pollEverySeconds * 1000, MAX_TIMER_MS)) : undefined;
  (interval as { unref?: () => void } | undefined)?.unref?.();

  return {
    async emit(survey, event, response, extra) {
      const hooks = (await repo.listWebhooks(survey.id)).filter((h) => h.events.includes(event));
      if (!hooks.length) return;
      const payload = JSON.stringify({ event, surveyId: survey.id, sentAt: new Date().toISOString(), response, ...extra });
      for (const h of hooks) await repo.createDelivery({ webhookId: h.id, event, payload });
      background();
    },
    poll() {
      if (Date.now() - lastPoll >= POLL_MS) background();
    },
    async flush() {
      await kick();
      while (running) await running;
    },
    stop() {
      clearInterval(interval);
      for (const t of timers) clearTimeout(t);
      timers.clear();
    },
    get failed() {
      return failed;
    },
  };
}
