CREATE TABLE "bookings" (
	"survey_id" text NOT NULL,
	"booking_id" text NOT NULL,
	"claimed_at" text NOT NULL,
	CONSTRAINT "bookings_survey_id_booking_id_pk" PRIMARY KEY("survey_id","booking_id")
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" text PRIMARY KEY NOT NULL,
	"survey_id" text NOT NULL,
	"question_id" text NOT NULL,
	"amount" bigint NOT NULL,
	"currency" text NOT NULL,
	"status" text NOT NULL,
	"claimed" boolean DEFAULT false NOT NULL,
	"created_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" text NOT NULL
);
