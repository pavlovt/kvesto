/** The kept setting and the durable payment and booking stores (M90), on Postgres and MySQL. See `../stores.ts`. */
import { and, eq } from "drizzle-orm";
import { storedPayment, type DurableStores } from "../stores.js";
import type { PgDb } from "../pg/db.js";
import type { Dialect, PgTables } from "./dialect.js";

export function sharedDurableStores(db: PgDb, t: PgTables, d: Dialect): DurableStores {
  const { bookings, payments, settings } = t;
  return {
    async setting(key, initial) {
      await d.insertIgnore(db, settings, { key, value: initial });
      return (await db.select().from(settings).where(eq(settings.key, key)))[0]!.value;
    },
    payments: {
      async create(payment) {
        await db.insert(payments).values(payment);
      },
      async get(id) {
        return storedPayment((await db.select().from(payments).where(eq(payments.id, id)))[0]);
      },
      async setStatus(id, status, paymentIntent) {
        await db.update(payments).set(paymentIntent ? { status, paymentIntent } : { status }).where(eq(payments.id, id));
      },
      async getByPaymentIntent(paymentIntent) {
        return storedPayment((await db.select().from(payments).where(eq(payments.paymentIntent, paymentIntent)).limit(1))[0]);
      },
      async claim(id) {
        const where = and(eq(payments.id, id), eq(payments.status, "paid"), eq(payments.claimed, false));
        return (await d.changed(db.update(payments).set({ claimed: true }).where(where), payments.id)) > 0;
      },
      async release(id) {
        await db.update(payments).set({ claimed: false }).where(eq(payments.id, id));
      },
    },
    bookings: {
      async claim(surveyId, bookingId) {
        const row = { surveyId, bookingId, claimedAt: new Date().toISOString() };
        return (await d.insertIgnore(db, bookings, row, bookings.bookingId)) > 0;
      },
      async release(surveyId, bookingId) {
        // The booking is the key; the survey too, so a survey never gives back another one's booking.
        await db.delete(bookings).where(and(eq(bookings.surveyId, surveyId), eq(bookings.bookingId, bookingId)));
      },
    },
  };
}
