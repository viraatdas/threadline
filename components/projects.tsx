"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { deleteProjectAction, saveProjectAction } from "@/app/(app)/actions";
import { Button, Empty, Field, Input, Select, Status, Textarea, relativeTime } from "@/components/ui";
import type { ProjectData, ProjectsData } from "@/lib/queries";

type Stats = ProjectsData["unassigned"];
type Option = { id: string; name: string };

export function Projects({ data, campaigns }: { data: ProjectsData; campaigns: Option[] }) {
  const [creating, setCreating] = useState(data.projects.length === 0);
  return (
    <div>
      <div className="flex flex-col gap-4 border-b border-line pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div className="max-w-3xl">
          <h1 className="text-[28px] leading-[1.15] font-semibold tracking-[-0.035em]">Projects</h1>
          <p className="mt-2 text-[14px] leading-6 text-ink-muted">
            Each project is one kind of company you sell to. Inside it: the prospects, how big they are and how recently
            they raised, who decides, and how far each one has got. Give a project an audience and the hourly job keeps
            it stocked.
          </p>
        </div>
        {!creating ? (
          <Button variant="primary" onClick={() => setCreating(true)}>
            <Plus className="size-3.5" aria-hidden="true" />
            New project
          </Button>
        ) : null}
      </div>

      {creating ? (
        <div className="border-b border-line py-6">
          <ProjectEditor campaigns={campaigns} onDone={() => setCreating(false)} />
        </div>
      ) : null}

      {data.projects.length ? (
        <ul className="divide-y divide-line">
          {data.projects.map((project) => (
            <li key={project.id} className="flex flex-col gap-4 py-6 lg:flex-row lg:items-start lg:justify-between">
              <div className="min-w-0 max-w-2xl">
                <h2 className="flex items-center gap-3 text-[16px] font-semibold">
                  <Link href={`/projects/${project.id}`} className="hover:underline">
                    {project.name}
                  </Link>
                  {!project.active ? <Status>paused</Status> : null}
                </h2>
                {project.description ? <p className="mt-1 line-clamp-2 text-[13px] leading-6 text-ink-muted">{project.description}</p> : null}
                <p className="mt-1 text-[12px] text-ink-faint">{sourcingLine(project)}</p>
              </div>
              <StatGrid stats={project.stats} />
            </li>
          ))}
        </ul>
      ) : creating ? null : (
        <Empty>No projects yet. Create one to group prospects by the kind of company they are.</Empty>
      )}

      <ul className="divide-y divide-line border-t border-line">
        <li className="flex flex-col gap-4 py-5 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <Link href="/prospects?project=none" className="text-[14px] font-medium hover:underline">
              No project
            </Link>
            <p className="text-[12px] text-ink-faint">Companies from Find, X and imports that aren&apos;t filed yet. Select them there and Move.</p>
          </div>
          <StatGrid stats={data.unassigned} />
        </li>
        <li className="flex items-center justify-between py-5">
          <Link href="/prospects" className="text-[14px] font-medium hover:underline">
            All prospects
          </Link>
          <span className="text-[13px] text-ink-muted tabular-nums">{data.total} companies</span>
        </li>
      </ul>
    </div>
  );
}

export function sourcingLine(project: { audience: string | null; active: boolean; sourcedAt: string | null; campaign: Option | null }) {
  const sourcing = project.audience
    ? `Sources YC companies matching “${project.audience}”${project.active ? (project.sourcedAt ? `, last ${relativeTime(project.sourcedAt)}` : ", first run within the hour") : " (paused)"}`
    : "No audience: add companies from Find or move them here";
  return `${sourcing} · Sequence: ${project.campaign?.name ?? "none set"}`;
}

export function StatGrid({ stats }: { stats: Stats }) {
  return (
    <dl className="grid shrink-0 grid-cols-5 gap-4 text-right text-[12px] text-ink-muted">
      {(
        [
          ["Companies", stats.companies],
          ["Fit 60+", stats.goodFit],
          ["With people", stats.withPeople],
          ["Contacted", stats.contacted],
          ["Replied", stats.replied],
        ] as const
      ).map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd className="text-[16px] font-semibold text-ink tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ProjectEditor({ project, campaigns, onDone }: { project?: ProjectData; campaigns: Option[]; onDone: () => void }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [form, setForm] = useState({
    name: project?.name ?? "",
    description: project?.description ?? "",
    audience: project?.audience ?? "",
    campaignId: project?.campaign?.id ?? campaigns[0]?.id ?? "",
    active: project?.active ?? true,
  });

  const save = () =>
    startTransition(async () => {
      const result = await saveProjectAction({ ...form, ...(project ? { id: project.id } : {}) });
      if (!result.ok) return void toast.error(result.error);
      toast.success(project ? "Saved" : "Project created");
      onDone();
      if (project) router.refresh();
      else router.push(`/projects/${result.data}`);
    });

  const remove = () =>
    startTransition(async () => {
      if (!project) return;
      const result = await deleteProjectAction(project.id);
      if (!result.ok) return void toast.error(result.error);
      toast.success("Project deleted. Its companies are under No project.");
      router.push("/projects");
    });

  return (
    <form
      className="grid max-w-3xl gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <Field label="Name">
        <Input value={form.name} required maxLength={120} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="iOS teams on GitHub Actions" />
      </Field>
      <Field label="Who it's for" hint="Optional. What these companies have in common and why they'd want Offstage.">
        <Textarea rows={2} value={form.description} maxLength={1000} onChange={(event) => setForm({ ...form, description: event.target.value })} />
      </Field>
      <Field
        label="Audience"
        hint="Optional. YC directory phrases, comma-separated, matched against each company's description, industry and tags. Once a day the hourly job adds new matches here, researches them, and looks up size, funding and people for good fits. It never enrolls anyone."
      >
        <Input value={form.audience} maxLength={500} onChange={(event) => setForm({ ...form, audience: event.target.value })} placeholder="ios, mobile app, react native" />
      </Field>
      <div className="grid gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
        <Field label="Sequence" hint="The campaign Enroll picks by default for this project.">
          <Select value={form.campaignId} onChange={(event) => setForm({ ...form, campaignId: event.target.value })}>
            <option value="">None</option>
            {campaigns.map((campaign) => (
              <option key={campaign.id} value={campaign.id}>
                {campaign.name}
              </option>
            ))}
          </Select>
        </Field>
        <label className="flex h-9 items-center gap-2 text-[13px]">
          <input type="checkbox" checked={form.active} onChange={(event) => setForm({ ...form, active: event.target.checked })} className="accent-[var(--accent)]" />
          Keep sourcing
        </label>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" disabled={pending}>
          {project ? "Save" : "Create project"}
        </Button>
        <Button variant="ghost" disabled={pending} onClick={onDone}>
          Cancel
        </Button>
        {project ? (
          confirmDelete ? (
            <Button variant="danger" disabled={pending} onClick={remove}>
              Delete “{project.name}”
            </Button>
          ) : (
            <Button variant="ghost" disabled={pending} onClick={() => setConfirmDelete(true)}>
              Delete project
            </Button>
          )
        ) : null}
      </div>
    </form>
  );
}
