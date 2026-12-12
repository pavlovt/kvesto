-- Hand edit: every table is case-sensitive (utf8mb4_bin), like SQLite and Postgres, so ids and keys that differ only
-- in case are different. Keep it on the tables you add in later migrations.
CREATE TABLE `api_tokens` (
	`id` varchar(255) NOT NULL,
	`name` text NOT NULL,
	`hash` text NOT NULL,
	`actions` json NOT NULL,
	`survey_ids` json,
	`expires_at` varchar(40),
	`created_at` varchar(40) NOT NULL,
	`last_used_at` varchar(40),
	`revoked_at` varchar(40),
	`user_id` varchar(255),
	`workspace_id` varchar(255),
	CONSTRAINT `api_tokens_id` PRIMARY KEY(`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `audit_log` (
	`seq` int NOT NULL,
	`at` varchar(40) NOT NULL,
	`actor` text NOT NULL,
	`action` text NOT NULL,
	`method` text NOT NULL,
	`path` text NOT NULL,
	`survey_id` varchar(255),
	`status` int NOT NULL,
	`ip` text NOT NULL,
	`request_id` text NOT NULL,
	`hash` text NOT NULL,
	CONSTRAINT `audit_log_seq` PRIMARY KEY(`seq`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `contact_lists` (
	`id` varchar(255) NOT NULL,
	`survey_id` varchar(255) NOT NULL,
	`name` text NOT NULL,
	`created_at` varchar(40) NOT NULL,
	CONSTRAINT `contact_lists_id` PRIMARY KEY(`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `contacts` (
	`id` varchar(255) NOT NULL,
	`list_id` varchar(255) NOT NULL,
	`survey_id` varchar(255) NOT NULL,
	`email` varchar(255),
	`phone` text,
	`name` text,
	`unsubscribed_at` varchar(40),
	CONSTRAINT `contacts_id` PRIMARY KEY(`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `files` (
	`id` varchar(255) NOT NULL,
	`survey_id` varchar(255) NOT NULL,
	`question_id` varchar(255) NOT NULL,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`size` int NOT NULL,
	`data` longblob NOT NULL,
	`created_at` varchar(40) NOT NULL,
	CONSTRAINT `files_id` PRIMARY KEY(`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `invitations` (
	`id` varchar(255) NOT NULL,
	`workspace_id` varchar(255) NOT NULL,
	`email` varchar(255) NOT NULL,
	`role` text NOT NULL,
	`hash` text NOT NULL,
	`expires_at` varchar(40) NOT NULL,
	`created_by` varchar(255),
	`created_at` varchar(40) NOT NULL,
	`used_at` varchar(40),
	`revoked_at` varchar(40),
	CONSTRAINT `invitations_id` PRIMARY KEY(`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `library_items` (
	`id` varchar(255) NOT NULL,
	`workspace_id` varchar(255),
	`name` text NOT NULL,
	`element` json NOT NULL,
	`created_by` varchar(255),
	`created_at` varchar(40) NOT NULL,
	CONSTRAINT `library_items_id` PRIMARY KEY(`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `locks` (
	`name` varchar(64) NOT NULL,
	CONSTRAINT `locks_name` PRIMARY KEY(`name`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `memberships` (
	`user_id` varchar(255) NOT NULL,
	`workspace_id` varchar(255) NOT NULL,
	`role` text NOT NULL,
	`created_at` varchar(40) NOT NULL,
	CONSTRAINT `memberships_idx` UNIQUE(`workspace_id`,`user_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `quota_hits` (
	`survey_id` varchar(255) NOT NULL,
	`quota_id` varchar(255) NOT NULL,
	`response_id` varchar(255) NOT NULL,
	CONSTRAINT `quota_hits_idx` UNIQUE(`survey_id`,`quota_id`,`response_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `reports` (
	`id` varchar(255) NOT NULL,
	`survey_id` varchar(255) NOT NULL,
	`name` text NOT NULL,
	`config` json NOT NULL,
	`minimum` int,
	`hash` text NOT NULL,
	`expires_at` varchar(40),
	`created_by` varchar(255),
	`created_at` varchar(40) NOT NULL,
	`revoked_at` varchar(40),
	CONSTRAINT `reports_id` PRIMARY KEY(`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `response_reviews` (
	`response_id` varchar(255) NOT NULL,
	`survey_id` varchar(255) NOT NULL,
	`status` varchar(40) NOT NULL DEFAULT 'new',
	`assignee` varchar(255),
	`tags` json NOT NULL,
	`notes` json NOT NULL,
	`decisions` json NOT NULL,
	`updated_at` varchar(40) NOT NULL,
	CONSTRAINT `response_reviews_response_id` PRIMARY KEY(`response_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `response_revisions` (
	`id` varchar(255) NOT NULL,
	`response_id` varchar(255) NOT NULL,
	`survey_id` varchar(255) NOT NULL,
	`at` varchar(40) NOT NULL,
	`by` text NOT NULL,
	`reason` text,
	`before` json NOT NULL,
	`after` json NOT NULL,
	CONSTRAINT `response_revisions_id` PRIMARY KEY(`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `responses` (
	`id` varchar(255) NOT NULL,
	`survey_id` varchar(255) NOT NULL,
	`answers` json NOT NULL,
	`meta` json,
	`status` varchar(20) NOT NULL DEFAULT 'complete',
	`created_at` varchar(40) NOT NULL,
	`updated_at` varchar(40),
	`resume_token_hash` text,
	`respondent_id` varchar(255),
	`respondent_key` varchar(255),
	`survey_version` int,
	`idempotency_key` varchar(255),
	CONSTRAINT `responses_id` PRIMARY KEY(`id`),
	CONSTRAINT `responses_idempotency_idx` UNIQUE(`survey_id`,`idempotency_key`),
	CONSTRAINT `responses_respondent_key_idx` UNIQUE(`survey_id`,`respondent_key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `survey_invites` (
	`id` varchar(255) NOT NULL,
	`survey_id` varchar(255) NOT NULL,
	`list_id` varchar(255) NOT NULL,
	`contact_id` varchar(255) NOT NULL,
	`token_hashes` json NOT NULL,
	`channel` varchar(10) NOT NULL,
	`remind_after_days` int,
	`max_reminders` int,
	`reminder_subject` text,
	`reminder_message` text,
	`sent_at` varchar(40) NOT NULL,
	`reminded_at` varchar(40),
	`reminders` int NOT NULL DEFAULT 0,
	`started_at` varchar(40),
	`completed_at` varchar(40),
	`response_id` varchar(255),
	CONSTRAINT `survey_invites_id` PRIMARY KEY(`id`),
	CONSTRAINT `survey_invites_contact_idx` UNIQUE(`survey_id`,`contact_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `survey_shares` (
	`survey_id` varchar(255) NOT NULL,
	`user_id` varchar(255) NOT NULL,
	`role` text NOT NULL,
	CONSTRAINT `survey_shares_idx` UNIQUE(`survey_id`,`user_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `survey_versions` (
	`survey_id` varchar(255) NOT NULL,
	`version` int NOT NULL,
	`definition` json NOT NULL,
	`note` text,
	`created_at` varchar(40) NOT NULL,
	CONSTRAINT `survey_versions_idx` UNIQUE(`survey_id`,`version`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `surveys` (
	`id` varchar(255) NOT NULL,
	`title` text NOT NULL,
	`schema_version` int NOT NULL,
	`definition` json NOT NULL,
	`created_at` varchar(40) NOT NULL,
	`updated_at` varchar(40) NOT NULL,
	`published_version` int,
	`workspace_id` varchar(255),
	`created_by` varchar(255),
	CONSTRAINT `surveys_id` PRIMARY KEY(`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `users` (
	`id` varchar(255) NOT NULL,
	`subject` varchar(255),
	`email` varchar(255),
	`name` text,
	`created_at` varchar(40) NOT NULL,
	`last_seen_at` varchar(40) NOT NULL,
	`disabled` boolean NOT NULL DEFAULT false,
	`password_hash` text,
	`site_role` text,
	`sessions_valid_after` bigint,
	`reset_hash` text,
	`reset_expires_at` varchar(40),
	`local_email` varchar(255) GENERATED ALWAYS AS ((case when `password_hash` is not null then `email` end)) VIRTUAL,
	CONSTRAINT `users_id` PRIMARY KEY(`id`),
	CONSTRAINT `users_subject_idx` UNIQUE(`subject`),
	CONSTRAINT `users_local_email_idx` UNIQUE(`local_email`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `webhook_deliveries` (
	`id` varchar(255) NOT NULL,
	`webhook_id` varchar(255) NOT NULL,
	`event` text NOT NULL,
	`payload` text NOT NULL,
	`status` varchar(20) NOT NULL,
	`attempts` int NOT NULL DEFAULT 0,
	`last_status_code` int,
	`last_error` text,
	`next_attempt_at` varchar(40),
	`created_at` varchar(40) NOT NULL,
	`updated_at` varchar(40) NOT NULL,
	CONSTRAINT `webhook_deliveries_id` PRIMARY KEY(`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `webhooks` (
	`id` varchar(255) NOT NULL,
	`survey_id` varchar(255) NOT NULL,
	`url` text NOT NULL,
	`events` json NOT NULL,
	`secret` text NOT NULL,
	`created_at` varchar(40) NOT NULL,
	CONSTRAINT `webhooks_id` PRIMARY KEY(`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `workspaces` (
	`id` varchar(255) NOT NULL,
	`name` text NOT NULL,
	`slug` varchar(255) NOT NULL,
	`created_at` varchar(40) NOT NULL,
	CONSTRAINT `workspaces_id` PRIMARY KEY(`id`),
	CONSTRAINT `workspaces_slug_idx` UNIQUE(`slug`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
--> statement-breakpoint
ALTER TABLE `files` ADD CONSTRAINT `files_survey_id_surveys_id_fk` FOREIGN KEY (`survey_id`) REFERENCES `surveys`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `responses` ADD CONSTRAINT `responses_survey_id_surveys_id_fk` FOREIGN KEY (`survey_id`) REFERENCES `surveys`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `survey_versions` ADD CONSTRAINT `survey_versions_survey_id_surveys_id_fk` FOREIGN KEY (`survey_id`) REFERENCES `surveys`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `webhook_deliveries` ADD CONSTRAINT `webhook_deliveries_webhook_id_webhooks_id_fk` FOREIGN KEY (`webhook_id`) REFERENCES `webhooks`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `webhooks` ADD CONSTRAINT `webhooks_survey_id_surveys_id_fk` FOREIGN KEY (`survey_id`) REFERENCES `surveys`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `audit_log_at_idx` ON `audit_log` (`at`);--> statement-breakpoint
CREATE INDEX `contact_lists_survey_idx` ON `contact_lists` (`survey_id`);--> statement-breakpoint
CREATE INDEX `contacts_list_idx` ON `contacts` (`list_id`);--> statement-breakpoint
CREATE INDEX `contacts_survey_idx` ON `contacts` (`survey_id`);--> statement-breakpoint
CREATE INDEX `files_survey_id_idx` ON `files` (`survey_id`);--> statement-breakpoint
CREATE INDEX `library_items_workspace_idx` ON `library_items` (`workspace_id`);--> statement-breakpoint
CREATE INDEX `memberships_user_idx` ON `memberships` (`user_id`);--> statement-breakpoint
CREATE INDEX `reports_survey_idx` ON `reports` (`survey_id`);--> statement-breakpoint
CREATE INDEX `response_reviews_survey_idx` ON `response_reviews` (`survey_id`,`status`);--> statement-breakpoint
CREATE INDEX `response_revisions_response_idx` ON `response_revisions` (`response_id`,`at`);--> statement-breakpoint
CREATE INDEX `responses_survey_id_idx` ON `responses` (`survey_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `survey_invites_list_idx` ON `survey_invites` (`list_id`);--> statement-breakpoint
CREATE INDEX `webhook_deliveries_webhook_id_idx` ON `webhook_deliveries` (`webhook_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `webhooks_survey_id_idx` ON `webhooks` (`survey_id`);