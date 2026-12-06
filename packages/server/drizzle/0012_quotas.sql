CREATE TABLE `quota_hits` (
	`survey_id` text NOT NULL,
	`quota_id` text NOT NULL,
	`response_id` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `quota_hits_idx` ON `quota_hits` (`survey_id`,`quota_id`,`response_id`);