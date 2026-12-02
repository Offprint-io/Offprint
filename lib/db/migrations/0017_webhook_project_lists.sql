ALTER TABLE "webhook_endpoints" DROP CONSTRAINT "webhook_endpoints_project_id_projects_id_fk";
--> statement-breakpoint
ALTER TABLE "webhook_endpoints" ADD COLUMN "project_ids" uuid[];--> statement-breakpoint
UPDATE "webhook_endpoints" SET "project_ids" = ARRAY["project_id"] WHERE "project_id" IS NOT NULL;
