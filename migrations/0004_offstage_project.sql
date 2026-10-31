-- What 0003 called projects are categories inside a project; a project is the
-- product being sold. Ids are kept, so links and runtime.sourcedAt still work.
ALTER TABLE "projects" RENAME TO "categories";--> statement-breakpoint
ALTER TABLE "categories" RENAME CONSTRAINT "projects_pkey" TO "categories_pkey";--> statement-breakpoint
ALTER TABLE "categories" RENAME CONSTRAINT "projects_campaign_id_campaigns_id_fk" TO "categories_campaign_id_campaigns_id_fk";--> statement-breakpoint
ALTER TABLE "companies" RENAME COLUMN "project_id" TO "category_id";--> statement-breakpoint
ALTER TABLE "companies" RENAME CONSTRAINT "companies_project_id_projects_id_fk" TO "companies_category_id_categories_id_fk";--> statement-breakpoint
ALTER INDEX "companies_project_idx" RENAME TO "companies_category_idx";--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"pitch" text NOT NULL,
	"icp" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "categories" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;
