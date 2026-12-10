-- Per-person links, "can't make it", replacing and removing spots, and people
-- added after the trip was saved. All additive, so the running site is unaffected.
ALTER TABLE "invitees" ADD COLUMN "token" text;--> statement-breakpoint
UPDATE "invitees" SET "token" = substr(md5(random()::text || "id"::text || clock_timestamp()::text), 1, 18) WHERE "token" IS NULL;--> statement-breakpoint
ALTER TABLE "invitees" ALTER COLUMN "token" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "invitees" ADD CONSTRAINT "invitees_token_unique" UNIQUE("token");--> statement-breakpoint
ALTER TABLE "invitees" ADD COLUMN "declined_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "invitees" ADD COLUMN "decline_note" text;--> statement-breakpoint
ALTER TABLE "invitees" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "invitees" ADD COLUMN "replaced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "invitees" ADD COLUMN "replaces_invitee_id" uuid;--> statement-breakpoint
ALTER TABLE "invitees" ADD COLUMN "added_later" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "invitees" ADD CONSTRAINT "invitees_replaces_invitee_id_invitees_id_fkey" FOREIGN KEY ("replaces_invitee_id") REFERENCES "invitees"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "invitees" ADD CONSTRAINT "invitees_decline_note_length_check" CHECK (char_length("decline_note") <= 1000);
