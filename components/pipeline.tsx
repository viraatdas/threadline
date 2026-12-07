"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { updatePersonAction } from "@/app/(app)/actions";
import { PageHeader } from "@/components/shell/page-header";
import { Button, Empty, Pills, Select, Status, cn, relativeTime, tableHead, tableRow } from "@/components/ui";
import { CHANNEL_LABELS, type Channel } from "@/lib/domain";
import type { PipelineData, PipelineState } from "@/lib/queries";

type PipelineView = PipelineState | "all" | "follow-up";

const VIEWS: { key: PipelineView; label: string }[] = [
  { key: "all", label: "Everyone" },
  { key: "needs-you", label: "Needs you" },
  { key: "follow-up", label: "Follow up" },
  { key: "waiting", label: "Waiting to launch" },
  { key: "in-sequence", label: "In sequence" },
  { key: "replied", label: "Replied" },
  { key: "closed", label: "Closed" },
];

const TONE: Record<PipelineState, "accent" | "blue" | "warning" | "neutral"> = {
  "needs-you": "warning",
  waiting: "neutral",
  "in-sequence": "blue",
  replied: "accent",
  closed: "neutral",
};

type Item = PipelineData["items"][number];

export function Pipeline({ data, view, showProject }: { data: PipelineData; view: PipelineView; showProject: boolean }) {
  const [q, setQ] = useState("");
  const [campaignId, setCampaignId] = useState("");
  const [channel, setChannel] = useState("");
  const campaigns = [...new Map(data.items.flatMap((item) => (item.campaign ? [[item.campaign.id, item.campaign.name] as const] : []))).entries()];
  const channels = [...new Set(data.items.flatMap((item) => [item.last?.channel, item.next?.channel].filter((value): value is Channel => Boolean(value))))];
  const needle = q.trim().toLowerCase();
  const matches = (item: Item) =>
    (!needle || [item.person.name, item.person.title, item.company?.name].some((value) => value?.toLowerCase().includes(needle))) &&
    (!campaignId || item.campaign?.id === campaignId) &&
    (!channel || item.last?.channel === channel || item.next?.channel === channel);
  const filtered = data.items.filter(matches);
  const items =
    view === "all"
      ? filtered
      : view === "follow-up"
        ? filtered.filter((item) => item.needsFollowUp)
        : filtered.filter((item) => item.state === view);
  const filtering = Boolean(needle || campaignId || channel);
  return (
    <div>
      <PageHeader
        title="Pipeline"
        description={
          <>
            Everyone you&apos;ve enrolled or written to: where they stand, what went out last and what&apos;s next. Open anyone to read
            the whole conversation and reply. Drafts wait for you on{" "}
            <Link href="/" className="font-medium text-accent-strong hover:underline">
              Today
            </Link>
            .
          </>
        }
      />

      {data.byProject.length ? (
        <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-[10px] border border-line bg-line sm:grid-cols-4 mt-6">
          {(() => {
            const total = data.byProject.reduce(
              (sum, row) => ({ enrolled: sum.enrolled + row.enrolled, contacted: sum.contacted + row.contacted, replied: sum.replied + row.replied, meetings: sum.meetings + row.meetings }),
              { enrolled: 0, contacted: 0, replied: 0, meetings: 0 },
            );
            return (
              [
                ["Enrolled", total.enrolled],
                ["Contacted", total.contacted],
                ["Replied", total.replied],
                ["Meetings", total.meetings],
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="bg-white px-4 py-3">
                <dt className="text-[12px] text-ink-muted">{label}</dt>
                <dd className="mt-0.5 text-[22px] font-semibold tracking-[-0.02em] tabular-nums">{value}</dd>
              </div>
            ));
          })()}
        </dl>
      ) : null}
      {showProject && data.byProject.length > 1 ? (
        <p className="mt-2 flex flex-wrap gap-x-6 text-[12px] text-ink-muted">
          {data.byProject.map((project) => (
            <span key={project.name}>
              <span className="font-medium text-ink">{project.name}</span> {project.enrolled} enrolled · {project.contacted} contacted · {project.replied} replied
            </span>
          ))}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3 pt-6 pb-4">
        <Pills
          label="Pipeline views"
          items={VIEWS.map((item) => ({
            href: item.key === "all" ? "/pipeline" : `/pipeline?view=${item.key}`,
            label: item.label,
            count:
              item.key === "all"
                ? filtered.length
                : item.key === "follow-up"
                  ? filtered.filter((row) => row.needsFollowUp).length
                  : filtered.filter((row) => row.state === item.key).length,
            active: view === item.key,
          }))}
        />
        <div className="flex flex-wrap items-center gap-2" role="search">
          <input
            value={q}
            onChange={(event) => setQ(event.target.value)}
            placeholder="Name, title or company"
            aria-label="Filter by name, title or company"
            className="h-8 w-52 rounded-[7px] border border-line bg-white px-2.5 text-[12px] outline-none placeholder:text-ink-faint focus:border-accent"
          />
          <Select aria-label="Campaign" value={campaignId} onChange={(event) => setCampaignId(event.target.value)} className="h-8 w-auto text-[12px]">
            <option value="">All campaigns</option>
            {campaigns.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </Select>
          <Select aria-label="Channel" value={channel} onChange={(event) => setChannel(event.target.value)} className="h-8 w-auto text-[12px]">
            <option value="">Any channel</option>
            {channels.map((value) => (
              <option key={value} value={value}>
                {CHANNEL_LABELS[value]}
              </option>
            ))}
          </Select>
          {filtering ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setQ("");
                setCampaignId("");
                setChannel("");
              }}
            >
              Clear
            </Button>
          ) : null}
        </div>
      </div>

      {items.length ? (
        <div className="overflow-x-auto rounded-[10px] border border-line">
          <table className="w-full min-w-[900px] border-collapse text-left text-[13px]">
            <thead className="bg-surface-subtle/70">
              <tr className={tableHead}>
                <th className="py-2.5 pr-4 pl-4">Person</th>
                <th className="py-2.5 pr-4">Campaign</th>
                <th className="w-52 py-2.5 pr-4">Where they are</th>
                <th className="w-40 py-2.5 pr-4">Last sent</th>
                <th className="w-40 py-2.5 pr-4">Next</th>
                <th className="w-40 py-2.5 pr-3" />
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <Row key={item.person.id} item={item} showProject={showProject} />
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty>
          {filtering ? (
            "No one matches these filters."
          ) : view === "all" ? (
            <>
              No one yet. Enroll people from a{" "}
              <Link href="/campaigns" className="font-medium text-accent-strong hover:underline">
                campaign
              </Link>
              &apos;s candidates.
            </>
          ) : (
            "No one here."
          )}
        </Empty>
      )}
    </div>
  );
}

