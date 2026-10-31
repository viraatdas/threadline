import { notFound } from "next/navigation";
import { z } from "zod";

import { ProjectView } from "@/components/project";
import { loadCampaignOptions, loadProject, loadProjectOptions, loadProspects, sourceAvailability } from "@/lib/queries";

export const metadata = { title: "Project" };
export const maxDuration = 300;

export default async function ProjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ q?: string; view?: string; sort?: string }>;
}) {
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) notFound();
  const { q = "", view = "all", sort = "fit" } = await searchParams;
  const [project, rows, campaigns, projects, sources] = await Promise.all([
    loadProject(id),
    loadProspects({ q, view, sort, projectId: id }),
    loadCampaignOptions(),
    loadProjectOptions(),
    sourceAvailability(),
  ]);
  if (!project) notFound();
  return (
    <ProjectView project={project} rows={rows} view={view} sort={sort} q={q} campaigns={campaigns} projects={projects} apollo={sources.apollo} />
  );
}
