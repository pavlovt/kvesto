/**
 * A booking question (M53). It embeds a provider's booking widget (Calendly is built in) and stores the booking's id as
 * the answer. The browser only reports what the widget says, so the server checks the booking with the provider before
 * it accepts a completed response, and lets one booking belong to one response.
 */
import { walkElements, z, type Answers, type CustomQuestion, type QuestionTypeDefinition, type Survey } from "@kvesto/core";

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
   * Server side: does this booking exist and still stand? Without it a booking id can only be checked for being used
   * once, and a made-up one passes.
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
  /** Only bookings of these event types count (their `https://api.calendly.com/event_types/…` URIs). Default: any. */
  eventTypes?: string[];
  fetch?: typeof fetch;
}

const UUID = /^[A-Za-z0-9_-]{8,100}$/;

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
    async verify(id) {
      // Fail closed: without a token nothing proves the booking exists.
      if (!options.token) return options.trustUnverifiedBookings === true;
      const res = await (options.fetch ?? fetch)(`https://api.calendly.com/scheduled_events/${encodeURIComponent(id)}`, { headers: { authorization: `Bearer ${options.token}` } });
      if (!res.ok) return false;
      const event = ((await res.json()) as { resource?: { status?: string; event_type?: string } }).resource;
      return event?.status === "active" && (!options.eventTypes || options.eventTypes.includes(event.event_type ?? ""));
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
 * in the browser and on the server (`createApp({ questionTypes })`) with the same provider.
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
    }),
    validate: (_q, value) => (typeof value === "string" && UUID.test(value) ? null : text.required),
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
      return { element: box, update: show };
    },
    summarize: (_q, values) => ({ counts: [{ value: "booked", label: "Booked", count: values.length }] }),
    editorDefaults: { url: `https://${provider.hosts[0]}/`, height: 700 },
  };
}

/** Where bookings already used are kept. Use a durable one in production. */
export interface BookingStore {
  /** True for the first caller only, and atomic. */
  claim(surveyId: string, bookingId: string): boolean | Promise<boolean>;
  /**
   * Gives a claimed booking back, when the response that claimed it could not be stored. Optional, but without it
   * such a booking stays used.
   */
  release?(surveyId: string, bookingId: string): void | Promise<void>;
}

/** A store in memory: for tests and development, since it forgets everything on restart. */
export function memoryBookingStore(): BookingStore {
  const used = new Set<string>();
  return {
    claim(surveyId, bookingId) {
      const key = `${surveyId}\n${bookingId}`;
      if (used.has(key)) return false;
      used.add(key);
      return true;
    },
    release: (surveyId, bookingId) => void used.delete(`${surveyId}\n${bookingId}`),
  };
}

type Problem = { questionId: string; message: string };

let warned = false;
/** These packages have no Node types, and their question type also runs in the browser, where there is no `process`. */
const inProduction = () => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV === "production";

/**
 * For `createApp({ verifyAnswers })`: asks the provider whether each booking exists, and lets a booking belong to one
 * response only (it is used up when the whole response is accepted and about to be stored, and given back when it
 * can't be stored). When a completed response is edited, `stored` holds its answers now: a question that holds the
 * same booking as there keeps it, not checked or used up again, and never given back. Any other booking, also one moved
 * to another question, is checked as usual.
 */
export function bookingVerifier(options: { provider: BookingProvider; store?: BookingStore }) {
  if (!options.store && !warned && inProduction()) {
    warned = true;
    console.warn("[kvesto] used bookings are kept in memory and forgotten at a restart: give bookingVerifier a durable `store` (the repository of @kvesto/server has one: `repository.bookings`)");
  }
  const store = options.store ?? memoryBookingStore();
  const booked = (survey: Survey, answers: Answers) => {
    const found: CustomQuestion[] = [];
    walkElements(survey, (el) => void (el.type === BOOKING_TYPE && answers[el.id] != null && found.push(el as CustomQuestion)));
    return found;
  };
  /**
   * The booking questions whose booking is new: all but those that hold the same booking as in the stored response. A
   * booking moved to, or copied into, another question is new there, so it gets every check.
   */
  const fresh = (survey: Survey, answers: Answers, stored?: Answers) =>
    booked(survey, answers).filter((q) => stored?.[q.id] == null || String(stored[q.id]) !== String(answers[q.id]));
  return {
    async verify(survey: Survey, answers: Answers, stored?: Answers): Promise<Problem[]> {
      const problems: Problem[] = [];
      for (const q of fresh(survey, answers, stored)) {
        const id = answers[q.id];
        let ok = typeof id === "string" && UUID.test(id);
        try {
          ok = ok && (!options.provider.verify || (await options.provider.verify(id as string, q)));
        } catch {
          ok = false;
        }
        if (!ok) problems.push({ questionId: q.id, message: "This booking could not be found." });
      }
      return problems;
    },
    /** Uses up the response's new bookings; when one was used already, gives back those it took. */
    async commit(survey: Survey, answers: Answers, stored?: Answers): Promise<Problem[]> {
      const claimed: string[] = [];
      for (const q of fresh(survey, answers, stored)) {
        const id = String(answers[q.id]);
        if (!(await store.claim(survey.id, id))) {
          for (const c of claimed) await store.release?.(survey.id, c);
          return [{ questionId: q.id, message: "This booking was already used." }];
        }
        claimed.push(id);
      }
      return [];
    },
    /** Gives the response's new bookings back, when it could not be stored. */
    async release(survey: Survey, answers: Answers, stored?: Answers): Promise<void> {
      for (const q of fresh(survey, answers, stored)) await store.release?.(survey.id, String(answers[q.id]));
    },
  };
}
