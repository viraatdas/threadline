import "server-only";

import { asc } from "drizzle-orm";
import { cookies } from "next/headers";

import { getDatabase } from "@/lib/db/client";
import { projects } from "@/lib/db/schema";

export const PROJECT_COOKIE = "threadline-project";

// The project the owner is working in, picked in the sidebar. Prospects,
// people and campaigns show that project's view; null means all projects.
// Without a choice (or a stale one) it's the first project.
export async function currentProject() {
  const rows = await getDatabase().select({ id: projects.id, name: projects.name }).from(projects).orderBy(asc(projects.createdAt));
  const chosen = (await cookies()).get(PROJECT_COOKIE)?.value;
  const id = chosen === "all" && rows.length > 1 ? null : (rows.find((row) => row.id === chosen) ?? rows[0])?.id ?? null;
  return { id, projects: rows };
}

export async function currentProjectId() {
  return (await currentProject()).id;
}
