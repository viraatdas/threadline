import type { Metadata } from "next";
import { Inter } from "next/font/google";
import { cookies } from "next/headers";
import type { ReactNode } from "react";

import "@/app/globals.css";

import { AppShell } from "@/components/shell";
import { SIDEBAR_COOKIE } from "@/components/shell/nav";
import { requireOwner } from "@/lib/auth";
import { currentProject } from "@/lib/current-project";
import { countTodayDrafts } from "@/lib/queries";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });

export const metadata: Metadata = {
  title: {
    default: "Outbound",
    template: "%s · Outbound",
  },
  description: "Find teams that need Macs, research them, and run email + LinkedIn sequences you approve.",
  robots: {
    index: false,
    follow: false,
  },
};

export const dynamic = "force-dynamic";

export default async function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  const session = await requireOwner();
  const ownerEmail = session.user?.email;

  if (!ownerEmail) {
    throw new Error("Owner session is missing an email address.");
  }

  const [project, todayCount, cookieStore] = await Promise.all([currentProject(), countTodayDrafts(), cookies()]);

  return (
    <html lang="en" className={inter.variable}>
      <body>
        <AppShell
          project={{ current: project.id, projects: project.projects }}
          ownerEmail={ownerEmail}
          ownerName={session.user?.name}
          sidebarCollapsed={cookieStore.get(SIDEBAR_COOKIE)?.value === "collapsed"}
          todayCount={todayCount}
        >
          {children}
        </AppShell>
      </body>
    </html>
  );
}
