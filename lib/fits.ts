import { asc, eq, inArray, sql } from "drizzle-orm";

import { getDatabase } from "@/lib/db/client";
import { categories, fits, projects, type Fit } from "@/lib/db/schema";
import type { FitView } from "@/lib/rank";

// A company's fit for one project, with the project and persona it names.
export type FitRow = Fit & {
  project: { id: string; name: string };
  persona: { id: string; name: string; description: string | null; targetTitles: string[]; campaignId: string | null } | null;
};

// Every project's fit for these companies, keyed by company, oldest project first.
export async function loadFits(companyIds: string[]): Promise<Map<string, FitRow[]>> {
  const byCompany = new Map<string, FitRow[]>();
  if (!companyIds.length) return byCompany;
  const rows = await getDatabase()
    .select({
      fit: fits,
      project: { id: projects.id, name: projects.name },
      persona: {
        id: categories.id,
        name: categories.name,
        description: categories.description,
        targetTitles: categories.targetTitles,
        campaignId: categories.campaignId,
      },
    })
    .from(fits)
    .innerJoin(projects, eq(projects.id, fits.projectId))
    .leftJoin(categories, eq(categories.id, fits.categoryId))
    .where(inArray(fits.companyId, [...new Set(companyIds)]))
    .orderBy(asc(projects.createdAt));
  for (const { fit, project, persona } of rows) {
    const row: FitRow = { ...fit, project, persona: persona?.id ? persona : null };
    byCompany.set(fit.companyId, [...(byCompany.get(fit.companyId) ?? []), row]);
  }
  return byCompany;
}

// The fit to show: the project in view's, or with all projects in view, the
// best one.
export function pickFit(rows: FitRow[] | undefined, projectId: string | null): FitRow | null {
  if (!rows?.length) return null;
  if (projectId) return rows.find((row) => row.projectId === projectId) ?? null;
  return rows.reduce((best, row) => ((row.score ?? -1) > (best.score ?? -1) ? row : best));
}

export function fitView(fit: FitRow | null): FitView | null {
  return fit
    ? { score: fit.score, hook: fit.hook, fitSummary: fit.fitSummary, targetTitles: fit.targetTitles, personaTitles: fit.persona?.targetTitles ?? [] }
    : null;
}

// Files companies in a project. A persona given here fills in one that isn't
// set yet; `move` replaces it (null moves them out of any persona).
export async function fileCompanies(
  companyIds: string[],
  projectId: string,
  options: { categoryId?: string | null; move?: boolean } = {},
) {
  if (!companyIds.length) return;
  const categoryId = options.categoryId ?? null;
  await getDatabase()
    .insert(fits)
    .values([...new Set(companyIds)].map((companyId) => ({ companyId, projectId, categoryId })))
    .onConflictDoUpdate({
      target: [fits.companyId, fits.projectId],
      set: {
        categoryId: options.move ? categoryId : sql`coalesce(${fits.categoryId}, excluded.category_id)`,
        updatedAt: new Date(),
      },
    });
}
