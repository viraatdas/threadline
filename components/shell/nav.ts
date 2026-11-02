import { FolderKanban, Inbox, Radar, Send, Settings2, SquareKanban, Users } from "lucide-react";

export const navigation = [
  { label: "Today", href: "/", icon: Inbox },
  { label: "Find", href: "/find", icon: Radar },
  { label: "Projects", href: "/projects", icon: FolderKanban },
  { label: "People", href: "/people", icon: Users },
  { label: "Pipeline", href: "/pipeline", icon: SquareKanban },
  { label: "Campaigns", href: "/campaigns", icon: Send },
  { label: "Settings", href: "/settings", icon: Settings2 },
] as const;

// Categories, prospects and company pages live under Projects.
export const isActive = (pathname: string, href: string) =>
  href === "/"
    ? pathname === "/"
    : pathname.startsWith(href) || (href === "/projects" && (pathname.startsWith("/categories") || pathname.startsWith("/prospects")));
