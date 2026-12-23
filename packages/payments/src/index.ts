/**
 * A payment question (M53). The respondent pays through a provider's hosted checkout; the answer is the checkout's id,
 * and it only counts once the provider's signed webhook has said it is paid. The server creates the checkout (so the
 * amount comes from the survey, never from the browser) and refuses a completed response whose payment it has not seen
 * confirmed, so a forged "paid" answer is turned away. It runs wherever `Request`, `fetch` and WebCrypto do.
 */
import { walkElements, z, type Answers, type CustomQuestion, type QuestionTypeDefinition, type Survey } from "@kvesto/core";
import { freshAnswers } from "./answered.js";

/** The type name a payment question uses in survey JSON. */
export const PAYMENT_TYPE = "x-payment";

export type PaymentStatus = "pending" | "paid" | "failed" | "expired" | "refunded";

/** A checkout the server created, and what the provider has said about it since. */
export interface Payment {
  /** The provider's checkout id: also the answer. */
  id: string;
  surveyId: string;
  questionId: string;
  /** In the currency's smallest unit (cents). */
  amount: number;
  /** Lower-case ISO 4217 code. */
  currency: string;
  status: PaymentStatus;
  /** A completed response has used this payment. */
  claimed: boolean;
  createdAt: string;
  /**
   * The provider's own payment behind the checkout (Stripe's payment intent), kept when the payment is confirmed: a
   * refund or a dispute names only that (M93).
   */
  paymentIntent?: string;
}

/** Where payments are kept. Use a durable one in production: a restart must not forget a payment that was made. */
export interface PaymentStore {
  create(payment: Payment): void | Promise<void>;
  get(id: string): Payment | undefined | Promise<Payment | undefined>;
  /** Sets the status, and the payment intent when one is given (without one, the kept one stays). */
  setStatus(id: string, status: PaymentStatus, paymentIntent?: string): void | Promise<void>;
  /**
   * The payment whose `paymentIntent` this is. Optional, but without it a refund or a dispute, which names only the
   * payment intent, is not seen, and a refunded payment stays paid.
   */
  getByPaymentIntent?(paymentIntent: string): Payment | undefined | Promise<Payment | undefined>;
  /**
   * Marks a paid payment as used by a response. True for the first caller only, and only while the payment is `paid`
   * (not pending, failed or refunded); atomic, so two at once never both win, and a refund can't slip in between.
   */
  claim(id: string): boolean | Promise<boolean>;
  /**
   * Gives a claimed payment back, when the response that claimed it could not be stored. Optional, but without it
   * such a payment stays used.
   */
  release?(id: string): void | Promise<void>;
}

/** A store in memory: for tests and development, since it forgets everything on restart. */
export function memoryPaymentStore(): PaymentStore {
  const payments = new Map<string, Payment>();
  return {
    create: (p) => void payments.set(p.id, { ...p }),
    get: (id) => (payments.has(id) ? { ...payments.get(id)! } : undefined),
    setStatus(id, status, paymentIntent) {
      const p = payments.get(id);
      if (!p) return;
      p.status = status;
      if (paymentIntent) p.paymentIntent = paymentIntent;
    },
    getByPaymentIntent(paymentIntent) {
      for (const p of payments.values()) if (p.paymentIntent === paymentIntent) return { ...p };
      return undefined;
    },
    claim(id) {
      const p = payments.get(id);
      if (!p || p.claimed || p.status !== "paid") return false;
      p.claimed = true;
      return true;
    },
    release: (id) => void (payments.has(id) && (payments.get(id)!.claimed = false)),
  };
}

export interface CheckoutRequest {
  amount: number;
  currency: string;
  description: string;
  /** `surveyId/questionId`, for the provider's records. */
  reference: string;
}

/** What a provider's webhook says about one checkout. */
export interface PaymentEvent {
  /** The checkout's id. A refund or a dispute may give only `paymentIntent` instead. */
  id?: string;
  /** The provider's own payment behind the checkout (Stripe's payment intent): kept with a paid one (M93). */
  paymentIntent?: string;
  status: PaymentStatus;
  /** What the provider says was charged; when given, it must match what the server asked for. */
  amount?: number;
  currency?: string;
}

export interface PaymentProvider {
  createCheckout(request: CheckoutRequest): Promise<{ id: string; url: string }>;
  /**
   * Checks the webhook's signature against the raw body and reads the event. Throw when the signature is wrong;
   * return null for an event that is not about a payment's outcome.
   */
  readWebhook(body: string, headers: Headers): Promise<PaymentEvent | null>;
}

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function hmac(secret: string, text: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text)));
}

