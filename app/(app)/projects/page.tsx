import { Projects } from "@/components/projects";
import { loadCampaignOptions, loadProjects } from "@/lib/queries";

export const metadata = { title: "Projects" };

export default async function ProjectsPage() {
  const [data, campaigns] = await Promise.all([loadProjects(), loadCampaignOptions()]);
  return <Projects data={data} campaigns={campaigns} />;
}
