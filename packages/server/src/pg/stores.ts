/** The kept setting and the durable payment and booking stores (M90), on Postgres. See `../stores.ts`. */
import { and, eq } from "drizzle-orm";
import type { DurableStores, StoredPayment } from "../stores.js";
import type { PgDb } from "./db.js";
import { bookings, payments, settings } from "./schema.js";

export function durableStores(db: PgDb): DurableStores {
  return {
    async setting(key, initial) {
      await db.insert(settings).values({ key, value: initial }).onConflictDoNothing();
      return (await db.select().from(settings).where(eq(settings.key, key)))[0]!.value;
    },
    payments: {
      async create(payment) {
        await db.insert(payments).values(payment);
      },
      async get(id) {
        return (await db.select().from(payments).where(eq(payments.id, id)))[0] as StoredPayment | undefined;
      },
      async setStatus(id, status) {
        await db.update(payments).set({ status }).where(eq(payments.id, id));
      },
      async claim(id) {
        const where = and(eq(payments.id, id), eq(payments.status, "paid"), eq(payments.claimed, false));
        return (await db.update(payments).set({ claimed: true }).where(where).returning({ id: payments.id })).length > 0;
      },
      async release(id) {
        await db.update(payments).set({ claimed: false }).where(eq(payments.id, id));
      },
    },
    bookings: {
      async claim(surveyId, bookingId) {
        const row = { surveyId, bookingId, claimedAt: new Date().toISOString() };
        return (await db.insert(bookings).values(row).onConflictDoNothing().returning({ id: bookings.bookingId })).length > 0;
      },
      async release(surveyId, bookingId) {
        await db.delete(bookings).where(and(eq(bookings.surveyId, surveyId), eq(bookings.bookingId, bookingId)));
      },
    },
  };
}
