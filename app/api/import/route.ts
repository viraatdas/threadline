import { eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";

import { hasBearer } from "@/lib/auth/machine";
import { getDatabase } from "@/lib/db/client";
import { categories } from "@/lib/db/schema";
import { findResultSchema, ingest } from "@/lib/ingest";

export const maxDuration = 120;

// Lets the local CLI (`pnpm scout yc …`, `pnpm scout github`) push what it found
// with the owner's own YC / GitHub logins, which never leave their machine.
// ?category=<name or id> files new companies under that category.
export async function POST(request: Request) {
  if (!hasBearer(request, process.env.IMPORT_TOKEN, process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const wanted = new URL(request.url).searchParams.get("category")?.trim().slice(0, 120);
  let categoryId: string | null = null;
  if (wanted) {
    const isId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(wanted);
    const [category] = await getDatabase()
      .select({ id: categories.id })
      .from(categories)
      .where(isId ? eq(categories.id, wanted) : sql`lower(${categories.name}) = lower(${wanted})`)
      .limit(1);
    if (!category) return NextResponse.json({ error: `No category named "${wanted}". Create it on Categories first.` }, { status: 400 });
    categoryId = category.id;
  }
  const parsed = findResultSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid payload" }, { status: 400 });
  }
  const summary = await ingest(parsed.data, { categoryId });
  return NextResponse.json({ ok: true, ...summary, companyIds: undefined, categoryId });
}
