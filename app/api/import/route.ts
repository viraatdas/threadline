import { eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";

import { hasBearer } from "@/lib/auth/machine";
import { getDatabase } from "@/lib/db/client";
import { projects } from "@/lib/db/schema";
import { findResultSchema, ingest } from "@/lib/ingest";

export const maxDuration = 120;

// Lets the local CLI (`pnpm scout yc …`, `pnpm scout github`) push what it found
// with the owner's own YC / GitHub logins, which never leave their machine.
// ?project=<name or id> files new companies under that project.
export async function POST(request: Request) {
  if (!hasBearer(request, process.env.IMPORT_TOKEN, process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const wanted = new URL(request.url).searchParams.get("project")?.trim().slice(0, 120);
  let projectId: string | null = null;
  if (wanted) {
    const isId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(wanted);
    const [project] = await getDatabase()
      .select({ id: projects.id })
      .from(projects)
      .where(isId ? eq(projects.id, wanted) : sql`lower(${projects.name}) = lower(${wanted})`)
      .limit(1);
    if (!project) return NextResponse.json({ error: `No project named "${wanted}". Create it on Projects first.` }, { status: 400 });
    projectId = project.id;
  }
  const parsed = findResultSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid payload" }, { status: 400 });
  }
  const summary = await ingest(parsed.data, { projectId });
  return NextResponse.json({ ok: true, ...summary, companyIds: undefined, projectId });
}