/** Compares in constant time, so the time taken says nothing about how much of a guess was right. */
function same(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i % Math.max(b.length, 1));
  return diff === 0;
}

export interface StripeOptions {
  /** `sk_live_…` or `sk_test_…`. */
  secretKey: string;
  /** The webhook endpoint's signing secret, `whsec_…`. */
  webhookSecret: string;
  /** Where Stripe sends the respondent after paying and after cancelling: back to the survey. */
  successUrl: string;
  cancelUrl: string;
  /** Default `fetch`. */
  fetch?: typeof fetch;
  /** Seconds a webhook's timestamp may differ from now. Default 300. */
  toleranceSeconds?: number;
  now?: () => number;
}

/**
 * Stripe Checkout. Point a webhook endpoint at the payments handler and send it `checkout.session.completed`,
 * `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`,
 * and, so a refunded or disputed payment is no longer `paid`, `charge.refunded` and `charge.dispute.created` (M93).
 * Those name the payment intent, which is kept with the payment when it is confirmed. A refund, also a partial one, and
 * a dispute make the payment `refunded`.
 */
export function stripe(options: StripeOptions): PaymentProvider {
  const send = options.fetch ?? fetch;
  return {
    async createCheckout(request) {
      const form = new URLSearchParams({
        mode: "payment",
        success_url: options.successUrl,
        cancel_url: options.cancelUrl,
        client_reference_id: request.reference,
        "line_items[0][quantity]": "1",
        "line_items[0][price_data][currency]": request.currency,
        "line_items[0][price_data][unit_amount]": String(request.amount),
        "line_items[0][price_data][product_data][name]": request.description,
      });
      const res = await send("https://api.stripe.com/v1/checkout/sessions", {
        method: "POST",
        headers: { authorization: `Bearer ${options.secretKey}`, "content-type": "application/x-www-form-urlencoded" },
        body: form,
      });
      if (!res.ok) throw new Error(`Stripe refused the checkout (${res.status})`);
      const session = (await res.json()) as { id?: string; url?: string };
      if (!session.id || !session.url) throw new Error("Stripe sent no checkout id or URL");
      return { id: session.id, url: session.url };
    },
    async readWebhook(body, headers) {
      const parts = (headers.get("stripe-signature") ?? "").split(",").map((p) => p.trim().split("="));
      const t = Number(parts.find(([k]) => k === "t")?.[1]);
      const given = parts.filter(([k]) => k === "v1").map(([, v]) => v ?? "");
      const now = (options.now ?? Date.now)();
      if (!Number.isFinite(t) || Math.abs(now / 1000 - t) > (options.toleranceSeconds ?? 300) || !given.length) throw new Error("Invalid signature");
      const expected = await hmac(options.webhookSecret, `${t}.${body}`);
      if (!given.some((g) => same(expected, g))) throw new Error("Invalid signature");
      const event = JSON.parse(body) as {
        type?: string;
        data?: { object?: { id?: string; payment_status?: string; amount_total?: number; currency?: string; payment_intent?: unknown; amount_refunded?: number } };
      };
      const session = event.data?.object;
      if (!session?.id) return null;
      const paymentIntent = typeof session.payment_intent === "string" && session.payment_intent ? session.payment_intent : undefined;
      // A charge or a dispute: it names the payment intent, not the checkout.
      if (event.type === "charge.refunded" || event.type === "charge.dispute.created") {
        if (!paymentIntent || (event.type === "charge.refunded" && !((session.amount_refunded ?? 0) > 0))) return null;
        return { paymentIntent, status: "refunded" };
      }
      const status: PaymentStatus | null =
        event.type === "checkout.session.completed" ? (session.payment_status === "paid" ? "paid" : null)
        : event.type === "checkout.session.async_payment_succeeded" ? "paid"
        : event.type === "checkout.session.async_payment_failed" ? "failed"
        : event.type === "checkout.session.expired" ? "expired"
        : null;
      return status ? { id: session.id, status, amount: session.amount_total, currency: session.currency, ...(paymentIntent ? { paymentIntent } : {}) } : null;
    },
  };
}

const ID = /^[A-Za-z0-9_-]{8,200}$/;

const PaymentQuestionSchema = z.looseObject({
  amount: z.number().int().positive(),
  currency: z.string().regex(/^[A-Za-z]{3}$/, "A three-letter currency code, such as eur"),
  description: z.string().optional(),
});

/** What the browser needs from the server. */
export interface PaymentClient {
  createCheckout(question: CustomQuestion): Promise<{ id: string; url: string }>;
  status(id: string): Promise<PaymentStatus>;
}

