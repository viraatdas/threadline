import { Find } from "@/components/find";
import { currentProject } from "@/lib/current-project";
import { loadCategoryOptions, sourceAvailability } from "@/lib/queries";

export const metadata = { title: "Find" };
export const maxDuration = 300;

export default async function FindPage({ searchParams }: { searchParams: Promise<{ category?: string }> }) {
  const { category = "" } = await searchParams;
  const project = await currentProject();
  const [availability, options] = await Promise.all([sourceAvailability(), loadCategoryOptions(project.id)]);
  const categories = options.map((option) => ({ id: option.id, name: option.label }));
  return <Find availability={availability} categories={categories} category={categories.some((option) => option.id === category) ? category : ""} />;
}
