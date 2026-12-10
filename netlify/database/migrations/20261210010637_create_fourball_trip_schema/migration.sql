CREATE EXTENSION IF NOT EXISTS pgcrypto;--> statement-breakpoint
CREATE TYPE "email_kind" AS ENUM('invite', 'response', 'opt_out', 'itinerary');--> statement-breakpoint
CREATE TYPE "email_status" AS ENUM('queued', 'sent', 'failed');--> statement-breakpoint
CREATE TYPE "golf_slot" AS ENUM('am', 'pm', 'cant');--> statement-breakpoint
CREATE TYPE "stay_choice" AS ENUM('group', 'other');--> statement-breakpoint
CREATE TYPE "stay_type" AS ENUM('hotel', 'rental');--> statement-breakpoint
CREATE TABLE "availability" (
	"invitee_id" uuid,
	"day" date,
	"slot" "golf_slot",
	CONSTRAINT "availability_pkey" PRIMARY KEY("invitee_id","day","slot")
);
--> statement-breakpoint
CREATE TABLE "course_interests" (
	"invitee_id" uuid,
	"course_id" text,
	"course_name" text NOT NULL,
	CONSTRAINT "course_interests_pkey" PRIMARY KEY("invitee_id","course_id")
);
--> statement-breakpoint
CREATE TABLE "email_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"trip_id" uuid NOT NULL,
	"kind" "email_kind" NOT NULL,
	"to_addresses" text[] NOT NULL,
	"subject" text NOT NULL,
	"status" "email_status" DEFAULT 'queued'::"email_status" NOT NULL,
	"provider_id" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "invitees" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"trip_id" uuid NOT NULL,
	"email" text NOT NULL,
	"display_name" text,
	"invited_at" timestamp with time zone DEFAULT now() NOT NULL,
	"responded_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invitees_trip_id_email_unique" UNIQUE("trip_id","email")
);
--> statement-breakpoint
CREATE TABLE "responses" (
	"invitee_id" uuid PRIMARY KEY,
	"home_airport" char(3),
	"travelers" smallint DEFAULT 1 NOT NULL,
	"arrival_airport" char(3),
	"flight" jsonb,
	"stay" "stay_choice" NOT NULL,
	"other_stay_name" text,
	"other_stay_url" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "responses_travelers_check" CHECK ("travelers" BETWEEN 1 AND 9),
	CONSTRAINT "responses_other_stay_check" CHECK ("stay" = 'group' OR "other_stay_name" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "trips" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"friend_token" text NOT NULL UNIQUE,
	"organizer_token" text NOT NULL UNIQUE,
	"organizer_name" text NOT NULL,
	"organizer_email" text NOT NULL,
	"destination_id" text NOT NULL,
	"destination_name" text NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"group_size" smallint NOT NULL,
	"budget_per_person_cents" integer,
	"organizer_home_airport" char(3) NOT NULL,
	"arrival_airport" char(3) NOT NULL,
	"group_arrive_local" time NOT NULL,
	"group_depart_local" time NOT NULL,
	"organizer_flight" jsonb NOT NULL,
	"stay_type" "stay_type" NOT NULL,
	"stay_name" text NOT NULL,
	"stay_url" text,
	"stay_address" text,
	"stay_lat" double precision,
	"stay_lon" double precision,
	"stay_bedrooms" smallint,
	"stay_photo_url" text,
	"stay_total_cost_cents" integer,
	"stay_nightly_rate_cents" integer,
	"itinerary_sent_at" timestamp with time zone,
	"auto_itinerary_on" date GENERATED ALWAYS AS ("start_date" - 7) STORED,
	"delete_after" date GENERATED ALWAYS AS ("end_date" + 30) STORED,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trips_group_size_check" CHECK ("group_size" BETWEEN 2 AND 16),
	CONSTRAINT "trips_budget_per_person_cents_check" CHECK ("budget_per_person_cents" >= 0),
	CONSTRAINT "trips_stay_total_cost_cents_check" CHECK ("stay_total_cost_cents" >= 0),
	CONSTRAINT "trips_stay_nightly_rate_cents_check" CHECK ("stay_nightly_rate_cents" >= 0),
	CONSTRAINT "trips_date_order_check" CHECK ("end_date" >= "start_date")
);
--> statement-breakpoint
CREATE INDEX "email_log_trip_idx" ON "email_log" ("trip_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "invitees_trip_idx" ON "invitees" ("trip_id");--> statement-breakpoint
CREATE INDEX "trips_delete_after_idx" ON "trips" ("delete_after");--> statement-breakpoint
CREATE INDEX "trips_auto_itinerary_idx" ON "trips" ("auto_itinerary_on") WHERE "itinerary_sent_at" IS NULL;--> statement-breakpoint
ALTER TABLE "availability" ADD CONSTRAINT "availability_invitee_id_invitees_id_fkey" FOREIGN KEY ("invitee_id") REFERENCES "invitees"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "course_interests" ADD CONSTRAINT "course_interests_invitee_id_invitees_id_fkey" FOREIGN KEY ("invitee_id") REFERENCES "invitees"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "email_log" ADD CONSTRAINT "email_log_trip_id_trips_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "invitees" ADD CONSTRAINT "invitees_trip_id_trips_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "responses" ADD CONSTRAINT "responses_invitee_id_invitees_id_fkey" FOREIGN KEY ("invitee_id") REFERENCES "invitees"("id") ON DELETE CASCADE;--> statement-breakpoint
CREATE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER trips_set_updated_at
  BEFORE UPDATE ON trips FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER invitees_set_updated_at
  BEFORE UPDATE ON invitees FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER responses_set_updated_at
  BEFORE UPDATE ON responses FOR EACH ROW EXECUTE FUNCTION set_updated_at();
