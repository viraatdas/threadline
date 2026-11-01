import { and, asc, eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";

import { hasBearer } from "@/lib/auth/machine";
import { getDatabase } from "@/lib/db/client";
import { categories, projects } from "@/lib/db/schema";
import { findResultSchema, ingest } from "@/lib/ingest";

export const maxDuration = 120;

// Lets the local CLI (`pnpm scout yc …`, `pnpm scout github`) push what it found
// with the owner's own YC / GitHub logins, which never leave their machine.
// ?category=<name or id> files them under that persona (and so its project);
// ?project=<name or id> picks the project (and narrows the persona lookup).
// With neither, they're filed in the first project.
export async function POST(request: Request) {
  if (!hasBearer(request, process.env.IMPORT_TOKEN, process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const params = new URL(request.url).searchParams;
  const isId = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
  const database = getDatabase();
  const wantedProject = params.get("project")?.trim().slice(0, 120);
  const [project] = await database
    .select({ id: projects.id })
    .from(projects)
    .where(wantedProject ? (isId(wantedProject) ? eq(projects.id, wantedProject) : sql`lower(${projects.name}) = lower(${wantedProject})`) : undefined)
    .orderBy(asc(projects.createdAt))
    .limit(1);
  if (wantedProject && !project) return NextResponse.json({ error: `No project named "${wantedProject}".` }, { status: 400 });
  const wanted = params.get("category")?.trim().slice(0, 120);
  let categoryId: string | null = null;
  if (wanted) {
    const [category] = await database
      .select({ id: categories.id })
      .from(categories)
      .where(
        and(
          isId(wanted) ? eq(categories.id, wanted) : sql`lower(${categories.name}) = lower(${wanted})`,
          wantedProject && project ? eq(categories.projectId, project.id) : undefined,
        ),
      )
      .limit(1);
    if (!category) return NextResponse.json({ error: `No persona named "${wanted}". Create it on the project's page first.` }, { status: 400 });
    categoryId = category.id;
  }
  const parsed = findResultSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid payload" }, { status: 400 });
  }
  const summary = await ingest(parsed.data, { categoryId, projectId: project?.id ?? null });
  return NextResponse.json({ ok: true, ...summary, companyIds: undefined, categoryId });
}
