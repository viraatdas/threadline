import { Prospects } from "@/components/prospects";
import { loadCampaignOptions, loadProjectOptions, loadProspects, sourceAvailability } from "@/lib/queries";

export const metadata = { title: "Prospects" };
export const maxDuration = 300;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function ProspectsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; view?: string; sort?: string; project?: string }>;
}) {
  const { q = "", view = "all", sort = "fit", project: rawProject = "" } = await searchParams;
  const project = rawProject === "none" || UUID.test(rawProject) ? rawProject : "";
  const [rows, campaigns, projects, sources] = await Promise.all([
    loadProspects({ q, view, sort, projectId: project || undefined }),
    loadCampaignOptions(),
    loadProjectOptions(),
    sourceAvailability(),
  ]);
  return (
    <Prospects rows={rows} view={view} sort={sort} q={q} project={project} campaigns={campaigns} projects={projects} apollo={sources.apollo} />
  );
}
