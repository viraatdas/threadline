import { Pipeline } from "@/components/pipeline";
import { currentProject } from "@/lib/current-project";
import { loadPipeline, PIPELINE_STATES, type PipelineState } from "@/lib/queries";

export const metadata = { title: "Pipeline" };

export default async function PipelinePage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const { view } = await searchParams;
  const project = await currentProject();
  const data = await loadPipeline(project.id);
  const current: PipelineState | "all" | "follow-up" =
    view === "follow-up" ? "follow-up" : (PIPELINE_STATES as readonly string[]).includes(view ?? "") ? (view as PipelineState) : "all";
  return <Pipeline data={data} view={current} showProject={!project.id || project.projects.length > 1} />;
}
