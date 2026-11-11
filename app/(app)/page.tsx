import { Today } from "@/components/today";
import { loadToday } from "@/lib/queries";

export const maxDuration = 300;

export default async function TodayPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  return <Today data={await loadToday()} tab={tab === "recent" ? "recent" : "ready"} />;
}
