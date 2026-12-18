CREATE TABLE `bookings` (
	`survey_id` varchar(255) NOT NULL,
	`booking_id` varchar(255) NOT NULL,
	`claimed_at` varchar(40) NOT NULL,
	CONSTRAINT `bookings_survey_id_booking_id_pk` PRIMARY KEY(`survey_id`,`booking_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `payments` (
	`id` varchar(255) NOT NULL,
	`survey_id` varchar(255) NOT NULL,
	`question_id` varchar(255) NOT NULL,
	`amount` bigint NOT NULL,
	`currency` varchar(16) NOT NULL,
	`status` varchar(16) NOT NULL,
	`claimed` boolean NOT NULL DEFAULT false,
	`created_at` varchar(40) NOT NULL,
	CONSTRAINT `payments_id` PRIMARY KEY(`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `settings` (
	`key` varchar(64) NOT NULL,
	`value` text NOT NULL,
	CONSTRAINT `settings_key` PRIMARY KEY(`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
