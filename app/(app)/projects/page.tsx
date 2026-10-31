import { Projects } from "@/components/project";
import { loadProjects } from "@/lib/queries";

export const metadata = { title: "Projects" };

export default async function ProjectsPage() {
  return <Projects rows={await loadProjects()} />;
}
