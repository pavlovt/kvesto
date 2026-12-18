CREATE TABLE "comments" (
	"id" text PRIMARY KEY NOT NULL,
	"survey_id" text NOT NULL,
	"element_id" text,
	"parent_id" text,
	"text" text NOT NULL,
	"author_id" text,
	"author_name" text,
	"created_at" text NOT NULL,
	"resolved_at" text
);
--> statement-breakpoint
CREATE INDEX "comments_survey_idx" ON "comments" USING btree ("survey_id","created_at");