import "server-only";

import { asc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import { getDatabase } from "@/lib/db/client";
import { campaigns, categories, projects, settings, type Project } from "@/lib/db/schema";
import {
  AGENT_CAMPAIGN,
  DEFAULT_CAMPAIGN,
  DEFAULT_CATEGORIES,
  DEFAULT_PROJECT,
  productSchema,
  X_CAMPAIGN,
  type Product,
} from "@/lib/domain";

// Every install starts with one project, Offstage, and what it takes to sell
// it: three campaigns and three categories. Campaigns and categories made
// before projects existed belong to the first project.
export async function ensureDefaults(): Promise<Project> {
  const database = getDatabase();
  const project = await firstProject();
  if (project) {
    await Promise.all([
      database.update(campaigns).set({ projectId: project.id }).where(isNull(campaigns.projectId)),
      database.update(categories).set({ projectId: project.id }).where(isNull(categories.projectId)),
    ]);
    return project;
  }
  // Read outside the transaction: inside it, everything goes through tx.
  const starting = await startingProduct();
  // Two first page loads at once must not seed twice.
  return database.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('threadline.seed'))`);
    const [again] = await tx.select().from(projects).orderBy(asc(projects.createdAt)).limit(1);
    if (again) return again;
    const [created] = await tx.insert(projects).values(starting).returning();
    const project = created!;
    await tx.update(campaigns).set({ projectId: project.id }).where(isNull(campaigns.projectId));
    await tx.update(categories).set({ projectId: project.id }).where(isNull(categories.projectId));
    const existing = await tx.select({ id: campaigns.id, name: campaigns.name }).from(campaigns);
    const seeded = existing.length
      ? []
      : await tx
          .insert(campaigns)
          .values([DEFAULT_CAMPAIGN, AGENT_CAMPAIGN, X_CAMPAIGN].map((campaign) => ({ ...campaign, projectId: project.id })))
          .returning({ id: campaigns.id, name: campaigns.name });
    const [anyCategory] = await tx.select({ id: categories.id }).from(categories).limit(1);
    if (!anyCategory) {
      const byName = new Map([...existing, ...seeded].map((campaign) => [campaign.name, campaign.id]));
      await tx.insert(categories).values(
        DEFAULT_CATEGORIES.map(({ campaign, targetTitles, ...category }) => ({
          ...category,
          targetTitles: [...targetTitles],
          projectId: project.id,
          campaignId: byName.get(campaign) ?? null,
        })),
      );
    }
    return project;
  });
}

// What research and drafting sell, by project. Anything without a project
// sells the first one (or the defaults, before the first page load seeds it).
export async function loadProducts() {
  const rows = await getDatabase().select().from(projects).orderBy(asc(projects.createdAt));
  const fallback: Product = rows[0] ?? (await startingProduct());
  const byId = new Map(rows.map((row) => [row.id, row]));
  return (projectId: string | null | undefined): Product => {
    const row = projectId ? byId.get(projectId) : undefined;
    return row ? { name: row.name, url: row.url, pitch: row.pitch, icp: row.icp } : pick(fallback);
  };
}

export async function productForCompany(company: { categoryId: string | null }): Promise<Product> {
  const [category] = company.categoryId
    ? await getDatabase().select({ projectId: categories.projectId }).from(categories).where(eq(categories.id, company.categoryId)).limit(1)
    : [];
  return (await loadProducts())(category?.projectId);
}

async function firstProject() {
  const [row] = await getDatabase().select().from(projects).orderBy(asc(projects.createdAt)).limit(1);
  return row;
}

// Before projects, the pitch lived in settings; an owner's edits there win.
const legacySchema = z.object({ productName: z.string(), productUrl: z.string(), pitch: z.string(), icp: z.string() }).partial();
async function startingProduct(): Promise<Product> {
  const [row] = await getDatabase().select({ value: settings.value }).from(settings).where(eq(settings.id, "owner")).limit(1);
  const legacy = legacySchema.safeParse(row?.value ?? {});
  const saved = legacy.success ? legacy.data : {};
  const candidate = productSchema.safeParse({
    name: saved.productName ?? DEFAULT_PROJECT.name,
    url: saved.productUrl ?? DEFAULT_PROJECT.url,
    pitch: saved.pitch ?? DEFAULT_PROJECT.pitch,
    icp: saved.icp ?? DEFAULT_PROJECT.icp,
  });
  return candidate.success ? candidate.data : DEFAULT_PROJECT;
}

const pick = (product: Product): Product => ({ name: product.name, url: product.url, pitch: product.pitch, icp: product.icp });
