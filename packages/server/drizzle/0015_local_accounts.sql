ALTER TABLE `users` ADD `password_hash` text;--> statement-breakpoint
ALTER TABLE `users` ADD `site_role` text;--> statement-breakpoint
ALTER TABLE `users` ADD `sessions_valid_after` integer;--> statement-breakpoint
ALTER TABLE `users` ADD `reset_hash` text;--> statement-breakpoint
ALTER TABLE `users` ADD `reset_expires_at` text;--> statement-breakpoint
CREATE UNIQUE INDEX `users_local_email_idx` ON `users` (`email`) WHERE "users"."password_hash" is not null;