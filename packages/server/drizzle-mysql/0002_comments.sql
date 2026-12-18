-- Hand edit: case-sensitive like every other table (see 0000).
CREATE TABLE `comments` (
	`id` varchar(255) NOT NULL,
	`survey_id` varchar(255) NOT NULL,
	`element_id` varchar(255),
	`parent_id` varchar(255),
	`text` text NOT NULL,
	`author_id` varchar(255),
	`author_name` text,
	`created_at` varchar(40) NOT NULL,
	`resolved_at` varchar(40),
	CONSTRAINT `comments_id` PRIMARY KEY(`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
--> statement-breakpoint
CREATE INDEX `comments_survey_idx` ON `comments` (`survey_id`,`created_at`);