"use client";

import Link from "next/link";

import { ProspectFilters, ProspectTable } from "@/components/prospect-table";
import { cn } from "@/components/ui";
import type { ProspectRow } from "@/lib/queries";

// Find's company directory: every company on file, ranked by fit, with what
// they're dealing with and how to reach their people.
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
  const query = (id: string) => {
    const search = new URLSearchParams();
    if (id) search.set("category", id);
    if (view !== "all") search.set("view", view);
    if (q) search.set("q", q);
    return search.toString() ? `/find?${search}` : "/find";
  };
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 pt-5">
        <nav aria-label="Personas" className="flex flex-wrap gap-1.5">
          {scopes.map((scope) => (
            <Link
              key={scope.id || "all"}
              href={query(scope.id)}
              aria-current={category === scope.id ? "page" : undefined}
              className={cn(
                "inline-flex h-7 items-center rounded-full border px-3 text-[12px] font-medium transition-colors",
                category === scope.id ? "border-ink bg-ink text-white" : "border-line bg-white text-ink-muted hover:border-line-strong hover:text-ink",
              )}
            >
              {scope.name}
            </Link>
          ))}
        </nav>
        <form action="/find" className="flex items-center" role="search">
          {category ? <input type="hidden" name="category" value={category} /> : null}
          {view !== "all" ? <input type="hidden" name="view" value={view} /> : null}
          <input
            name="q"
            defaultValue={q}
            placeholder="Name, domain, industry"
            aria-label="Search companies"
            className="h-8 w-60 rounded-[7px] border border-line bg-white px-2.5 text-[12px] outline-none placeholder:text-ink-faint focus:border-accent"
          />
        </form>
      </div>

      <ProspectFilters basePath="/find" params={{ view, sort, q, category }} />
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
            No companies here yet.{" "}
            <Link href="/find?tab=sources" className="font-medium text-accent-strong hover:underline">
              Add some
            </Link>
            .
          </>
        }
      />
      {rows.length >= 300 ? <p className="mt-3 text-[12px] text-ink-faint">Showing the first 300. Search or pick a persona to narrow it down.</p> : null}
    </div>
  );
}
