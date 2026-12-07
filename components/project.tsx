"use client";

import { Activity, ExternalLink, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { saveProjectAction, setProjectAction } from "@/app/(app)/actions";
import { CategoryList, StatGrid } from "@/components/categories";
import { PageHeader } from "@/components/shell/page-header";
import { Button, Chip, Empty, Field, Input, Section, Status, Textarea } from "@/components/ui";
import { CHANNEL_LABELS, type Product } from "@/lib/domain";
import type { ProjectData, PulseData, PulseEvent } from "@/lib/queries";

function relativeTime(date: Date | string | null): string {
  if (!date) return "No activity yet";
  const ms = Date.now() - new Date(date).getTime();
  if (ms < 60_000) return "just now";
  const mins = Math.floor(ms / 60_000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

const EVENT_BADGE: Record<PulseEvent["kind"], { label: string; tone: "accent" | "blue" | "danger" | "neutral" }> = {
  reply: { label: "Reply", tone: "blue" },
  draft: { label: "Draft", tone: "accent" },
  sent: { label: "Sent", tone: "neutral" },
  failed: { label: "Failed", tone: "danger" },
};

export function Projects({ pulse, startCreating = false }: { pulse: PulseData; startCreating?: boolean }) {
  const router = useRouter();
  const [creating, setCreating] = useState(startCreating);
  const [pending, startTransition] = useTransition();
  const { projects: rows, recentEvents, summary } = pulse;

  const jumpTo = (projectId: string, href: string) =>
    startTransition(async () => {
      const result = await setProjectAction(projectId);
      if (!result.ok) return void toast.error(result.error);
      router.push(href);
      router.refresh();
    });

  return (
    <div>
      <PageHeader
        title="Pulse · All projects"
        description="Live health, drafts waiting for approval, unanswered replies, and recent outbound activity across every project."
        action={
          !creating ? (
            <Button onClick={() => setCreating(true)}>
              <Plus className="size-3.5" aria-hidden="true" />
              New project
            </Button>
          ) : null
        }
      />

      {creating ? (
        <div className="border-b border-line py-6">
          <ProductEditor onDone={() => setCreating(false)} />
        </div>
      ) : null}

      <dl className="grid grid-cols-2 gap-4 border-b border-line py-5 sm:grid-cols-4">
        <div>
          <dt className="text-[12px] text-ink-muted">Needs you</dt>
          <dd className="mt-0.5 text-[24px] font-semibold tracking-[-0.02em] tabular-nums">
            {summary.needsYou}
          </dd>
          <p className="text-[12px] text-ink-faint">
            {summary.drafts} {summary.drafts === 1 ? "draft" : "drafts"} · {summary.unansweredReplies}{" "}
            {summary.unansweredReplies === 1 ? "reply" : "replies"}
            {summary.followUps > 0 ? ` · ${summary.followUps} ${summary.followUps === 1 ? "follow-up" : "follow-ups"}` : ""}
          </p>
        </div>
        <div>
          <dt className="text-[12px] text-ink-muted">Sent (7d)</dt>
          <dd className="mt-0.5 text-[24px] font-semibold tracking-[-0.02em] tabular-nums">{summary.sent7d}</dd>
          <p className="text-[12px] text-ink-faint">across {summary.projects} {summary.projects === 1 ? "project" : "projects"}</p>
        </div>
        <div>
          <dt className="text-[12px] text-ink-muted">Replies (7d)</dt>
          <dd className="mt-0.5 text-[24px] font-semibold tracking-[-0.02em] tabular-nums">{summary.replied7d}</dd>
          <p className="text-[12px] text-ink-faint">inbound responses</p>
        </div>
        <div>
          <dt className="text-[12px] text-ink-muted">Active campaigns</dt>
          <dd className="mt-0.5 text-[24px] font-semibold tracking-[-0.02em] tabular-nums">{summary.activeCampaigns}</dd>
          <p className="text-[12px] text-ink-faint">{summary.companies} companies tracked</p>
        </div>
      </dl>

      {rows.length ? (
        <ul className="divide-y divide-line">
          {rows.map((project) => {
            const p = project.pulse;
            return (
              <li key={project.id} className="flex flex-col gap-4 py-6">
                <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                  <div className="min-w-0 max-w-2xl">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <h2 className="text-[18px] font-semibold">
                        <Link href={`/projects/${project.id}`} className="hover:underline">
                          {project.name}
                        </Link>
                      </h2>
                      {p.status === "needs_you" ? (
                        <Status tone="accent">{p.needsYou} need you</Status>
                      ) : p.status === "active" ? (
                        <Status tone="blue">active</Status>
                      ) : (
                        <Status>quiet</Status>
                      )}
                      <span className="text-[12px] text-ink-faint">{relativeTime(p.lastActivityAt)}</span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-[13px] leading-6 text-ink-muted">{project.pitch.split("\n")[0]}</p>
                    <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12px]">
                      {p.drafts > 0 ? (
                        <button
                          type="button"
                          disabled={pending}
                          onClick={() => jumpTo(project.id, "/")}
                          className="font-medium text-accent-strong hover:underline"
                        >
                          Review {p.drafts} {p.drafts === 1 ? "draft" : "drafts"} →
                        </button>
                      ) : null}
                      {p.unansweredReplies > 0 ? (
                        <button
                          type="button"
                          disabled={pending}
                          onClick={() => jumpTo(project.id, "/pipeline?view=needs-you")}
                          className="font-medium text-accent-strong hover:underline"
                        >
                          Answer {p.unansweredReplies} {p.unansweredReplies === 1 ? "reply" : "replies"} →
                        </button>
                      ) : null}
                      {p.followUps > 0 ? (
                        <button
                          type="button"
                          disabled={pending}
                          onClick={() => jumpTo(project.id, "/pipeline?view=follow-up")}
                          className="font-medium text-warning hover:underline"
                        >
                          Follow up ({p.followUps}) →
                        </button>
                      ) : null}
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => jumpTo(project.id, `/projects/${project.id}`)}
                        className="font-medium text-ink-muted hover:text-ink hover:underline"
                      >
                        Open project ({project.categories} {project.categories === 1 ? "persona" : "personas"}) →
                      </button>
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => jumpTo(project.id, "/find")}
                        className="text-ink-faint hover:text-ink hover:underline"
                      >
                        Find →
                      </button>
                    </div>
                  </div>
                  <dl className="grid shrink-0 grid-cols-5 gap-4 text-right text-[12px] text-ink-muted">
                    <div>
                      <dt>Companies</dt>
                      <dd className="text-[15px] font-semibold text-ink tabular-nums">{project.stats.companies}</dd>
                    </div>
                    <div>
                      <dt>Campaigns</dt>
                      <dd className="text-[15px] font-semibold text-ink tabular-nums">
                        {p.activeCampaigns}/{p.totalCampaigns}
                      </dd>
                    </div>
                    <div>
                      <dt>Sent 7d</dt>
                      <dd className="text-[15px] font-semibold text-ink tabular-nums">{p.sent7d}</dd>
                    </div>
                    <div>
                      <dt>Replied</dt>
                      <dd className="text-[15px] font-semibold text-ink tabular-nums">
                        {project.stats.replied}
                        {p.replyRate !== null ? <span className="ml-1 text-[11px] font-normal text-ink-faint">({p.replyRate}%)</span> : null}
                      </dd>
                    </div>
                    <div>
                      <dt>Drafts</dt>
                      <dd className="text-[15px] font-semibold text-ink tabular-nums">{p.drafts}</dd>
                    </div>
                  </dl>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <Empty>No projects yet.</Empty>
      )}

      <Section
        title="Recent pulse"
        description="Latest replies, pending drafts, and sends across all projects."
        action={
          <span className="inline-flex items-center gap-1.5 text-[12px] text-ink-faint">
            <Activity className="size-3.5" aria-hidden="true" />
            All projects
          </span>
        }
      >
        {recentEvents.length ? (
          <ul className="divide-y divide-line border-y border-line">
            {recentEvents.map((event) => {
              const badge = EVENT_BADGE[event.kind];
              const href = event.kind === "draft" ? "/" : `/pipeline/${event.personId}`;
              return (
                <li key={event.id} className="flex flex-col gap-1.5 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-[13px]">
                      <Status tone={badge.tone}>{badge.label}</Status>
                      <Chip>{event.projectName}</Chip>
                      <Link href={href} className="font-medium text-ink hover:underline">
                        {event.personName}
                      </Link>
                      {event.companyName ? <span className="text-ink-muted">· {event.companyName}</span> : null}
                      <span className="text-[12px] text-ink-faint">{CHANNEL_LABELS[event.channel]}</span>
                    </div>
                    <p className="mt-0.5 truncate text-[12px] text-ink-muted">
                      {event.subject ? <span className="font-medium text-ink">{event.subject} — </span> : null}
                      {event.preview}
                    </p>
                  </div>
                  <span className="shrink-0 text-[12px] text-ink-faint tabular-nums">{relativeTime(event.at)}</span>
                </li>
              );
            })}
          </ul>
        ) : (
          <Empty>No recent outbound activity across projects yet.</Empty>
        )}
      </Section>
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
          <Link href="/projects" className="text-[12px] font-medium text-ink-muted hover:text-ink">
            ← All projects
          </Link>
          <h1 className="mt-1 text-[26px] leading-[1.15] font-semibold tracking-[-0.03em]">{project.name}</h1>
          <p className="mt-2 flex flex-wrap gap-x-3 text-[13px] text-ink-muted">
            <a href={project.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-ink">
              {project.url.replace(/^https?:\/\//, "").replace(/\/$/, "")}
              <ExternalLink className="size-3" aria-hidden="true" />
            </a>
            <Link href="/find" className="font-medium text-accent-strong hover:underline">
              Companies in Find →
            </Link>
            <Link href="/people" className="font-medium text-accent-strong hover:underline">
              People →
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
        description="The sequences that reach this project's prospects. Each persona enrolls into one by default."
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
