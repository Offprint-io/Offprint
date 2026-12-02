ALTER TABLE "oauth_clients" DROP CONSTRAINT IF EXISTS "oauth_clients_registration_type_check";--> statement-breakpoint
ALTER TABLE "oauth_authorization_codes" ADD COLUMN IF NOT EXISTS "restriction" jsonb;--> statement-breakpoint
ALTER TABLE "oauth_tokens" ADD COLUMN IF NOT EXISTS "type" text DEFAULT 'oauth' NOT NULL;--> statement-breakpoint
ALTER TABLE "oauth_tokens" ADD COLUMN IF NOT EXISTS "label" text;--> statement-breakpoint
ALTER TABLE "oauth_tokens" ADD COLUMN IF NOT EXISTS "restriction" jsonb;--> statement-breakpoint
ALTER TABLE "oauth_clients" ADD CONSTRAINT "oauth_clients_registration_type_check" CHECK ("oauth_clients"."registration_type" in ('dcr','cimd','builtin'));--> statement-breakpoint
ALTER TABLE "oauth_tokens" DROP CONSTRAINT IF EXISTS "oauth_tokens_type_check";--> statement-breakpoint
ALTER TABLE "oauth_tokens" ADD CONSTRAINT "oauth_tokens_type_check" CHECK ("oauth_tokens"."type" in ('oauth','personal'));
