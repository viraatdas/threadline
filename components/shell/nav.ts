import { Inbox, LayoutGrid, Radar, Send, Settings2, SquareKanban, Users } from "lucide-react";

// Everything inside a project, in the order work happens.
export const projectNavigation = [
  { label: "Overview", href: "/projects", icon: LayoutGrid },
  { label: "Today", href: "/", icon: Inbox },
  { label: "Find", href: "/find", icon: Radar },
  { label: "People", href: "/people", icon: Users },
  { label: "Pipeline", href: "/pipeline", icon: SquareKanban },
  { label: "Campaigns", href: "/campaigns", icon: Send },
] as const;

// "collapsed" hides the sidebar down to icons; read on the server so the
// first paint is already right.
export const SIDEBAR_COOKIE = "threadline-sidebar";

export const settingsItem = { label: "Settings", href: "/settings", icon: Settings2 } as const;

// Phones get the daily pages; Overview is a tap away from the project name.
export const mobileNavigation = [...projectNavigation.slice(1), settingsItem];

// The project's overview is /projects/<id>; its personas live under it, and
// company pages under Find.
export const isActive = (pathname: string, href: string) =>
  href === "/"
    ? pathname === "/"
    : href === "/projects"
      ? pathname.startsWith("/projects") || pathname.startsWith("/categories")
      : href === "/find"
        ? pathname.startsWith("/find") || pathname.startsWith("/prospects")
        : pathname.startsWith(href);

export const pageLabel = (pathname: string) =>
  [...projectNavigation, settingsItem].find((item) => isActive(pathname, item.href))?.label ?? null;
