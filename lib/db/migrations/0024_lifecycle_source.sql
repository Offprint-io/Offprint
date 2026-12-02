ALTER TABLE "lifecycle_emails" ADD COLUMN "source" text DEFAULT 'auto' NOT NULL;--> statement-breakpoint
ALTER TABLE "lifecycle_emails" ADD COLUMN "sent_by" uuid;--> statement-breakpoint
ALTER TABLE "lifecycle_emails" ADD CONSTRAINT "lifecycle_emails_sent_by_users_id_fk" FOREIGN KEY ("sent_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;