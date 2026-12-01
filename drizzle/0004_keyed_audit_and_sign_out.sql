ALTER TABLE "audit_log" ADD COLUMN "key_id" text;--> statement-breakpoint
ALTER TABLE "principals" ADD COLUMN "sessions_revoked_at" timestamp with time zone;