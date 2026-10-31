import { Find } from "@/components/find";
import { loadProjectOptions, sourceAvailability } from "@/lib/queries";

export const metadata = { title: "Find" };
export const maxDuration = 300;

export default async function FindPage({ searchParams }: { searchParams: Promise<{ project?: string }> }) {
  const { project = "" } = await searchParams;
  const [availability, projects] = await Promise.all([sourceAvailability(), loadProjectOptions()]);
  return <Find availability={availability} projects={projects} project={projects.some((option) => option.id === project) ? project : ""} />;
}
