import { notFound } from "next/navigation";
import { z } from "zod";

import { CategoryView } from "@/components/category";
import { loadCampaignOptions, loadCategory, loadCategoryOptions, loadProspects, sourceAvailability } from "@/lib/queries";

export const metadata = { title: "Persona" };
export const maxDuration = 300;

export default async function CategoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ q?: string; view?: string; sort?: string }>;
}) {
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) notFound();
  const { q = "", view = "all", sort = "fit" } = await searchParams;
  const category = await loadCategory(id);
  if (!category) notFound();
  // A persona is one project's, so its page shows that project's view.
  const [rows, campaigns, categories, sources] = await Promise.all([
    loadProspects({ projectId: category.projectId, q, view, sort, categoryId: id }),
    loadCampaignOptions(category.projectId),
    loadCategoryOptions(category.projectId),
    sourceAvailability(),
  ]);
  return (
    <CategoryView category={category} rows={rows} view={view} sort={sort} q={q} campaigns={campaigns} categories={categories} apollo={sources.apollo} />
  );
}
