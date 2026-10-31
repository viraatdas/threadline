import { Find } from "@/components/find";
import { loadCategoryOptions, sourceAvailability } from "@/lib/queries";

export const metadata = { title: "Find" };
export const maxDuration = 300;

export default async function FindPage({ searchParams }: { searchParams: Promise<{ category?: string }> }) {
  const { category = "" } = await searchParams;
  const [availability, categories] = await Promise.all([sourceAvailability(), loadCategoryOptions()]);
  return <Find availability={availability} categories={categories} category={categories.some((option) => option.id === category) ? category : ""} />;
}
