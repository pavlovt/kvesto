CREATE TABLE `contact_lists` (
	`id` text PRIMARY KEY NOT NULL,
	`survey_id` text NOT NULL,
	`name` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `contact_lists_survey_idx` ON `contact_lists` (`survey_id`);--> statement-breakpoint
CREATE TABLE `contacts` (
	`id` text PRIMARY KEY NOT NULL,
	`list_id` text NOT NULL,
	`survey_id` text NOT NULL,
	`email` text,
	`phone` text,
	`name` text,
	`unsubscribed_at` text
);
--> statement-breakpoint
CREATE INDEX `contacts_list_idx` ON `contacts` (`list_id`);--> statement-breakpoint
CREATE INDEX `contacts_survey_idx` ON `contacts` (`survey_id`);--> statement-breakpoint
CREATE TABLE `survey_invites` (
	`id` text PRIMARY KEY NOT NULL,
	`survey_id` text NOT NULL,
	`list_id` text NOT NULL,
	`contact_id` text NOT NULL,
	`token_hashes` text NOT NULL,
	`channel` text NOT NULL,
	`remind_after_days` integer,
	`max_reminders` integer,
	`reminder_subject` text,
	`reminder_message` text,
	`sent_at` text NOT NULL,
	`reminded_at` text,
	`reminders` integer DEFAULT 0 NOT NULL,
	`started_at` text,
	`completed_at` text,
	`response_id` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `survey_invites_contact_idx` ON `survey_invites` (`survey_id`,`contact_id`);--> statement-breakpoint
CREATE INDEX `survey_invites_list_idx` ON `survey_invites` (`list_id`);