import { notFound } from "next/navigation";
import { z } from "zod";

import { CompanyView } from "@/components/company";
import { currentProject } from "@/lib/current-project";
import { loadCampaignOptions, loadCompany, loadCategoryOptions, sourceAvailability } from "@/lib/queries";

export const maxDuration = 300;

export default async function CompanyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) notFound();
  const project = await currentProject();
  const [data, campaigns, categories, availability] = await Promise.all([
    loadCompany(id, project.id),
    loadCampaignOptions(),
    loadCategoryOptions(),
    sourceAvailability(),
  ]);
  if (!data) notFound();
  return (
    <CompanyView
      data={data}
      campaigns={campaigns}
      categories={categories}
      projects={project.projects}
      projectId={project.id}
      apollo={availability.apollo}
    />
  );
}
