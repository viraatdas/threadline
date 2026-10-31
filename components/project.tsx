"use client";

import { ExternalLink, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { saveProjectAction } from "@/app/(app)/actions";
import { CategoryList, StatGrid } from "@/components/categories";
import { Button, Empty, Field, Input, Section, Status, Textarea } from "@/components/ui";
import { CHANNEL_LABELS, type Product } from "@/lib/domain";
import type { ProjectData, ProjectRow } from "@/lib/queries";

export function Projects({ rows }: { rows: ProjectRow[] }) {
  const [creating, setCreating] = useState(false);
  return (
    <div>
      <div className="flex flex-col gap-4 border-b border-line pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div className="max-w-3xl">
          <h1 className="text-[28px] leading-[1.15] font-semibold tracking-[-0.035em]">Projects</h1>
          <p className="mt-2 text-[14px] leading-6 text-ink-muted">
            A project is one product you&apos;re selling. Its pitch drives research and drafts, and inside it are the
            categories of companies you sell to, their prospects, and the campaigns that reach them.
          </p>
        </div>
        {!creating ? (
          <Button onClick={() => setCreating(true)}>
            <Plus className="size-3.5" aria-hidden="true" />
            New project
          </Button>
        ) : null}
      </div>

      {creating ? (
        <div className="border-b border-line py-6">
          <ProductEditor onDone={() => setCreating(false)} />
        </div>
      ) : null}

      {rows.length ? (
        <ul className="divide-y divide-line">
          {rows.map((project) => (
            <li key={project.id} className="flex flex-col gap-4 py-6 lg:flex-row lg:items-start lg:justify-between">
              <div className="min-w-0 max-w-2xl">
                <h2 className="text-[18px] font-semibold">
                  <Link href={`/projects/${project.id}`} className="hover:underline">
                    {project.name}
                  </Link>
                </h2>
                <p className="mt-1 line-clamp-2 text-[13px] leading-6 text-ink-muted">{project.pitch.split("\n")[0]}</p>
                <p className="mt-1 text-[12px] text-ink-faint">
                  {project.categories} {project.categories === 1 ? "category" : "categories"} ·{" "}
                  <Link href={`/projects/${project.id}`} className="font-medium text-accent-strong hover:underline">
                    Open →
                  </Link>
                </p>
              </div>
              <StatGrid stats={project.stats} />
            </li>
          ))}
        </ul>
      ) : (
        <Empty>No projects yet.</Empty>
      )}
    </div>
  );
}

export function ProjectView({ data, campaigns }: { data: ProjectData; campaigns: { id: string; name: string }[] }) {
  const { project } = data;
  const [editing, setEditing] = useState(false);
  return (
    <div>
      <div className="flex flex-col gap-4 border-b border-line pb-6 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0 max-w-3xl">
          <Link href="/projects" className="text-[12px] text-ink-muted hover:text-ink">
            ← Projects
          </Link>
          <h1 className="mt-1 text-[28px] leading-[1.15] font-semibold tracking-[-0.035em]">{project.name}</h1>
          <p className="mt-2 flex flex-wrap gap-x-3 text-[13px] text-ink-muted">
            <a href={project.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-ink">
              {project.url.replace(/^https?:\/\//, "").replace(/\/$/, "")}
              <ExternalLink className="size-3" aria-hidden="true" />
            </a>
            <Link href="/prospects" className="font-medium text-accent-strong hover:underline">
              All prospects →
            </Link>
          </p>
        </div>
        <StatGrid stats={data.stats} />
      </div>

      <Section
        title="What you're selling"
        description="Research scores every company in this project against this, and every draft is written from it."
        action={
          !editing ? (
            <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
              Edit
            </Button>
          ) : null
        }
      >
        {editing ? (
          <ProductEditor project={project} onDone={() => setEditing(false)} />
        ) : (
          <div className="grid gap-6 text-[13px] leading-6 lg:grid-cols-2">
            <div>
              <h3 className="text-[12px] font-medium text-ink-muted">Pitch</h3>
              <p className="mt-1 whitespace-pre-line">{project.pitch}</p>
            </div>
            <div>
              <h3 className="text-[12px] font-medium text-ink-muted">Ideal customer</h3>
              <p className="mt-1 whitespace-pre-line">{project.icp}</p>
            </div>
          </div>
        )}
      </Section>

      <CategoryList projectId={project.id} categories={data.categories} unassigned={data.unassigned} campaigns={campaigns} />

      <Section
        title={`Campaigns (${data.campaigns.length})`}
        description="The sequences that reach this project's prospects. Each category enrolls into one by default."
        action={
          <Link href="/campaigns" className="text-[13px] font-medium text-accent-strong hover:underline">
            Edit campaigns →
          </Link>
        }
      >
        {data.campaigns.length ? (
          <ul className="divide-y divide-line border-y border-line">
            {data.campaigns.map((campaign) => (
              <li key={campaign.id} className="flex flex-col gap-3 py-4 lg:flex-row lg:items-center lg:justify-between">
                <div className="min-w-0">
                  <p className="flex items-center gap-3 text-[14px] font-medium">
                    <Link href={`/campaigns/${campaign.id}`} className="hover:underline">
                      {campaign.name}
                    </Link>
                    {!campaign.active ? <Status>paused</Status> : null}
                  </p>
                  <p className="mt-0.5 text-[12px] text-ink-faint">
                    {campaign.steps.map((step, index) => `${index === 0 ? "Day 0" : `+${step.waitDays}d`} ${CHANNEL_LABELS[step.channel]}`).join(" · ")}
                  </p>
                </div>
                <dl className="grid shrink-0 grid-cols-4 gap-4 text-right text-[12px] text-ink-muted">
                  {(
                    [
                      ["Enrolled", campaign.enrolled],
                      ["Active", campaign.inSequence],
                      ["Sent", campaign.sent],
                      ["Replied", campaign.replied],
                    ] as const
                  ).map(([label, value]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd className="text-[15px] font-semibold text-ink tabular-nums">{value}</dd>
                    </div>
                  ))}
                </dl>
              </li>
            ))}
          </ul>
        ) : (
          <Empty>
            No campaigns in this project yet. <Link href="/campaigns" className="font-medium text-accent-strong hover:underline">Create one</Link>.
          </Empty>
        )}
      </Section>
    </div>
  );
}

function ProductEditor({ project, onDone }: { project?: Product & { id: string }; onDone: () => void }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [form, setForm] = useState<Product>({
    name: project?.name ?? "",
    url: project?.url ?? "",
    pitch: project?.pitch ?? "",
    icp: project?.icp ?? "",
  });
  return (
    <form
      className="grid max-w-3xl gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        startTransition(async () => {
          const result = await saveProjectAction({ ...form, ...(project ? { id: project.id } : {}) });
          if (!result.ok) return void toast.error(result.error);
          toast.success(project ? "Saved" : "Project created");
          onDone();
          if (project) router.refresh();
          else router.push(`/projects/${result.data}`);
        });
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Product">
          <Input value={form.name} required maxLength={80} onChange={(event) => setForm({ ...form, name: event.target.value })} />
        </Field>
        <Field label="URL">
          <Input value={form.url} required type="url" onChange={(event) => setForm({ ...form, url: event.target.value })} placeholder="https://" />
        </Field>
      </div>
      <Field label="Pitch" hint="What it is, what it costs, why it's better. Facts the drafts can use.">
        <Textarea rows={6} value={form.pitch} required maxLength={2000} onChange={(event) => setForm({ ...form, pitch: event.target.value })} />
      </Field>
      <Field label="Ideal customer" hint="Who buys and which titles to contact. Research reads this to score fit.">
        <Textarea rows={4} value={form.icp} required maxLength={2000} onChange={(event) => setForm({ ...form, icp: event.target.value })} />
      </Field>
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={pending}>
          {project ? "Save" : "Create project"}
        </Button>
        <Button variant="ghost" disabled={pending} onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