function Row({ item, showProject }: { item: Item; showProject: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const { person, company, campaign, project } = item;
  const mark = (stage: "meeting" | "closed", done: string) =>
    startTransition(async () => {
      const result = await updatePersonAction(person.id, { stage });
      if (!result.ok) return void toast.error(result.error);
      toast.success(done);
      router.refresh();
    });
  return (
    <tr className={cn(tableRow, "last:border-b-0")}>
      <td className="max-w-[260px] py-3 pr-4 pl-4">
        <Link href={`/pipeline/${person.id}`} className="font-semibold text-ink hover:underline">
          {person.name}
        </Link>
        <p className="truncate text-[12px] text-ink-muted">{person.title ?? "No title"}</p>
        {company ? (
          <Link href={`/prospects/${company.id}`} className="text-[12px] text-ink-faint hover:text-ink hover:underline">
            {company.name}
          </Link>
        ) : null}
      </td>
      <td className="py-3 pr-4 text-[12px] text-ink-muted">
        {campaign ? (
          <>
            {showProject && project ? <p className="text-ink-faint">{project.name}</p> : null}
            <Link href={`/campaigns/${campaign.id}`} className="text-ink hover:underline">
              {campaign.name}
            </Link>
            <p className="text-ink-faint">
              {item.sent} of {campaign.steps} sent{campaign.active ? "" : " · not launched"}
            </p>
          </>
        ) : (
          <span className="text-ink-faint">—</span>
        )}
      </td>
      <td className="py-3 pr-4">
        <div className="flex flex-wrap items-center gap-1.5">
          <Status tone={TONE[item.state]}>{item.status}</Status>
          {item.followUpReason ? <Status tone="warning">{item.followUpReason}</Status> : null}
        </div>
        {person.repliedAt ? <p className="mt-0.5 text-[12px] text-ink-faint">replied {relativeTime(person.repliedAt)}</p> : null}
      </td>
      <td className="py-3 pr-4 text-[12px] text-ink-muted">
        {item.last ? (
          <>
            <p>{CHANNEL_LABELS[item.last.channel]}</p>
            <p className="text-ink-faint">{relativeTime(item.last.at)}</p>
          </>
        ) : (
          <span className="text-ink-faint">—</span>
        )}
      </td>
      <td className="py-3 pr-4 text-[12px] text-ink-muted">
        {item.next ? (
          <>
            <p>{CHANNEL_LABELS[item.next.channel]}</p>
            <p className="text-ink-faint">{campaign?.active ? (item.next.at ? relativeTime(item.next.at) : "—") : "after launch"}</p>
          </>
        ) : (
          <span className="text-ink-faint">—</span>
        )}
      </td>
      <td className="py-3 pr-3 text-right">
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          {item.needsFollowUp ? (
            <Link
              href={item.hasDraftOnToday ? "/" : `/pipeline/${person.id}`}
              className="rounded-[6px] border border-line bg-surface-subtle px-2.5 py-1 text-[12px] font-medium text-accent-strong hover:bg-line/50"
            >
              Follow up →
            </Link>
          ) : null}
          {item.slackUrl ? (
            <a
              href={item.slackUrl}
              target="_blank"
              rel="noreferrer"
              className="px-1.5 py-1 text-[12px] text-ink-muted hover:text-ink hover:underline"
            >
              Slack
            </a>
          ) : null}
          {person.stage === "replied" ? (
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => mark("meeting", `${person.name}: meeting booked`)}>
              Meeting booked
            </Button>
          ) : null}
          {person.stage === "active" || person.stage === "replied" || person.stage === "meeting" ? (
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => mark("closed", `${person.name}: closed`)}>
              {person.stage === "active" ? "Stop" : "Close"}
            </Button>
          ) : null}
        </div>
      </td>
    </tr>
  );
}