/** A client for the handler mounted at `baseUrl` (such as `/api/payments`), asking for `surveyId`'s questions. */
export function paymentsClient(options: { baseUrl: string; surveyId: string; fetch?: typeof fetch }): PaymentClient {
  const send = options.fetch ?? fetch;
  const base = options.baseUrl.replace(/\/$/, "");
  return {
    async createCheckout(question) {
      const res = await send(`${base}/checkout`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ surveyId: options.surveyId, questionId: question.id }),
      });
      if (!res.ok) throw new Error(`Could not start the payment (${res.status})`);
      return (await res.json()) as { id: string; url: string };
    },
    async status(id) {
      const res = await send(`${base}/status/${encodeURIComponent(id)}`);
      if (!res.ok) throw new Error(`Could not read the payment (${res.status})`);
      return ((await res.json()) as { status: PaymentStatus }).status;
    },
  };
}

export interface PaymentLabels {
  pay: string;
  waiting: string;
  paid: string;
  failed: string;
  error: string;
  notSetUp: string;
  required: string;
}

const LABELS: PaymentLabels = {
  pay: "Pay",
  waiting: "Waiting for your payment. Finish it in the window that opened.",
  paid: "Paid. Thank you.",
  failed: "The payment did not go through. You can try again.",
  error: "The payment could not be started. Try again.",
  notSetUp: "Payments are not set up here.",
  required: "Pay to continue.",
};

export interface PaymentTypeOptions {
  /** How the browser reaches the server. Without it the question cannot take payments (the server side needs none). */
  client?: PaymentClient;
  labels?: Partial<PaymentLabels>;
  /** How often to ask whether the payment is confirmed, in milliseconds. Default 2000. */
  pollMs?: number;
  /** Give up waiting after this long, in milliseconds. Default 15 minutes. */
  timeoutMs?: number;
  /** Opens the provider's checkout. Default: a new window. */
  open?: (url: string) => void;
}

/**
 * The `x-payment` question: `{ "type": "x-payment", "amount": 1500, "currency": "eur", "description": "Ticket" }`
 * (the amount in cents). Register it in the browser with a `client`, and on the server (`createApp({ questionTypes })`)
 * without one.
 */
export function paymentQuestionType(options: PaymentTypeOptions = {}): QuestionTypeDefinition {
  const text = { ...LABELS, ...options.labels };
  return {
    type: PAYMENT_TYPE,
    label: "payment",
    schema: PaymentQuestionSchema,
    validate: (_q, value) => (typeof value === "string" && ID.test(value) ? null : text.required),
    // A time-out does not waive a required payment.
    requiredOnTimeout: true,
    render({ question, value, setValue, document, id, labelId }) {
      const box = document.createElement("div");
      box.className = "kv-payment";
      const price = amountText(question);
      const amount = document.createElement("p");
      amount.className = "kv-payment-amount";
      amount.textContent = [price, typeof question.description === "string" ? question.description : ""].filter(Boolean).join(" · ");
      const button = document.createElement("button");
      button.type = "button";
      button.id = id;
      button.className = "kv-payment-pay";
      button.setAttribute("aria-describedby", labelId);
      button.textContent = text.pay;
      const status = document.createElement("p");
      status.className = "kv-payment-status";
      status.setAttribute("role", "status");
      box.append(amount, button, status);

      const show = (paid: boolean, message = "") => {
        button.hidden = paid;
        button.disabled = !options.client;
        status.textContent = paid ? text.paid : message || (options.client ? "" : text.notSetUp);
      };
      show(typeof value === "string" && value !== "");

      const client = options.client;
      // Set when the view is taken away (the page moved on, the survey was destroyed): no more asking for the status.
      let stopped = false;
      let wake: (() => void) | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const wait = (ms: number) =>
        new Promise<void>((r) => {
          wake = r;
          timer = setTimeout(r, ms);
        });
      button.addEventListener("click", async () => {
        if (!client) return;
        button.disabled = true;
        status.textContent = text.waiting;
        try {
          const checkout = await client.createCheckout(question);
          if (stopped) return;
          (options.open ?? ((url) => void window.open(url, "_blank", "noopener")))(checkout.url);
          const until = Date.now() + (options.timeoutMs ?? 15 * 60_000);
          for (;;) {
            await wait(options.pollMs ?? 2000);
            if (stopped) return;
            const now = await client.status(checkout.id);
            if (stopped) return;
            if (now === "paid") {
              setValue(checkout.id);
              return show(true);
            }
            if (now !== "pending") return show(false, text.failed);
            if (Date.now() > until) return show(false, text.failed);
          }
        } catch {
          show(false, text.error);
        }
      });
      return {
        element: box,
        update: (v) => show(typeof v === "string" && v !== ""),
        destroy() {
          stopped = true;
          clearTimeout(timer);
          wake?.();
        },
      };
    },
    summarize: (_q, values) => ({ counts: [{ value: "paid", label: "Paid", count: values.length }] }),
    editorDefaults: { amount: 1000, currency: "eur", description: "" },
  };
}

