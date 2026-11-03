import { redirect } from "next/navigation";

// The company list moved into Find.
export default async function ProspectsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    if (typeof value === "string" && ["q", "view", "sort", "category"].includes(key)) params.set(key, value);
  }
  redirect(params.toString() ? `/find?${params}` : "/find");
}
