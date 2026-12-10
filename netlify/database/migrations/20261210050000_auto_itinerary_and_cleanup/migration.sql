-- Build step 4: the organizer can turn off the 7-day itinerary email, and the
-- daily job records when it sent it. Additive only.
ALTER TABLE "trips" ADD COLUMN "auto_itinerary_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "auto_itinerary_sent_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "trips_auto_itinerary_due_idx" ON "trips" ("auto_itinerary_on") WHERE "auto_itinerary_sent_at" IS NULL;
