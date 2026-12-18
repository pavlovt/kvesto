/** The kept setting and the durable payment and booking stores (M90), on MySQL. See `../stores.ts`. */
import { and, eq } from "drizzle-orm";
import type { DurableStores, StoredPayment } from "../stores.js";
import { affected, type MysqlDb } from "./db.js";
import { bookings, payments, settings } from "./schema.js";

export function durableStores(db: MysqlDb): DurableStores {
  return {
    async setting(key, initial) {
      await db.insert(settings).ignore().values({ key, value: initial });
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
        return affected(await db.update(payments).set({ claimed: true }).where(where)) > 0;
      },
      async release(id) {
        await db.update(payments).set({ claimed: false }).where(eq(payments.id, id));
      },
    },
    bookings: {
      async claim(surveyId, bookingId) {
        const row = { surveyId, bookingId, claimedAt: new Date().toISOString() };
        // `insert ignore` leaves a booking that is there already as it is, and counts no row for it.
        return affected(await db.insert(bookings).ignore().values(row)) > 0;
      },
      async release(surveyId, bookingId) {
        await db.delete(bookings).where(and(eq(bookings.surveyId, surveyId), eq(bookings.bookingId, bookingId)));
      },
    },
  };
}
