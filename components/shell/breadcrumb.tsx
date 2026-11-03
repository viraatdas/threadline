"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { pageLabel } from "@/components/shell/nav";

// Where you are: the project in view, then the page.
export function Breadcrumb({ project }: { project: { id: string; name: string } | null }) {
  const pathname = usePathname() ?? "/";
  const page = pageLabel(pathname);
  return (
    <p className="flex min-w-0 items-center gap-1.5 text-[13px]">
      {project ? (
        <Link href={`/projects/${project.id}`} className="truncate font-medium text-ink-muted hover:text-ink">
          {project.name}
        </Link>
      ) : (
        <span className="font-medium text-ink-muted">All projects</span>
      )}
      {page && page !== "Overview" ? (
        <>
          <ChevronRight className="size-3.5 shrink-0 text-ink-faint" aria-hidden="true" />
          <span className="truncate font-medium text-ink">{page}</span>
        </>
      ) : null}
    </p>
  );
}
