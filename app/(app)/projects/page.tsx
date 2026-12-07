import { Projects } from "@/components/project";
import { loadProjectsPulse } from "@/lib/queries";

export const metadata = { title: "Pulse · Projects" };

export default async function ProjectsPage({ searchParams }: { searchParams: Promise<{ new?: string }> }) {
  const [pulse, params] = await Promise.all([loadProjectsPulse(), searchParams]);
  // The sidebar's + opens the form straight away.
  return <Projects key={params.new ?? "list"} pulse={pulse} startCreating={params.new === "1"} />;
}
