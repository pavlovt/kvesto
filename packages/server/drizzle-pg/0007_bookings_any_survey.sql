-- M93: a booking is used once across all surveys. A booking that several surveys used stays with the first claim.
DELETE FROM "bookings" b USING "bookings" o WHERE o."booking_id" = b."booking_id" AND (o."claimed_at" < b."claimed_at" OR (o."claimed_at" = b."claimed_at" AND o."survey_id" < b."survey_id"));--> statement-breakpoint
ALTER TABLE "bookings" DROP CONSTRAINT "bookings_survey_id_booking_id_pk";--> statement-breakpoint
ALTER TABLE "bookings" ADD PRIMARY KEY ("booking_id");--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "payment_intent" text;--> statement-breakpoint
CREATE INDEX "payments_payment_intent_idx" ON "payments" USING btree ("payment_intent");
