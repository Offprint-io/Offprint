CREATE TABLE "audit_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"credential_type" text NOT NULL,
	"token_id" uuid,
	"credential_label" text NOT NULL,
	"oauth_client_id" uuid,
	"tool" text NOT NULL,
	"read_only" boolean NOT NULL,
	"outcome" text NOT NULL,
	"document_ref" text,
	"project_ref" text,
	CONSTRAINT "audit_events_credential_type_check" CHECK ("audit_events"."credential_type" in ('oauth','personal'))
);
--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_events_user_time_idx" ON "audit_events" USING btree ("user_id","occurred_at");--> statement-breakpoint
CREATE INDEX "audit_events_token_idx" ON "audit_events" USING btree ("token_id","occurred_at");