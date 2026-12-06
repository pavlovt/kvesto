CREATE TABLE `survey_versions` (
	`survey_id` text NOT NULL,
	`version` integer NOT NULL,
	`definition` text NOT NULL,
	`note` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`survey_id`) REFERENCES `surveys`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `survey_versions_idx` ON `survey_versions` (`survey_id`,`version`);--> statement-breakpoint
ALTER TABLE `responses` ADD `survey_version` integer;--> statement-breakpoint
ALTER TABLE `surveys` ADD `published_version` integer;