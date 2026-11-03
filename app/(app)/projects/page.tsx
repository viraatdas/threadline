import { Projects } from "@/components/project";
import { loadProjects } from "@/lib/queries";

export const metadata = { title: "Projects" };

export default async function ProjectsPage({ searchParams }: { searchParams: Promise<{ new?: string }> }) {
  const [rows, params] = await Promise.all([loadProjects(), searchParams]);
  // The sidebar's + opens the form straight away.
  return <Projects key={params.new ?? "list"} rows={rows} startCreating={params.new === "1"} />;
}
