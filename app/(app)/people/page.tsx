import { People } from "@/components/people";
import { currentProject } from "@/lib/current-project";
import { loadCampaignOptions, loadCategoryOptions, loadPeople, sourceAvailability } from "@/lib/queries";
import { loadRuntimeState } from "@/lib/store";

export const metadata = { title: "People" };
export const maxDuration = 300;

export default async function PeoplePage({ searchParams }: { searchParams: Promise<{ q?: string; view?: string; persona?: string }> }) {
  const { q = "", view, persona: rawPersona = "" } = await searchParams;
  const project = await currentProject();
  const options = await loadCategoryOptions(project.id);
  const personas = options.map((option) => ({ id: option.id, name: option.label }));
  const persona = personas.some((option) => option.id === rawPersona) ? rawPersona : "";
  const [data, campaigns, sources, runtime] = await Promise.all([
    loadPeople({ projectId: project.id, view, q, ...(persona ? { categoryIds: [persona] } : {}) }),
    loadCampaignOptions(project.id),
    sourceAvailability(),
    loadRuntimeState(),
  ]);
  return (
    <People
      data={data}
      q={q}
      campaigns={campaigns}
      apollo={sources.apollo}
      lastFill={runtime.lastFill ?? null}
      projectId={project.id}
      multiProject={project.projects.length > 1}
      personas={personas}
      persona={persona}
    />
  );
}
