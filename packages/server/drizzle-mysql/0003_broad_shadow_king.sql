CREATE INDEX `api_tokens_workspace_idx` ON `api_tokens` (`workspace_id`);--> statement-breakpoint
CREATE INDEX `response_revisions_survey_idx` ON `response_revisions` (`survey_id`);--> statement-breakpoint
CREATE INDEX `surveys_workspace_idx` ON `surveys` (`workspace_id`);--> statement-breakpoint
CREATE INDEX `webhook_deliveries_due_idx` ON `webhook_deliveries` (`status`,`next_attempt_at`);