function amountText(question: CustomQuestion): string {
  const { amount, currency } = question as { amount?: unknown; currency?: unknown };
  if (typeof amount !== "number" || typeof currency !== "string") return "";
  try {
    const format = new Intl.NumberFormat(undefined, { style: "currency", currency });
    return format.format(amount / 10 ** format.resolvedOptions().maximumFractionDigits!);
  } catch {
    return `${amount} ${currency}`;
  }
}

export interface PaymentsOptions {
  provider: PaymentProvider;
  /** Finds a survey by id: the server's repository, `(id) => repository.loadSurvey(id)`. */
  loadSurvey: (id: string) => Promise<Survey | null | undefined> | Survey | null | undefined;
  /** Default: `memoryPaymentStore()`. */
  store?: PaymentStore;
}

type Problem = { questionId: string; message: string };

/** Whether an earlier edit of the response being edited replaced `value` at `key`: it is that response's own still. */
type HeldBefore = (key: string, value: unknown) => boolean;

export interface Payments {
  /**
   * Answers `POST …/checkout`, `GET …/status/:id` and `POST …/webhook` (the path's last segments): mount it where the
   * provider and the browser can reach it. Rate limit `checkout`, since anyone can ask for one.
   */
  handle(request: Request): Promise<Response>;
  /**
   * For `createApp({ verifyAnswers })`: refuses an answer whose payment was not confirmed, or was used already. A
   * payment is used up (`commit`) only when the whole response is accepted and about to be stored, and given back
   * (`release`, with the store's `release`) when it can't be stored. When a completed response is edited, `stored`
   * holds its answers now: a question that holds the same payment as there keeps it, not checked or used up again, and
   * never given back. Any other payment, also one moved to another question or item, is checked as usual.
   * Payments inside the items of repeating panels are checked too: a problem's `questionId` is then the item's key,
   * `panel.0.question` (`outer.1.inner.0.question` deeper), as in the answers' validation.
   * `heldBefore` lets an edit switch back to a payment the response used for that question before: it must still be
   * paid and match the question, but is not used up again. `claims` names the question types `commit` uses up, so the
   * server keeps what an edit replaces.
   */
  verifier: {
    verify(survey: Survey, answers: Answers, stored?: Answers, heldBefore?: HeldBefore): Promise<Problem[]>;
    commit(survey: Survey, answers: Answers, stored?: Answers, heldBefore?: HeldBefore): Promise<Problem[]>;
    release(survey: Survey, answers: Answers, stored?: Answers, heldBefore?: HeldBefore): Promise<void>;
    claims: string[];
  };
  store: PaymentStore;
}

const json = (body: unknown, status = 200) => Response.json(body, { status });

let warned = false;
/** These packages have no Node types, and their question type also runs in the browser, where there is no `process`. */
const inProduction = () => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV === "production";

