CREATE TABLE "comment_anchors" (
	"comment_id" uuid PRIMARY KEY NOT NULL,
	"created_revision" integer NOT NULL,
	"quote" text NOT NULL,
	"prefix" text NOT NULL,
	"suffix" text NOT NULL,
	"approx_offset" integer NOT NULL,
	"current_revision" integer NOT NULL,
	"current_offset" integer,
	"status" text DEFAULT 'anchored' NOT NULL,
	"confidence" real,
	CONSTRAINT "comment_anchors_status_check" CHECK ("comment_anchors"."status" in ('anchored','drifted','orphaned'))
);
--> statement-breakpoint
CREATE TABLE "comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"author_user_id" uuid,
	"parent_id" uuid,
	"body" text NOT NULL,
	"author_kind" text NOT NULL,
	"oauth_client_name" text,
	"resolved_at" timestamp with time zone,
	"resolved_by_kind" text,
	"resolved_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comments_author_kind_check" CHECK ("comments"."author_kind" in ('agent','human')),
	CONSTRAINT "comments_resolved_by_kind_check" CHECK ("comments"."resolved_by_kind" in ('agent','human'))
);
--> statement-breakpoint
ALTER TABLE "comment_anchors" ADD CONSTRAINT "comment_anchors_comment_id_comments_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_parent_id_comments_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."comments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "comments_document_created_idx" ON "comments" USING btree ("document_id","created_at");--> statement-breakpoint
CREATE INDEX "comments_unresolved_idx" ON "comments" USING btree ("document_id") WHERE "comments"."resolved_at" is null and "comments"."parent_id" is null;