import { Campaigns } from "@/components/campaigns";
import { currentProject } from "@/lib/current-project";
import { loadCampaigns } from "@/lib/queries";

export const metadata = { title: "Campaigns" };

export default async function CampaignsPage() {
  const project = await currentProject();
  return <Campaigns rows={await loadCampaigns(project.id)} />;
}
