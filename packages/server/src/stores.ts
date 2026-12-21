/**
 * What the server keeps for itself and for the add-on packages (M90): a setting (the secret it made when none was
 * given), and durable stores for `@kvesto/payments` and `@kvesto/scheduling`, so a restart forgets neither a payment
 * nor a booking that a response has used. `repo.payments` and `repo.bookings` fit those packages' `store` option.
 */
import { and, eq } from "drizzle-orm";
import type { KvestoDb } from "./db/sqlite.js";
import { bookings, payments, settings } from "./db/schema.js";

/** The same shape as `Payment` of `@kvesto/payments`. */
export interface StoredPayment {
  id: string;
  surveyId: string;
  questionId: string;
  amount: number;
  currency: string;
  status: "pending" | "paid" | "failed" | "expired" | "refunded";
  claimed: boolean;
  createdAt: string;
  /** The provider's payment behind the checkout (Stripe's payment intent), once the provider named it (M93). */
  paymentIntent?: string;
}

export interface DurableStores {
  /** The kept value of a setting. With none kept yet, `initial` is kept and returned: the first caller's wins. */
  setting(key: string, initial: string): Promise<string>;
  /** For `createPayments({ store })`. */
  payments: {
    create(payment: StoredPayment): Promise<void>;
    get(id: string): Promise<StoredPayment | undefined>;
    /** Sets the status, and the payment intent when one is given (without one, the kept one stays). */
    setStatus(id: string, status: StoredPayment["status"], paymentIntent?: string): Promise<void>;
    /** The payment whose provider payment is this one (a refund or a dispute names only that). */
    getByPaymentIntent(paymentIntent: string): Promise<StoredPayment | undefined>;
    /** True for the first caller only, and only while the payment is `paid`. */
    claim(id: string): Promise<boolean>;
    release(id: string): Promise<void>;
  };
  /** For `bookingVerifier({ store })`. */
  bookings: {
    /** True for the first caller only, whatever the survey (M93): a booking answers one response of one survey. */
    claim(surveyId: string, bookingId: string): Promise<boolean>;
    /** Gives the booking back, when `surveyId` is the survey that claimed it. */
    release(surveyId: string, bookingId: string): Promise<void>;
  };
}

/** A kept row as a `StoredPayment`: no `paymentIntent` while there is none. */
export function storedPayment(row: (Omit<StoredPayment, "status" | "paymentIntent"> & { status: string; paymentIntent: string | null }) | undefined): StoredPayment | undefined {
  if (!row) return undefined;
  const { paymentIntent, ...rest } = row;
  return { ...(rest as Omit<StoredPayment, "paymentIntent">), ...(paymentIntent ? { paymentIntent } : {}) };
}

export function durableStores(db: KvestoDb): DurableStores {
  return {
    async setting(key, initial) {
      db.insert(settings).values({ key, value: initial }).onConflictDoNothing().run();
      return db.select().from(settings).where(eq(settings.key, key)).get()!.value;
    },
    payments: {
      async create(payment) {
        db.insert(payments).values(payment).run();
      },
      async get(id) {
        return storedPayment(db.select().from(payments).where(eq(payments.id, id)).get());
      },
      async setStatus(id, status, paymentIntent) {
        db.update(payments).set(paymentIntent ? { status, paymentIntent } : { status }).where(eq(payments.id, id)).run();
      },
      async getByPaymentIntent(paymentIntent) {
        return storedPayment(db.select().from(payments).where(eq(payments.paymentIntent, paymentIntent)).get());
      },
      async claim(id) {
        const where = and(eq(payments.id, id), eq(payments.status, "paid"), eq(payments.claimed, false));
        return db.update(payments).set({ claimed: true }).where(where).run().changes > 0;
      },
      async release(id) {
        db.update(payments).set({ claimed: false }).where(eq(payments.id, id)).run();
      },
    },
    bookings: {
      async claim(surveyId, bookingId) {
        return db.insert(bookings).values({ surveyId, bookingId, claimedAt: new Date().toISOString() }).onConflictDoNothing().run().changes > 0;
      },
      async release(surveyId, bookingId) {
        // The booking is the key; the survey too, so a survey never gives back another one's booking.
        db.delete(bookings).where(and(eq(bookings.surveyId, surveyId), eq(bookings.bookingId, bookingId))).run();
      },
    },
  };
}
