CREATE TABLE "api_tokens" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"hash" text NOT NULL,
	"actions" jsonb NOT NULL,
	"survey_ids" jsonb,
	"expires_at" text,
	"created_at" text NOT NULL,
	"last_used_at" text,
	"revoked_at" text,
	"user_id" text,
	"workspace_id" text
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"seq" integer PRIMARY KEY NOT NULL,
	"at" text NOT NULL,
	"actor" text NOT NULL,
	"action" text NOT NULL,
	"method" text NOT NULL,
	"path" text NOT NULL,
	"survey_id" text,
	"status" integer NOT NULL,
	"ip" text NOT NULL,
	"request_id" text NOT NULL,
	"hash" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "contact_lists" (
	"id" text PRIMARY KEY NOT NULL,
	"survey_id" text NOT NULL,
	"name" text NOT NULL,
	"created_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "contacts" (
	"id" text PRIMARY KEY NOT NULL,
	"list_id" text NOT NULL,
	"survey_id" text NOT NULL,
	"email" text,
	"phone" text,
	"name" text,
	"unsubscribed_at" text
);
--> statement-breakpoint
CREATE TABLE "files" (
	"id" text PRIMARY KEY NOT NULL,
	"survey_id" text NOT NULL,
	"question_id" text NOT NULL,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"size" integer NOT NULL,
	"data" "bytea" NOT NULL,
	"created_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "invitations" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"email" text NOT NULL,
	"role" text NOT NULL,
	"hash" text NOT NULL,
	"expires_at" text NOT NULL,
	"created_by" text,
	"created_at" text NOT NULL,
	"used_at" text,
	"revoked_at" text
);
--> statement-breakpoint
CREATE TABLE "library_items" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text,
	"name" text NOT NULL,
	"element" jsonb NOT NULL,
	"created_by" text,
	"created_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "memberships" (
	"user_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"role" text NOT NULL,
	"created_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quota_hits" (
	"survey_id" text NOT NULL,
	"quota_id" text NOT NULL,
	"response_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reports" (
	"id" text PRIMARY KEY NOT NULL,
	"survey_id" text NOT NULL,
	"name" text NOT NULL,
	"config" jsonb NOT NULL,
	"minimum" integer,
	"hash" text NOT NULL,
	"expires_at" text,
	"created_by" text,
	"created_at" text NOT NULL,
	"revoked_at" text
);
--> statement-breakpoint
CREATE TABLE "response_reviews" (
	"response_id" text PRIMARY KEY NOT NULL,
	"survey_id" text NOT NULL,
	"status" text DEFAULT 'new' NOT NULL,
	"assignee" text,
	"tags" jsonb NOT NULL,
	"notes" jsonb NOT NULL,
	"decisions" jsonb NOT NULL,
	"updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "response_revisions" (
	"id" text PRIMARY KEY NOT NULL,
	"response_id" text NOT NULL,
	"survey_id" text NOT NULL,
	"at" text NOT NULL,
	"by" text NOT NULL,
	"reason" text,
	"before" jsonb NOT NULL,
	"after" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "responses" (
	"id" text PRIMARY KEY NOT NULL,
	"survey_id" text NOT NULL,
	"answers" jsonb NOT NULL,
	"meta" jsonb,
	"status" text DEFAULT 'complete' NOT NULL,
	"created_at" text NOT NULL,
	"updated_at" text,
	"resume_token_hash" text,
	"respondent_id" text,
	"respondent_key" text,
	"survey_version" integer,
	"idempotency_key" text
);
--> statement-breakpoint
CREATE TABLE "survey_invites" (
	"id" text PRIMARY KEY NOT NULL,
	"survey_id" text NOT NULL,
	"list_id" text NOT NULL,
	"contact_id" text NOT NULL,
	"token_hashes" jsonb NOT NULL,
	"channel" text NOT NULL,
	"remind_after_days" integer,
	"max_reminders" integer,
	"reminder_subject" text,
	"reminder_message" text,
	"sent_at" text NOT NULL,
	"reminded_at" text,
	"reminders" integer DEFAULT 0 NOT NULL,
	"started_at" text,
	"completed_at" text,
	"response_id" text
);
--> statement-breakpoint
CREATE TABLE "survey_shares" (
	"survey_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "survey_versions" (
	"survey_id" text NOT NULL,
	"version" integer NOT NULL,
	"definition" jsonb NOT NULL,
	"note" text,
	"created_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "surveys" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"schema_version" integer NOT NULL,
	"definition" jsonb NOT NULL,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL,
	"published_version" integer,
	"workspace_id" text,
	"created_by" text
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"subject" text,
	"email" text,
	"name" text,
	"created_at" text NOT NULL,
	"last_seen_at" text NOT NULL,
	"disabled" boolean DEFAULT false NOT NULL,
	"password_hash" text,
	"site_role" text,
	"sessions_valid_after" bigint,
	"reset_hash" text,
	"reset_expires_at" text
);
--> statement-breakpoint
CREATE TABLE "webhook_deliveries" (
	"id" text PRIMARY KEY NOT NULL,
	"webhook_id" text NOT NULL,
	"event" text NOT NULL,
	"payload" text NOT NULL,
	"status" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_status_code" integer,
	"last_error" text,
	"next_attempt_at" text,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "webhooks" (
	"id" text PRIMARY KEY NOT NULL,
	"survey_id" text NOT NULL,
	"url" text NOT NULL,
	"events" jsonb NOT NULL,
	"secret" text NOT NULL,
	"created_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workspaces" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"created_at" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_survey_id_surveys_id_fk" FOREIGN KEY ("survey_id") REFERENCES "public"."surveys"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "responses" ADD CONSTRAINT "responses_survey_id_surveys_id_fk" FOREIGN KEY ("survey_id") REFERENCES "public"."surveys"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "survey_versions" ADD CONSTRAINT "survey_versions_survey_id_surveys_id_fk" FOREIGN KEY ("survey_id") REFERENCES "public"."surveys"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_webhook_id_webhooks_id_fk" FOREIGN KEY ("webhook_id") REFERENCES "public"."webhooks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhooks" ADD CONSTRAINT "webhooks_survey_id_surveys_id_fk" FOREIGN KEY ("survey_id") REFERENCES "public"."surveys"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_log_at_idx" ON "audit_log" USING btree ("at");--> statement-breakpoint
CREATE INDEX "contact_lists_survey_idx" ON "contact_lists" USING btree ("survey_id");--> statement-breakpoint
CREATE INDEX "contacts_list_idx" ON "contacts" USING btree ("list_id");--> statement-breakpoint
CREATE INDEX "contacts_survey_idx" ON "contacts" USING btree ("survey_id");--> statement-breakpoint
CREATE INDEX "files_survey_id_idx" ON "files" USING btree ("survey_id");--> statement-breakpoint
CREATE INDEX "library_items_workspace_idx" ON "library_items" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "memberships_idx" ON "memberships" USING btree ("workspace_id","user_id");--> statement-breakpoint
CREATE INDEX "memberships_user_idx" ON "memberships" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "quota_hits_idx" ON "quota_hits" USING btree ("survey_id","quota_id","response_id");--> statement-breakpoint
CREATE INDEX "reports_survey_idx" ON "reports" USING btree ("survey_id");--> statement-breakpoint
CREATE INDEX "response_reviews_survey_idx" ON "response_reviews" USING btree ("survey_id","status");--> statement-breakpoint
CREATE INDEX "response_revisions_response_idx" ON "response_revisions" USING btree ("response_id","at");--> statement-breakpoint
CREATE INDEX "responses_survey_id_idx" ON "responses" USING btree ("survey_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "responses_idempotency_idx" ON "responses" USING btree ("survey_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "responses_respondent_key_idx" ON "responses" USING btree ("survey_id","respondent_key");--> statement-breakpoint
CREATE UNIQUE INDEX "survey_invites_contact_idx" ON "survey_invites" USING btree ("survey_id","contact_id");--> statement-breakpoint
CREATE INDEX "survey_invites_list_idx" ON "survey_invites" USING btree ("list_id");--> statement-breakpoint
CREATE UNIQUE INDEX "survey_shares_idx" ON "survey_shares" USING btree ("survey_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "survey_versions_idx" ON "survey_versions" USING btree ("survey_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "users_subject_idx" ON "users" USING btree ("subject");--> statement-breakpoint
CREATE UNIQUE INDEX "users_local_email_idx" ON "users" USING btree ("email") WHERE "users"."password_hash" is not null;--> statement-breakpoint
CREATE INDEX "webhook_deliveries_webhook_id_idx" ON "webhook_deliveries" USING btree ("webhook_id","created_at");--> statement-breakpoint
CREATE INDEX "webhooks_survey_id_idx" ON "webhooks" USING btree ("survey_id");--> statement-breakpoint
CREATE UNIQUE INDEX "workspaces_slug_idx" ON "workspaces" USING btree ("slug");