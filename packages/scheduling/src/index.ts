/**
 * A booking question (M53). It embeds a provider's booking widget (Calendly is built in) and stores the booking's id as
 * the answer. The browser only reports what the widget says, so the server checks the booking with the provider before
 * it accepts a completed response, and lets one booking belong to one response.
 */
import { z, type Answers, type CustomQuestion, type QuestionTypeDefinition, type Survey } from "@kvesto/core";
import { freshAnswers } from "./answered.js";

/** The type name a booking question uses in survey JSON. */
export const BOOKING_TYPE = "x-booking";

export interface BookingProvider {
  name: string;
  /** Hosts the widget may be on: a question's `url` must be https on one of them (or a subdomain). */
  hosts: string[];
  /**
   * @deprecated Not used: the browser takes messages only from the origin of the question's own widget (its
   * `embedUrl`, which must be https on one of `hosts`).
   */
  origin?: string;
  /** The widget's address for a question's `url`; `host` is the page's own host, which some providers want. */
  embedUrl(url: string, host: string): string;
  /** The booking's id when a widget message says a booking was made, or null for any other message. */
  read(message: unknown): string | null;
  /**
   * Server side: does this booking exist, still stand, and fit `question`? Without it a booking id can only be checked
   * for being used once, and a made-up one passes.
   */
  verify?(id: string, question: CustomQuestion): Promise<boolean>;
}

export interface CalendlyOptions {
  /**
   * A personal access token or OAuth token that can read the account's events. Needed on the server only: without it
   * the server refuses every booking (see `trustUnverifiedBookings`).
   */
  token?: string;
  /**
   * Unsafe: without a `token`, accept any well-formed booking id unchecked, so a made-up one passes and only reuse is
   * stopped. For development, or when bookings don't matter. Default false.
   */
  trustUnverifiedBookings?: boolean;
  /**
   * Only bookings of these event types count (their `https://api.calendly.com/event_types/…` URIs). Default: any. A
   * question can name its own with `eventType`, which must then match as well.
   */
  eventTypes?: string[];
  fetch?: typeof fetch;
  /** The time now, in milliseconds: a booking whose meeting has ended is refused. Default `Date.now`. */
  now?: () => number;
}

const UUID = /^[A-Za-z0-9_-]{8,100}$/;
/** A Calendly event type's API URI, as a question's `eventType` names it. */
const EVENT_TYPE = /^https:\/\/api\.calendly\.com\/event_types\/[A-Za-z0-9_-]{1,100}$/;

/** Calendly's inline widget. In the browser `calendly()` is enough; on the server give it a `token` so bookings are checked. */
export function calendly(options: CalendlyOptions = {}): BookingProvider {
  return {
    name: "calendly",
    hosts: ["calendly.com"],
    embedUrl(url, host) {
      const u = new URL(url);
      u.searchParams.set("embed_domain", host);
      u.searchParams.set("embed_type", "Inline");
      return u.toString();
    },
    read(message) {
      const m = message as { event?: unknown; payload?: { event?: { uri?: unknown } } } | null;
      if (m?.event !== "calendly.event_scheduled" || typeof m.payload?.event?.uri !== "string") return null;
      const id = m.payload.event.uri.split("/").pop() ?? "";
      return UUID.test(id) ? id : null;
    },
    async verify(id, question) {
      // Fail closed: without a token nothing proves the booking exists.
      if (!options.token) return options.trustUnverifiedBookings === true;
      const res = await (options.fetch ?? fetch)(`https://api.calendly.com/scheduled_events/${encodeURIComponent(id)}`, { headers: { authorization: `Bearer ${options.token}` } });
      if (!res.ok) return false;
      const event = ((await res.json()) as { resource?: { status?: string; event_type?: string; end_time?: string } }).resource;
      if (event?.status !== "active") return false;
      // Calendly keeps a meeting that took place `active`: only its end says it is over, and one that has ended books
      // nothing (an end that can't be read counts as ended).
      // Calendly gives microseconds, which `Date.parse` need not read: milliseconds are enough.
      const end = Date.parse((event.end_time ?? "").replace(/(\.\d{3})\d+/, "$1"));
      if (!(end > (options.now ?? Date.now)())) return false;
      const type = event.event_type ?? "";
      const wanted = typeof question?.eventType === "string" ? question.eventType : undefined;
      return (!options.eventTypes || options.eventTypes.includes(type)) && (wanted === undefined || wanted === type);
    },
  };
}

