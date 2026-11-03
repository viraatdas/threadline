import type { ReactNode } from "react";
import { Toaster } from "sonner";

import { MobileNav } from "@/components/shell/mobile-nav";
import type { ProjectChoice } from "@/components/shell/project-switcher";
import { Sidebar } from "@/components/shell/sidebar";
import { Topbar } from "@/components/shell/topbar";

interface AppShellProps {
  children: ReactNode;
  project: ProjectChoice;
  ownerEmail: string;
  ownerName?: string | null | undefined;
  sidebarCollapsed: boolean;
  todayCount: number;
}

export function AppShell({ children, project, ownerEmail, ownerName, sidebarCollapsed, todayCount }: AppShellProps) {
  return (
    <div className="flex min-h-screen bg-background text-ink">
      <Sidebar project={project} collapsed={sidebarCollapsed} todayCount={todayCount} />
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar project={project} ownerEmail={ownerEmail} ownerName={ownerName} />
        <main className="mx-auto w-full max-w-[1480px] flex-1 px-4 py-7 pb-24 sm:px-6 sm:py-8 lg:px-10 lg:pb-12">{children}</main>
      </div>
      <MobileNav />
      <Toaster position="bottom-right" toastOptions={{ className: "text-[13px]" }} />
    </div>
  );
}
