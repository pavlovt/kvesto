ALTER TABLE `responses` ADD `idempotency_key` text;--> statement-breakpoint
CREATE UNIQUE INDEX `responses_idempotency_idx` ON `responses` (`survey_id`,`idempotency_key`);