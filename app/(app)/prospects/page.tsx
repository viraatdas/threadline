import { Prospects } from "@/components/prospects";
import { loadCampaignOptions, loadCategoryOptions, loadProspects, sourceAvailability } from "@/lib/queries";

export const metadata = { title: "Prospects" };
export const maxDuration = 300;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function ProspectsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; view?: string; sort?: string; category?: string }>;
}) {
  const { q = "", view = "all", sort = "fit", category: rawCategory = "" } = await searchParams;
  const category = rawCategory === "none" || UUID.test(rawCategory) ? rawCategory : "";
  const [rows, campaigns, categories, sources] = await Promise.all([
    loadProspects({ q, view, sort, categoryId: category || undefined }),
    loadCampaignOptions(),
    loadCategoryOptions(),
    sourceAvailability(),
  ]);
  return (
    <Prospects rows={rows} view={view} sort={sort} q={q} category={category} campaigns={campaigns} categories={categories} apollo={sources.apollo} />
  );
}