export function createPayments(options: PaymentsOptions): Payments {
  if (!options.store && !warned && inProduction()) {
    warned = true;
    console.warn("[kvesto] payments are kept in memory and forgotten at a restart: give createPayments a durable `store` (the repository of @kvesto/server has one: `repository.payments`)");
  }
  const store = options.store ?? memoryPaymentStore();

  async function checkout(request: Request): Promise<Response> {
    const body = (await request.json().catch(() => null)) as { surveyId?: unknown; questionId?: unknown } | null;
    if (typeof body?.surveyId !== "string" || typeof body.questionId !== "string") return json({ error: "Send surveyId and questionId" }, 400);
    const survey = await options.loadSurvey(body.surveyId);
    let question: CustomQuestion | undefined;
    if (survey) walkElements(survey, (el) => void (el.id === body.questionId && el.type === PAYMENT_TYPE && (question = el as CustomQuestion)));
    const parsed = question && PaymentQuestionSchema.safeParse(question);
    if (!survey || !question || !parsed?.success) return json({ error: "No such payment question" }, 404);
    const currency = parsed.data.currency.toLowerCase();
    const description = parsed.data.description || (typeof question.title === "string" ? question.title : "Payment");
    let created: { id: string; url: string };
    try {
      created = await options.provider.createCheckout({ amount: parsed.data.amount, currency, description, reference: `${survey.id}/${question.id}` });
    } catch (e) {
      console.error("[kvesto] payment checkout failed", e);
      return json({ error: "The payment provider could not start the payment" }, 502);
    }
    await store.create({ id: created.id, surveyId: survey.id, questionId: question.id, amount: parsed.data.amount, currency, status: "pending", claimed: false, createdAt: new Date().toISOString() });
    return json(created);
  }

  async function webhook(request: Request): Promise<Response> {
    const body = await request.text();
    let event: PaymentEvent | null;
    try {
      event = await options.provider.readWebhook(body, request.headers);
    } catch {
      return json({ error: "Invalid signature" }, 400);
    }
    const payment =
      !event ? undefined
      : event.id ? await store.get(event.id)
      : event.paymentIntent ? await store.getByPaymentIntent?.(event.paymentIntent)
      : undefined;
    if (!event || !payment) return json({ received: true }); // not ours: acknowledged, so the provider stops retrying
    // What was charged must be what the server asked for.
    const matches = (event.amount === undefined || event.amount === payment.amount) && (event.currency === undefined || event.currency.toLowerCase() === payment.currency);
    const allowed = event.status === "refunded" ? payment.status === "paid" : payment.status === "pending" && (event.status !== "paid" || matches);
    // A refunded payment that a response used stays with that response: only its status says it was refunded.
    if (allowed) await store.setStatus(payment.id, event.status, event.paymentIntent);
    return json({ received: true });
  }

  async function status(id: string): Promise<Response> {
    const payment = await store.get(id);
    return payment ? json({ status: payment.status }) : json({ error: "No such payment" }, 404);
  }

  return {
    store,
    async handle(request) {
      const path = new URL(request.url).pathname.replace(/\/$/, "");
      if (request.method === "POST" && path.endsWith("/checkout")) return checkout(request);
      if (request.method === "POST" && path.endsWith("/webhook")) return webhook(request);
      const read = /\/status\/([^/]+)$/.exec(path);
      if (request.method === "GET" && read) {
        let id: string;
        try {
          id = decodeURIComponent(read[1]!);
        } catch {
          return json({ error: "Bad payment id" }, 400);
        }
        return status(id);
      }
      return json({ error: "Not found" }, 404);
    },
    verifier: {
      claims: [PAYMENT_TYPE],
      async verify(survey, answers, stored, heldBefore) {
        const problems: Problem[] = [];
        const seen = new Set<string>();
        for (const { question: q, key, value } of freshAnswers(survey, answers, PAYMENT_TYPE, stored)) {
          const payment = typeof value === "string" ? await store.get(value) : undefined;
          const { amount, currency } = q as { amount?: number; currency?: string };
          const fail = (message: string) => problems.push({ questionId: key, message });
          if (!payment || payment.surveyId !== survey.id || payment.questionId !== q.id) fail("This payment is not for this question.");
          else if (payment.amount !== amount || payment.currency !== String(currency).toLowerCase()) fail("This payment is not for the price the question asks.");
          else if (payment.status !== "paid") fail(payment.status === "pending" ? "The payment has not been confirmed yet." : "The payment was not completed.");
          else if ((payment.claimed && !heldBefore?.(key, value)) || seen.has(payment.id)) fail("This payment was already used.");
          if (payment) seen.add(payment.id);
        }
        return problems;
      },
      // The claim is atomic, so of two responses sent with one payment at once, only one gets it. When one payment of
      // the response can't be claimed (also one it holds twice), those it claimed are given back.
      async commit(survey, answers, stored, heldBefore) {
        const claimed: string[] = [];
        for (const { key, value } of freshAnswers(survey, answers, PAYMENT_TYPE, stored)) {
          const id = String(value);
          // Used up by this response already: not claimed again, nor added to what a failure gives back.
          if (!claimed.includes(id) && heldBefore?.(key, value) && (await store.get(id))?.status === "paid") continue;
          if (!claimed.includes(id) && (await store.claim(id))) {
            claimed.push(id);
            continue;
          }
          for (const c of claimed) await store.release?.(c);
          const payment = await store.get(id);
          return [{ questionId: key, message: payment && payment.status !== "paid" ? "The payment was not completed." : "This payment was already used." }];
        }
        return [];
      },
      async release(survey, answers, stored, heldBefore) {
        const taken = freshAnswers(survey, answers, PAYMENT_TYPE, stored).filter((a) => !heldBefore?.(a.key, a.value));
        const ids = new Set(taken.map((a) => String(a.value)));
        for (const id of ids) await store.release?.(id);
      },
    },
  };
}
