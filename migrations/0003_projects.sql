CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"audience" text,
	"campaign_id" uuid,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "engineers" integer;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "funding_stage" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "funding_date" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "total_funding" bigint;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "founded_year" integer;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "industry" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "enriched_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "companies_project_idx" ON "companies" USING btree ("project_id");--> statement-breakpoint
-- A campaign's audience becomes a project that sources into that campaign.
INSERT INTO "projects" ("name", "description", "audience", "campaign_id", "active")
SELECT "name", "angle", "audience", "id", "active" FROM "campaigns" WHERE "audience" IS NOT NULL AND btrim("audience") <> '';--> statement-breakpoint
ALTER TABLE "campaigns" DROP COLUMN "audience";