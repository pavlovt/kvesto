CREATE TABLE `response_reviews` (
	`response_id` text PRIMARY KEY NOT NULL,
	`survey_id` text NOT NULL,
	`status` text DEFAULT 'new' NOT NULL,
	`assignee` text,
	`tags` text NOT NULL,
	`notes` text NOT NULL,
	`decisions` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `response_reviews_survey_idx` ON `response_reviews` (`survey_id`,`status`);--> statement-breakpoint
CREATE TABLE `response_revisions` (
	`id` text PRIMARY KEY NOT NULL,
	`response_id` text NOT NULL,
	`survey_id` text NOT NULL,
	`at` text NOT NULL,
	`by` text NOT NULL,
	`reason` text,
	`before` text NOT NULL,
	`after` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `response_revisions_response_idx` ON `response_revisions` (`response_id`,`at`);