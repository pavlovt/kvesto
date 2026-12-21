-- M93: a booking is used once across all surveys. A booking that several surveys used stays with the first claim.
DELETE b FROM `bookings` b JOIN `bookings` o ON o.`booking_id` = b.`booking_id` AND (o.`claimed_at` < b.`claimed_at` OR (o.`claimed_at` = b.`claimed_at` AND o.`survey_id` < b.`survey_id`));--> statement-breakpoint
-- One statement, so the table is never without a primary key (sql_require_primary_key).
ALTER TABLE `bookings` DROP PRIMARY KEY, ADD PRIMARY KEY(`booking_id`);--> statement-breakpoint
ALTER TABLE `payments` ADD `payment_intent` varchar(255);--> statement-breakpoint
CREATE INDEX `payments_payment_intent_idx` ON `payments` (`payment_intent`);
