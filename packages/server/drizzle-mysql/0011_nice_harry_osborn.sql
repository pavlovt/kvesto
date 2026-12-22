ALTER TABLE `files` ADD `response_id` varchar(255);--> statement-breakpoint
-- Files from before owners were recorded are never claimed: a later response could otherwise take one and delete it.
UPDATE `files` SET `response_id` = '';