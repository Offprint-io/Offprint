ALTER TABLE "users" ADD COLUMN "handle_claimed_at" timestamp with time zone;--> statement-breakpoint
-- Existing accounts already publish under their current handle; lock it in.
UPDATE "users" SET "handle_claimed_at" = "created_at";