const hostOk = (url: string, hosts: string[]) => {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && hosts.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
  } catch {
    return false;
  }
};

export interface BookingLabels {
  booked: string;
  notBooked: string;
  required: string;
}

export interface BookingTypeOptions {
  provider: BookingProvider;
  labels?: Partial<BookingLabels>;
}

const LABELS: BookingLabels = { booked: "Booked. See you then.", notBooked: "Pick a time above to book.", required: "Book a time to continue." };

/**
 * The `x-booking` question: `{ "type": "x-booking", "url": "https://calendly.com/you/30min", "height": 700 }`. Register it
 * in the browser and on the server (`createApp({ questionTypes })`) with the same provider. With `"eventType":
 * "https://api.calendly.com/event_types/…"` (the URI of the event type behind `url`) the server takes only a booking
 * of that event type; without it, a booking of any event type the account (and `eventTypes`) allows.
 */
export function bookingQuestionType(options: BookingTypeOptions): QuestionTypeDefinition {
  const { provider } = options;
  const text = { ...LABELS, ...options.labels };
  return {
    type: BOOKING_TYPE,
    label: "booking",
    schema: z.looseObject({
      url: z.string().refine((u) => hostOk(u, provider.hosts), `A https address on ${provider.hosts.join(" or ")}`),
      height: z.number().int().min(200).max(2000).optional(),
      eventType: z.string().regex(EVENT_TYPE, "A Calendly event type URI, https://api.calendly.com/event_types/…").optional(),
    }),
    validate: (_q, value) => (typeof value === "string" && UUID.test(value) ? null : text.required),
    // A time-out does not waive a required booking.
    requiredOnTimeout: true,
    render({ question, value, setValue, document, id, labelId }) {
      const box = document.createElement("div");
      box.className = "kv-booking";
      const frame = document.createElement("iframe");
      frame.id = id;
      frame.className = "kv-booking-frame";
      frame.title = typeof question.title === "string" ? question.title : "Booking";
      frame.setAttribute("aria-labelledby", labelId);
      frame.loading = "lazy";
      frame.style.cssText = `width:100%;height:${typeof question.height === "number" ? question.height : 700}px;border:0`;
      const url = String(question.url ?? "");
      const src = hostOk(url, provider.hosts) ? provider.embedUrl(url, document.location?.host || "localhost") : "";
      // Messages count only from the widget's own origin (a subdomain such as team.calendly.com included).
      const origin = hostOk(src, provider.hosts) ? new URL(src).origin : undefined;
      if (origin) frame.src = src;
      const status = document.createElement("p");
      status.className = "kv-booking-status";
      status.setAttribute("role", "status");
      box.append(frame, status);

      const show = (v: unknown) => void (status.textContent = typeof v === "string" && v ? text.booked : text.notBooked);
      show(value);
      const view = document.defaultView;
      const listen = (e: MessageEvent) => {
        // The page moved on and this question was drawn again: stop listening for the old one.
        if (!frame.isConnected && frame.contentWindow === null) return void view?.removeEventListener("message", listen);
        if (!origin || e.origin !== origin || e.source !== frame.contentWindow) return;
        const booking = provider.read(e.data);
        if (!booking) return;
        setValue(booking);
        show(booking);
      };
      view?.addEventListener("message", listen);
      return { element: box, update: show, destroy: () => view?.removeEventListener("message", listen) };
    },
    summarize: (_q, values) => ({ counts: [{ value: "booked", label: "Booked", count: values.length }] }),
    editorDefaults: { url: `https://${provider.hosts[0]}/`, height: 700 },
  };
}

/** Where bookings already used are kept. Use a durable one in production. */
export interface BookingStore {
  /**
   * True for the first caller only, and atomic. A booking is used once across all surveys (M93): `surveyId` says which
   * survey used it, and a second claim from any survey is false.
   */
  claim(surveyId: string, bookingId: string): boolean | Promise<boolean>;
  /**
   * Gives a claimed booking back, when the response that claimed it could not be stored: only when `surveyId` is the
   * survey that claimed it. Optional, but without it such a booking stays used.
   */
  release?(surveyId: string, bookingId: string): void | Promise<void>;
}

