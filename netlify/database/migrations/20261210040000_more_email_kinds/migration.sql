-- Email kinds for "can't make it", switching back in, and a removed spot.
ALTER TYPE "email_kind" ADD VALUE IF NOT EXISTS 'decline';--> statement-breakpoint
ALTER TYPE "email_kind" ADD VALUE IF NOT EXISTS 'rejoin';--> statement-breakpoint
ALTER TYPE "email_kind" ADD VALUE IF NOT EXISTS 'spot_removed';
