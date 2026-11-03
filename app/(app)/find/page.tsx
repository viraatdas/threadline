import { Find } from "@/components/find";
import { Prospects } from "@/components/prospects";
import { PageHeader } from "@/components/shell";
import { TabNav } from "@/components/ui";
import { currentProject } from "@/lib/current-project";
import { loadCampaignOptions, loadCategoryOptions, loadProspects, sourceAvailability } from "@/lib/queries";

export const metadata = { title: "Find" };
export const maxDuration = 300;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function FindPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; q?: string; view?: string; sort?: string; category?: string }>;
}) {
  const { tab, q = "", view = "all", sort = "fit", category: rawCategory = "" } = await searchParams;
  const sources = tab === "sources";
  const category = rawCategory === "none" || UUID.test(rawCategory) ? rawCategory : "";
  const project = await currentProject();
  const [availability, options] = await Promise.all([sourceAvailability(), loadCategoryOptions(project.id)]);
  const categories = options.map((option) => ({ id: option.id, name: option.label }));
  const [rows, campaigns] = sources
    ? [[], []]
    : await Promise.all([loadProspects({ projectId: project.id, q, view, sort, categoryId: category || undefined }), loadCampaignOptions(project.id)]);

  return (
    <div>
      <PageHeader
        title="Find"
        description="Every company that might need a Mac for CI or agents: how well it fits, its size and funding, what it has posted about, and how to reach its people."
      >
        <TabNav
          label="Find"
          items={[
            { href: "/find", label: "Companies", active: !sources },
            { href: "/find?tab=sources", label: "Add companies", active: sources },
          ]}
        />
      </PageHeader>
      {sources ? (
        <Find availability={availability} categories={categories} category={categories.some((option) => option.id === category) ? category : ""} />
      ) : (
        <Prospects
          rows={rows}
          view={view}
          sort={sort}
          q={q}
          category={category}
          campaigns={campaigns}
          categories={categories}
          apollo={availability.apollo}
          projectId={project.id}
        />
      )}
    </div>
  );
}
