CREATE TABLE "fits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"category_id" uuid,
	"status" text DEFAULT 'new' NOT NULL,
	"score" integer,
	"fit_summary" text,
	"hook" text,
	"target_titles" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"researched_at" timestamp with time zone,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "companies" DROP CONSTRAINT "companies_category_id_categories_id_fk";
--> statement-breakpoint
DROP INDEX "companies_status_score_idx";--> statement-breakpoint
DROP INDEX "companies_category_idx";--> statement-breakpoint
ALTER TABLE "fits" ADD CONSTRAINT "fits_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fits" ADD CONSTRAINT "fits_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fits" ADD CONSTRAINT "fits_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "fits_company_project_uidx" ON "fits" USING btree ("company_id","project_id");--> statement-breakpoint
CREATE INDEX "fits_project_score_idx" ON "fits" USING btree ("project_id","score");--> statement-breakpoint
CREATE INDEX "fits_category_idx" ON "fits" USING btree ("category_id");--> statement-breakpoint
-- Each company's persona, status and research become its fit for the project
-- that persona belongs to (the first project when it had none).
INSERT INTO "fits" ("company_id", "project_id", "category_id", "status", "score", "fit_summary", "hook", "target_titles", "researched_at", "metadata", "created_at", "updated_at")
SELECT c."id", coalesce(cat."project_id", first_project."id"), c."category_id", c."status", c."score", c."fit_summary", c."hook",
  CASE WHEN jsonb_typeof(c."metadata"->'targetTitles') = 'array' THEN c."metadata"->'targetTitles' ELSE '[]'::jsonb END,
  c."researched_at",
  CASE WHEN c."metadata" ? 'researchTriedAt' THEN jsonb_build_object('researchTriedAt', c."metadata"->'researchTriedAt') ELSE '{}'::jsonb END,
  c."created_at", c."updated_at"
FROM "companies" c
LEFT JOIN "categories" cat ON cat."id" = c."category_id"
CROSS JOIN LATERAL (SELECT "id" FROM "projects" ORDER BY "created_at" LIMIT 1) first_project;--> statement-breakpoint
UPDATE "companies" SET "metadata" = "metadata" - 'targetTitles' - 'researchTriedAt';--> statement-breakpoint
ALTER TABLE "companies" DROP COLUMN "category_id";--> statement-breakpoint
ALTER TABLE "companies" DROP COLUMN "status";--> statement-breakpoint
ALTER TABLE "companies" DROP COLUMN "score";--> statement-breakpoint
ALTER TABLE "companies" DROP COLUMN "fit_summary";--> statement-breakpoint
ALTER TABLE "companies" DROP COLUMN "hook";--> statement-breakpoint
ALTER TABLE "companies" DROP COLUMN "researched_at";