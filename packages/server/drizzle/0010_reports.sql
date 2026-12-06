CREATE TABLE `reports` (
	`id` text PRIMARY KEY NOT NULL,
	`survey_id` text NOT NULL,
	`name` text NOT NULL,
	`config` text NOT NULL,
	`minimum` integer,
	`hash` text NOT NULL,
	`expires_at` text,
	`created_by` text,
	`created_at` text NOT NULL,
	`revoked_at` text
);
--> statement-breakpoint
CREATE INDEX `reports_survey_idx` ON `reports` (`survey_id`);