/** A store in memory: for tests and development, since it forgets everything on restart. */
export function memoryBookingStore(): BookingStore {
  /** Booking id → the survey that used it. */
  const used = new Map<string, string>();
  return {
    claim(surveyId, bookingId) {
      if (used.has(bookingId)) return false;
      used.set(bookingId, surveyId);
      return true;
    },
    release: (surveyId, bookingId) => void (used.get(bookingId) === surveyId && used.delete(bookingId)),
  };
}

type Problem = { questionId: string; message: string };
/** Whether an earlier edit of the response being edited replaced `value` at `key`: it is that response's own still. */
type HeldBefore = (key: string, value: unknown) => boolean;

let warned = false;
/** These packages have no Node types, and their question type also runs in the browser, where there is no `process`. */
const inProduction = () => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV === "production";

/**
 * For `createApp({ verifyAnswers })`: asks the provider whether each booking exists, and lets a booking belong to one
 * response only, of any survey (it is used up when the whole response is accepted and about to be stored, and given back when it
 * can't be stored). When a completed response is edited, `stored` holds its answers now: a question that holds the
 * same booking as there keeps it, not checked or used up again, and never given back. Any other booking, also one moved
 * to another question or item, is checked as usual. Bookings inside the items of repeating panels are checked too: a
 * problem's `questionId` is then the item's key, `panel.0.question` (`outer.1.inner.0.question` deeper).
 * `heldBefore` lets an edit switch back to a booking the response used for that question before: the provider is asked
 * again, but it is not used up again. `claims` names the question types `commit` uses up, so the server keeps what an
 * edit replaces.
 */
export function bookingVerifier(options: { provider: BookingProvider; store?: BookingStore }) {
  if (!options.store && !warned && inProduction()) {
    warned = true;
    console.warn("[kvesto] used bookings are kept in memory and forgotten at a restart: give bookingVerifier a durable `store` (the repository of @kvesto/server has one: `repository.bookings`)");
  }
  const store = options.store ?? memoryBookingStore();
  return {
    claims: [BOOKING_TYPE],
    async verify(survey: Survey, answers: Answers, stored?: Answers): Promise<Problem[]> {
      const problems: Problem[] = [];
      const seen = new Set<string>();
      for (const { question: q, key, value } of freshAnswers(survey, answers, BOOKING_TYPE, stored)) {
        let ok = typeof value === "string" && UUID.test(value);
        if (ok && seen.has(value as string)) {
          problems.push({ questionId: key, message: "This booking was already used." });
          continue;
        }
        if (ok) seen.add(value as string);
        try {
          ok = ok && (!options.provider.verify || (await options.provider.verify(value as string, q)));
        } catch {
          ok = false;
        }
        if (!ok) problems.push({ questionId: key, message: "This booking could not be found." });
      }
      return problems;
    },
    /** Uses up the response's new bookings; when one was used already (also by the response itself), gives back those it took. */
    async commit(survey: Survey, answers: Answers, stored?: Answers, heldBefore?: HeldBefore): Promise<Problem[]> {
      const claimed: string[] = [];
      for (const { key, value } of freshAnswers(survey, answers, BOOKING_TYPE, stored)) {
        const id = String(value);
        // Used up by this response already: not claimed again, nor added to what a failure gives back.
        if (!claimed.includes(id) && heldBefore?.(key, value)) continue;
        if (claimed.includes(id) || !(await store.claim(survey.id, id))) {
          for (const c of claimed) await store.release?.(survey.id, c);
          return [{ questionId: key, message: "This booking was already used." }];
        }
        claimed.push(id);
      }
      return [];
    },
    /** Gives the response's new bookings back, when it could not be stored. */
    async release(survey: Survey, answers: Answers, stored?: Answers, heldBefore?: HeldBefore): Promise<void> {
      const taken = freshAnswers(survey, answers, BOOKING_TYPE, stored).filter((a) => !heldBefore?.(a.key, a.value));
      const ids = new Set(taken.map((a) => String(a.value)));
      for (const id of ids) await store.release?.(survey.id, id);
    },
  };
}
