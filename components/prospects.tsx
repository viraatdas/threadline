"use client";

import Link from "next/link";

import { ProspectFilters, ProspectTable } from "@/components/prospect-table";
import { cn } from "@/components/ui";
import type { ProspectRow } from "@/lib/queries";

export function Prospects({
  rows,
  view,
  sort,
  q,
  category,
  campaigns,
  categories,
  apollo,
  projectId,
}: {
  rows: ProspectRow[];
  view: string;
  sort: string;
  q: string;
  category: string;
  campaigns: { id: string; name: string }[];
  categories: { id: string; name: string }[];
  apollo: boolean;
  projectId: string | null;
}) {
  const scopes = [{ id: "", name: "All personas" }, ...categories, { id: "none", name: "No persona" }];
  return (
    <div>
      <div className="flex flex-col gap-4 border-b border-line pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div className="max-w-3xl">
          <Link href="/projects" className="text-[12px] text-ink-muted hover:text-ink">
            ← Projects
          </Link>
          <h1 className="mt-1 text-[28px] leading-[1.15] font-semibold tracking-[-0.035em]">Prospects</h1>
          <p className="mt-2 text-[14px] text-ink-muted">
            Every company on file, ranked by fit, with its size, latest funding and the people who decide.
          </p>
        </div>
        <Link href="/find" className="text-[13px] font-medium text-accent-strong hover:underline">
          Find more →
        </Link>
      </div>

      <nav aria-label="Personas" className="flex flex-wrap gap-x-4 gap-y-1 pt-4 text-[13px]">
        {scopes.map((scope) => (
          <Link
            key={scope.id || "all"}
            href={scope.id ? `/prospects?category=${scope.id}` : "/prospects"}
            aria-current={category === scope.id ? "page" : undefined}
            className={cn(category === scope.id ? "font-medium text-ink" : "text-ink-muted hover:text-ink")}
          >
            {scope.name}
          </Link>
        ))}
      </nav>

      <ProspectFilters basePath="/prospects" params={{ view, sort, q, category }} />
      <ProspectTable
        rows={rows}
        view={view}
        campaigns={campaigns}
        categories={categories}
        showCategory
        apollo={apollo}
        projectId={projectId}
        empty={
          <>
            No companies here yet. <Link href="/find" className="font-medium text-accent-strong hover:underline">Find some</Link>.
          </>
        }
      />
    </div>
  );
}
