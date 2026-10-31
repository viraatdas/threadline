import { notFound } from "next/navigation";
import { z } from "zod";

import { ProjectView } from "@/components/project";
import { loadCampaignOptions, loadProject } from "@/lib/queries";

export const metadata = { title: "Project" };

export default async function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) notFound();
  const [data, campaigns] = await Promise.all([loadProject(id), loadCampaignOptions()]);
  if (!data) notFound();
  return <ProjectView data={data} campaigns={campaigns} />;
}
