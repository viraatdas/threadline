import { and, asc, desc, eq, gte, inArray, isNotNull, ne, sql } from "drizzle-orm";

import { getDatabase } from "@/lib/db/client";
import { categories, companies, fits, people, projects, type Fit } from "@/lib/db/schema";
import type { Channel } from "@/lib/domain";
import { stakeholderOf, unreachableOn, type FitView } from "@/lib/rank";
import { loadApiKey } from "@/lib/store";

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

// Good-fit companies (the same 60+ bar the hourly fill uses) with nobody who
// decides or champions that `channel` reaches (email or LinkedIn, when none),
// and of those the ones worth searching now, best fit first. A
// company is searched again 30 days after its last web search for people,
// and never twice in a day.
export const FIT_FOR_PEOPLE = 60;
const DAY = 86_400_000;

export async function companiesShortOfPeople(scope: { projectId?: string | null; categoryIds?: string[]; channel?: Channel | undefined }) {
  const database = getDatabase();
  const rows = await database
    .select({ id: companies.id, metadata: companies.metadata })
    .from(fits)
    .innerJoin(companies, eq(companies.id, fits.companyId))
    .where(
      and(
        gte(fits.score, FIT_FOR_PEOPLE),
        ne(fits.status, "archived"),
        isNotNull(companies.domain),
        scope.projectId ? eq(fits.projectId, scope.projectId) : undefined,
        scope.categoryIds?.length ? inArray(fits.categoryId, scope.categoryIds) : undefined,
      ),
    )
    .orderBy(desc(fits.score))
    .limit(500);
  const ids = [...new Set(rows.map((row) => row.id))];
  if (!ids.length) return { short: [] as string[], searchable: [] as string[] };
  const staff = await database
    .select({ companyId: people.companyId, title: people.title, email: people.email, emailStatus: people.emailStatus, linkedinUrl: people.linkedinUrl, twitterUrl: people.twitterUrl })
    .from(people)
    .where(and(inArray(people.companyId, ids), ne(people.stage, "closed")));
  const reaches = (person: (typeof staff)[number]) =>
    scope.channel ? !unreachableOn(person, scope.channel) : !unreachableOn(person, "email") || !unreachableOn(person, "linkedin_invite");
  const covered = new Set(
    staff.filter((person) => ["decider", "champion"].includes(stakeholderOf(person.title)) && reaches(person)).map((person) => person.companyId),
  );
  const short = ids.filter((id) => !covered.has(id));
  const since = (value: unknown) => {
    const age = typeof value === "string" ? Date.now() - Date.parse(value) : NaN;
    return Number.isNaN(age) ? Infinity : age;
  };
  const metadata = new Map(rows.map((row) => [row.id, row.metadata]));
  // Each people source gets another try after a month; Exa only once it's set up.
  const exa = Boolean(await loadApiKey("exa"));
  const searchable = short.filter((id) => {
    const meta = metadata.get(id) ?? {};
    const stale = since(meta.webPeopleSearchedAt) > 30 * DAY || (exa && since(meta.exaPeopleSearchedAt) > 30 * DAY);
    return stale && since(meta.peopleSearchedAt) > DAY;
  });
  return { short, searchable };
}
