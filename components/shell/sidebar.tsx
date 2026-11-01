"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { BrandMark } from "@/components/shell/brand-mark";
import { ProjectSwitcher, type ProjectChoice } from "@/components/shell/project-switcher";
import { isActive, navigation } from "@/components/shell/nav";

export function Sidebar({ project }: { project: ProjectChoice }) {
  const pathname = usePathname() ?? "/";

  return (
    <aside className="hidden min-h-screen w-[220px] shrink-0 border-r border-line bg-surface-subtle px-3 py-4 lg:flex lg:flex-col">
      <div className="px-2 pb-4">
        <BrandMark project={project.projects.find((row) => row.id === project.current)?.name} />
      </div>
      {project.projects.length > 1 ? (
        <div className="px-1 pb-5">
          <ProjectSwitcher {...project} className="h-8 w-full bg-white text-[13px]" />
        </div>
      ) : (
        <div className="pb-3" />
      )}
      <nav aria-label="Primary navigation" className="space-y-0.5">
        {navigation.map(({ label, href, icon: Icon }) => {
          const active = isActive(pathname, href);
          return (
            <Link
              key={href}
              href={href}
              aria-current={active ? "page" : undefined}
              className={
                active
                  ? "relative flex h-9 items-center gap-3 rounded-[7px] bg-white px-3 text-[13px] font-medium text-ink shadow-[inset_0_0_0_1px_var(--line)] before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-r before:bg-accent"
                  : "flex h-9 items-center gap-3 rounded-[7px] px-3 text-[13px] font-medium text-ink-muted transition-colors hover:bg-white/70 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              }
            >
              <Icon className="size-4" strokeWidth={1.8} aria-hidden="true" />
              {label}
            </Link>
          );
        })}
      </nav>
    </aside>
  );
}
