"use client";

import Link from "next/link";
import { useState } from "react";

import { ProspectFilters, ProspectTable } from "@/components/prospect-table";
import { ProjectEditor, StatGrid, sourcingLine } from "@/components/projects";
import { Status } from "@/components/ui";
import type { ProjectData, ProspectRow } from "@/lib/queries";

export function ProjectView({
  project,
  rows,
  view,
  sort,
  q,
  campaigns,
  projects,
  apollo,
}: {
  project: ProjectData;
  rows: ProspectRow[];
  view: string;
  sort: string;
  q: string;
  campaigns: { id: string; name: string }[];
  projects: { id: string; name: string }[];
  apollo: boolean;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <div>
      <div className="flex flex-col gap-4 border-b border-line pb-6 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0 max-w-3xl">
          <Link href="/projects" className="text-[12px] text-ink-muted hover:text-ink">
            ← Projects
          </Link>
          <h1 className="mt-1 flex items-center gap-3 text-[28px] leading-[1.15] font-semibold tracking-[-0.035em]">
            {project.name}
            {!project.active ? <Status>paused</Status> : null}
          </h1>
          {project.description ? <p className="mt-2 text-[14px] leading-6 text-ink-muted">{project.description}</p> : null}
          <p className="mt-1 text-[12px] text-ink-faint">
            {sourcingLine(project)} ·{" "}
            <button type="button" className="font-medium text-accent-strong hover:underline" onClick={() => setEditing(!editing)}>
              Edit
            </button>{" "}
            ·{" "}
            <Link href={`/find?project=${project.id}`} className="font-medium text-accent-strong hover:underline">
              Find more
            </Link>
          </p>
        </div>
        <StatGrid stats={project.stats} />
      </div>

      {editing ? (
        <div className="border-b border-line py-6">
          <ProjectEditor project={project} campaigns={campaigns} onDone={() => setEditing(false)} />
        </div>
      ) : null}

      <ProspectFilters basePath={`/projects/${project.id}`} params={{ view, sort, q }} />
      <ProspectTable
        rows={rows}
        view={view}
        campaigns={campaigns}
        projects={projects}
        defaultCampaignId={project.campaign?.id}
        apollo={apollo}
        empty={
          view === "all" ? (
            <>
              No companies in this project yet.{" "}
              {project.audience ? "The hourly job sources from its audience within the hour, or " : ""}
              <Link href={`/find?project=${project.id}`} className="font-medium text-accent-strong hover:underline">
                find some
              </Link>{" "}
              or move them here from{" "}
              <Link href="/prospects?project=none" className="font-medium text-accent-strong hover:underline">
                Prospects
              </Link>
              .
            </>
          ) : (
            "Nothing in this view."
          )
        }
      />
      {rows.length >= 300 ? (
        <p className="pt-3 text-[12px] text-ink-faint">Showing the top 300. Narrow it with a view.</p>
      ) : null}
    </div>
  );
}
