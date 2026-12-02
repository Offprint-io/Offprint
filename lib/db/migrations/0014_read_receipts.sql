CREATE TABLE "document_reads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"user_id" uuid,
	"invitee_id" uuid,
	"first_opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"opens" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "document_reads_one_reader" CHECK (("document_reads"."user_id" is null) <> ("document_reads"."invitee_id" is null))
);
--> statement-breakpoint
CREATE TABLE "share_link_invitees" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"link_id" uuid NOT NULL,
	"email" "citext" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"verified_at" timestamp with time zone,
	"last_mailed_at" timestamp with time zone,
	CONSTRAINT "share_link_invitees_unique" UNIQUE("link_id","email")
);
--> statement-breakpoint
ALTER TABLE "share_links" ADD COLUMN "restricted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "document_reads" ADD CONSTRAINT "document_reads_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_reads" ADD CONSTRAINT "document_reads_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_reads" ADD CONSTRAINT "document_reads_invitee_id_share_link_invitees_id_fk" FOREIGN KEY ("invitee_id") REFERENCES "public"."share_link_invitees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_link_invitees" ADD CONSTRAINT "share_link_invitees_link_id_share_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."share_links"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "document_reads_user_unique" ON "document_reads" USING btree ("document_id","user_id") WHERE "document_reads"."user_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "document_reads_invitee_unique" ON "document_reads" USING btree ("document_id","invitee_id") WHERE "document_reads"."invitee_id" is not null;