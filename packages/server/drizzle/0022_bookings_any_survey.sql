PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_bookings` (
	`booking_id` text PRIMARY KEY NOT NULL,
	`survey_id` text NOT NULL,
	`claimed_at` text NOT NULL
);
--> statement-breakpoint
-- M93: a booking is used once across all surveys. A booking that several surveys used stays with the first claim.
INSERT INTO `__new_bookings`("booking_id", "survey_id", "claimed_at") SELECT b."booking_id", b."survey_id", b."claimed_at" FROM `bookings` b WHERE NOT EXISTS (SELECT 1 FROM `bookings` o WHERE o."booking_id" = b."booking_id" AND (o."claimed_at" < b."claimed_at" OR (o."claimed_at" = b."claimed_at" AND o."survey_id" < b."survey_id")));--> statement-breakpoint
DROP TABLE `bookings`;--> statement-breakpoint
ALTER TABLE `__new_bookings` RENAME TO `bookings`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
ALTER TABLE `payments` ADD `payment_intent` text;--> statement-breakpoint
CREATE INDEX `payments_payment_intent_idx` ON `payments` (`payment_intent`);
