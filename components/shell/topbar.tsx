import Link from "next/link";
import { LogOut, Search } from "lucide-react";

import { BrandMark } from "@/components/shell/brand-mark";
import { Breadcrumb } from "@/components/shell/breadcrumb";
import { ProjectSwitcher, type ProjectChoice } from "@/components/shell/project-switcher";

interface TopbarProps {
  project: ProjectChoice;
  ownerEmail: string;
  ownerName?: string | null | undefined;
}

function ownerInitial(name: string | null | undefined, email: string) {
  return (name?.trim().at(0) ?? email.at(0) ?? "T").toUpperCase();
}

export function Topbar({ project, ownerEmail, ownerName }: TopbarProps) {
  const current = project.projects.find((row) => row.id === project.current) ?? null;
  return (
    <header className="sticky top-0 z-30 flex h-16 shrink-0 items-center gap-4 border-b border-line bg-background/90 px-4 backdrop-blur sm:px-6 lg:px-8">
      <div className="flex items-center gap-3 lg:hidden">
        <BrandMark project={current?.name} />
        {project.projects.length > 1 ? <ProjectSwitcher {...project} className="h-8 w-auto max-w-36 text-[13px]" /> : null}
      </div>

      <div className="hidden min-w-0 flex-1 items-center gap-6 lg:flex">
        <div className="w-44 shrink-0">
          <Breadcrumb project={current} />
        </div>
        <form action="/find" className="w-full max-w-[420px]" role="search">
          <label className="flex h-9 items-center gap-2 rounded-[8px] border border-line bg-surface-subtle px-3 text-[13px] text-ink-muted transition-colors focus-within:border-line-strong focus-within:bg-white hover:border-line-strong">
            <Search className="size-4 shrink-0" strokeWidth={1.8} aria-hidden="true" />
            <span className="sr-only">Search companies</span>
            <input name="q" placeholder="Search companies" className="h-full w-full bg-transparent text-ink outline-none placeholder:text-ink-faint" />
          </label>
        </form>
      </div>

      <div className="ml-auto flex items-center gap-2.5">
        <div className="hidden text-right sm:block">
          <p className="max-w-48 truncate text-[12px] font-medium text-ink">{ownerName?.trim() || "Owner"}</p>
          <p className="max-w-48 truncate text-[11px] text-ink-faint">{ownerEmail}</p>
        </div>
        <span className="grid size-8 place-items-center rounded-full bg-ink text-[12px] font-semibold text-white" aria-hidden="true">
          {ownerInitial(ownerName, ownerEmail)}
        </span>
        <Link
          href="/api/auth/signout"
          aria-label="Sign out"
          title="Sign out"
          className="grid size-8 place-items-center rounded-[7px] text-ink-muted transition-colors hover:bg-surface-subtle hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <LogOut className="size-4" strokeWidth={1.8} aria-hidden="true" />
        </Link>
      </div>
    </header>
  );
}
