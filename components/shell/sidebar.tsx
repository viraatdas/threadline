"use client";

import { ChevronDown, ChevronRight, Folder, FolderOpen, Layers, PanelLeftClose, PanelLeftOpen, Plus } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { setProjectAction } from "@/app/(app)/actions";
import { BrandMark } from "@/components/shell/brand-mark";
import { isActive, projectNavigation, settingsItem, SIDEBAR_COOKIE } from "@/components/shell/nav";
import type { ProjectChoice } from "@/components/shell/project-switcher";
import { cn } from "@/components/ui";

const focus = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

// A directory: each project is a folder, and the project in view is open with
// its pages inside. Everything those pages show is that project's.
export function Sidebar({ project, collapsed: initiallyCollapsed, todayCount }: { project: ProjectChoice; collapsed: boolean; todayCount: number }) {
  const pathname = usePathname() ?? "/";
  const router = useRouter();
  const [collapsed, setCollapsed] = useState(initiallyCollapsed);
  const [open, setOpen] = useState(true);
  const [pending, startTransition] = useTransition();
  const current = project.projects.find((row) => row.id === project.current) ?? null;

  const toggle = () => {
    const next = !collapsed;
    setCollapsed(next);
    document.cookie = `${SIDEBAR_COOKIE}=${next ? "collapsed" : "open"}; path=/; max-age=31536000; samesite=lax`;
  };
  const switchTo = (id: string, href: string) =>
    startTransition(async () => {
      const result = await setProjectAction(id);
      if (!result.ok) return void toast.error(result.error);
      setOpen(true);
      router.push(href);
      router.refresh();
    });

  const pages = projectNavigation.map((item) => ({
    ...item,
    href: item.href === "/projects" && current ? `/projects/${current.id}` : item.href,
    active: isActive(pathname, item.href),
  }));

  return (
    <aside
      className={cn(
        "sticky top-0 hidden h-screen shrink-0 flex-col border-r border-line bg-surface-subtle transition-[width] duration-200 lg:flex",
        collapsed ? "w-[60px]" : "w-[248px]",
      )}
    >
      <div className={cn("flex h-16 shrink-0 items-center", collapsed ? "justify-center" : "justify-between pr-2 pl-4")}>
        {collapsed ? null : <BrandMark />}
        <button
          type="button"
          onClick={toggle}
          aria-label={collapsed ? "Show sidebar" : "Hide sidebar"}
          title={collapsed ? "Show sidebar" : "Hide sidebar"}
          className={cn("grid size-8 place-items-center rounded-[7px] text-ink-muted transition-colors hover:bg-white hover:text-ink", focus)}
        >
          {collapsed ? <PanelLeftOpen className="size-4" strokeWidth={1.8} /> : <PanelLeftClose className="size-4" strokeWidth={1.8} />}
        </button>
      </div>

      <nav aria-label="Projects" className={cn("min-h-0 flex-1 overflow-y-auto pb-4", collapsed ? "px-2" : "px-3")}>
        {collapsed ? null : (
          <div className="flex items-center justify-between px-2 pt-2 pb-1.5">
            <span className="text-[11px] font-semibold tracking-[0.08em] text-ink-faint uppercase">Projects</span>
            <Link href="/projects?new=1" aria-label="New project" title="New project" className={cn("grid size-6 place-items-center rounded-[6px] text-ink-faint hover:bg-white hover:text-ink", focus)}>
              <Plus className="size-3.5" strokeWidth={2} />
            </Link>
          </div>
        )}

        {project.projects.map((row) => {
          const isCurrent = row.id === project.current;
          if (collapsed) {
            return (
              <div key={row.id} className="mb-1">
                <button
                  type="button"
                  title={row.name}
                  aria-label={`${row.name}${isCurrent ? " (open)" : ""}`}
                  disabled={pending}
                  onClick={() => (isCurrent ? router.push(`/projects/${row.id}`) : switchTo(row.id, `/projects/${row.id}`))}
                  className={cn(
                    "mx-auto grid size-9 place-items-center rounded-[8px] text-[13px] font-semibold",
                    isCurrent ? "bg-ink text-white" : "bg-white text-ink-muted shadow-[inset_0_0_0_1px_var(--line)] hover:text-ink",
                    focus,
                  )}
                >
                  {row.name.at(0)?.toUpperCase()}
                </button>
                {isCurrent ? (
                  <div className="mt-2 space-y-0.5 border-t border-line pt-2">
                    {pages.map((item) => (
                      <Link
                        key={item.label}
                        href={item.href}
                        title={item.label}
                        aria-label={item.label}
                        aria-current={item.active ? "page" : undefined}
                        className={cn(
                          "relative mx-auto grid size-9 place-items-center rounded-[8px] text-ink-muted transition-colors hover:bg-white hover:text-ink",
                          item.active && "bg-white text-ink shadow-[inset_0_0_0_1px_var(--line)]",
                          focus,
                        )}
                      >
                        <item.icon className="size-4" strokeWidth={1.8} aria-hidden="true" />
                        {item.label === "Today" && todayCount ? <span className="absolute top-1 right-1 size-1.5 rounded-full bg-accent" aria-hidden="true" /> : null}
                      </Link>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          }
          return (
            <div key={row.id} className="mb-0.5">
              <div className={cn("group flex h-8 items-center rounded-[7px] pr-1", isCurrent ? "text-ink" : "text-ink-muted hover:bg-white/70 hover:text-ink")}>
                <button
                  type="button"
                  aria-label={isCurrent && open ? `Collapse ${row.name}` : `Open ${row.name}`}
                  aria-expanded={isCurrent ? open : false}
                  disabled={pending}
                  onClick={() => (isCurrent ? setOpen(!open) : switchTo(row.id, `/projects/${row.id}`))}
                  className={cn("grid size-6 shrink-0 place-items-center rounded-[5px] text-ink-faint hover:text-ink", focus)}
                >
                  {isCurrent && open ? <ChevronDown className="size-3.5" strokeWidth={2} /> : <ChevronRight className="size-3.5" strokeWidth={2} />}
                </button>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => (isCurrent ? setOpen(true) : switchTo(row.id, `/projects/${row.id}`))}
                  className={cn("flex h-8 min-w-0 flex-1 items-center gap-2 rounded-[6px] pr-2 text-left text-[13px] font-semibold", focus)}
                >
                  {isCurrent && open ? (
                    <FolderOpen className="size-4 shrink-0 text-accent-strong" strokeWidth={1.8} aria-hidden="true" />
                  ) : (
                    <Folder className="size-4 shrink-0" strokeWidth={1.8} aria-hidden="true" />
                  )}
                  <span className="truncate">{row.name}</span>
                </button>
              </div>
              {isCurrent && open ? (
                <ul className="mt-0.5 mb-2 ml-[18px] space-y-px border-l border-line pl-2">
                  {pages.map((item) => (
                    <li key={item.label}>
                      <Link
                        href={item.href}
                        aria-current={item.active ? "page" : undefined}
                        className={cn(
                          "relative flex h-8 items-center gap-2.5 rounded-[7px] px-2.5 text-[13px] font-medium transition-colors",
                          item.active
                            ? "bg-white text-ink shadow-[inset_0_0_0_1px_var(--line)] before:absolute before:top-2 before:-left-[9px] before:h-4 before:w-0.5 before:rounded-full before:bg-accent"
                            : "text-ink-muted hover:bg-white/70 hover:text-ink",
                          focus,
                        )}
                      >
                        <item.icon className="size-4 shrink-0" strokeWidth={1.8} aria-hidden="true" />
                        <span className="flex-1 truncate">{item.label}</span>
                        {item.label === "Today" && todayCount ? (
                          <span className="rounded-full bg-accent-subtle px-1.5 text-[11px] font-semibold text-accent-strong tabular-nums">{todayCount}</span>
                        ) : null}
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          );
        })}

        {project.projects.length >= 1 ? (
          collapsed ? (
            <button
              type="button"
              title="Pulse · All projects"
              aria-label="Pulse · All projects"
              disabled={pending}
              onClick={() => switchTo("all", "/projects")}
              className={cn("mx-auto mt-1 grid size-9 place-items-center rounded-[8px] text-ink-muted hover:bg-white hover:text-ink", (project.current === null || pathname === "/projects") && "bg-white text-ink", focus)}
            >
              <Layers className="size-4" strokeWidth={1.8} />
            </button>
          ) : (
            <button
              type="button"
              disabled={pending}
              onClick={() => switchTo("all", "/projects")}
              className={cn(
                "mt-1 flex h-8 w-full items-center gap-2 rounded-[7px] pl-8 text-left text-[13px] font-medium",
                project.current === null || pathname === "/projects" ? "bg-white text-ink shadow-[inset_0_0_0_1px_var(--line)]" : "text-ink-muted hover:bg-white/70 hover:text-ink",
                focus,
              )}
            >
              <Layers className="size-4" strokeWidth={1.8} aria-hidden="true" />
              Pulse · All projects
            </button>
          )
        ) : null}
      </nav>

      <div className={cn("shrink-0 border-t border-line py-3", collapsed ? "px-2" : "px-3")}>
        <Link
          href={settingsItem.href}
          title={collapsed ? settingsItem.label : undefined}
          aria-label={collapsed ? settingsItem.label : undefined}
          aria-current={isActive(pathname, settingsItem.href) ? "page" : undefined}
          className={cn(
            "flex h-8 items-center gap-2.5 rounded-[7px] text-[13px] font-medium transition-colors",
            collapsed ? "mx-auto size-9 justify-center" : "px-2.5",
            isActive(pathname, settingsItem.href) ? "bg-white text-ink shadow-[inset_0_0_0_1px_var(--line)]" : "text-ink-muted hover:bg-white/70 hover:text-ink",
            focus,
          )}
        >
          <settingsItem.icon className="size-4 shrink-0" strokeWidth={1.8} aria-hidden="true" />
          {collapsed ? null : settingsItem.label}
        </Link>
      </div>
    </aside>
  );
}
