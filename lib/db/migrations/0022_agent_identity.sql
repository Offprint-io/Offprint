ALTER TABLE "approvals" ADD COLUMN "reviewer_agent_id" text;--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "reviewer_agent_handle" text;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "agent_id" text;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "agent_handle" text;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "resolved_by_agent_id" text;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "resolved_by_agent_handle" text;--> statement-breakpoint
ALTER TABLE "revisions" ADD COLUMN "agent_id" text;--> statement-breakpoint
ALTER TABLE "revisions" ADD COLUMN "agent_handle" text;