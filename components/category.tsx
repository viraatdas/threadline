"use client";

import Link from "next/link";
import { useState } from "react";

import { ProspectFilters, ProspectTable } from "@/components/prospect-table";
import { CategoryEditor, StatGrid, sourcingLine } from "@/components/categories";
import { Status } from "@/components/ui";
import type { CategoryData, ProspectRow } from "@/lib/queries";

export function CategoryView({
  category,
  rows,
  view,
  sort,
  q,
  campaigns,
  categories,
  apollo,
}: {
  category: CategoryData;
  rows: ProspectRow[];
  view: string;
  sort: string;
  q: string;
  campaigns: { id: string; name: string }[];
  categories: { id: string; name: string }[];
  apollo: boolean;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <div>
      <div className="flex flex-col gap-4 border-b border-line pb-6 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0 max-w-3xl">
          <Link href={category.project ? `/projects/${category.project.id}` : "/projects"} className="text-[12px] text-ink-muted hover:text-ink">
            ← {category.project?.name ?? "Projects"}
          </Link>
          <h1 className="mt-1 flex items-center gap-3 text-[26px] leading-[1.15] font-semibold tracking-[-0.03em]">
            {category.name}
            {!category.active ? <Status>paused</Status> : null}
          </h1>
          {category.description ? <p className="mt-2 text-[14px] leading-6 text-ink-muted">{category.description}</p> : null}
          <p className="mt-1 text-[12px] text-ink-faint">
            {category.targetTitles.length ? `Stakeholders: ${category.targetTitles.join(", ")} · ` : ""}
            {sourcingLine(category)} ·{" "}
            <button type="button" className="font-medium text-accent-strong hover:underline" onClick={() => setEditing(!editing)}>
              Edit
            </button>{" "}
            ·{" "}
            <Link href={`/find?tab=sources&category=${category.id}`} className="font-medium text-accent-strong hover:underline">
              Find more
            </Link>
          </p>
        </div>
        <StatGrid stats={category.stats} />
      </div>

      {editing ? (
        <div className="border-b border-line py-6">
          <CategoryEditor projectId={category.project?.id ?? null} category={category} campaigns={campaigns} onDone={() => setEditing(false)} />
        </div>
      ) : null}

      <ProspectFilters basePath={`/categories/${category.id}`} params={{ view, sort, q }} />
      <ProspectTable
        rows={rows}
        view={view}
        campaigns={campaigns}
        categories={categories}
        defaultCampaignId={category.campaign?.id}
        apollo={apollo}
        projectId={category.projectId}
        empty={
          view === "all" ? (
            <>
              No companies under this persona yet.{" "}
              {category.audience ? "The hourly job sources from its audience within the hour, or " : ""}
              <Link href={`/find?tab=sources&category=${category.id}`} className="font-medium text-accent-strong hover:underline">
                find some
              </Link>{" "}
              or move them here from{" "}
              <Link href="/find?category=none" className="font-medium text-accent-strong hover:underline">
                companies without a persona
              </Link>
              .
            </>
          ) : (
            "Nothing in this view."
          )
        }
      />
      {rows.length >= 300 ? (
        <p className="pt-3 text-[12px] text-ink-faint">Showing the top 300. Narrow it with a view.</p>
      ) : null}
    </div>
  );
}
