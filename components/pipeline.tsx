"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";

import { updatePersonAction } from "@/app/(app)/actions";
import { Button, Empty, Status, cn, relativeTime } from "@/components/ui";
import { CHANNEL_LABELS } from "@/lib/domain";
import type { PipelineData, PipelineState } from "@/lib/queries";

const VIEWS: { key: PipelineState | "all"; label: string }[] = [
  { key: "all", label: "Everyone" },
  { key: "needs-you", label: "Needs you" },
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

export function Pipeline({ data, view, showProject }: { data: PipelineData; view: PipelineState | "all"; showProject: boolean }) {
  const items = view === "all" ? data.items : data.items.filter((item) => item.state === view);
  return (
    <div>
      <div className="border-b border-line pb-6">
        <h1 className="text-[28px] leading-[1.15] font-semibold tracking-[-0.035em]">Pipeline</h1>
        <p className="mt-2 max-w-3xl text-[14px] leading-6 text-ink-muted">
          Everyone you&apos;ve enrolled or written to, in one place: where they stand, what went out last and what&apos;s next.
          Open anyone to read the whole conversation and reply. Drafts wait for you on{" "}
          <Link href="/" className="font-medium text-accent-strong hover:underline">
            Today
          </Link>
          .
        </p>
        {data.byProject.length ? (
          <dl className="mt-4 flex flex-wrap gap-x-8 gap-y-3 text-[12px] text-ink-muted">
            {data.byProject.map((project) => (
              <div key={project.name}>
                {showProject ? <dt className="font-medium text-ink">{project.name}</dt> : null}
                <dd className="tabular-nums">
                  {project.enrolled} enrolled · {project.contacted} contacted · {project.replied} replied · {project.meetings}{" "}
                  {project.meetings === 1 ? "meeting" : "meetings"}
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
      </div>

      <nav aria-label="Pipeline views" className="flex flex-wrap gap-1 py-4">
        {VIEWS.map((item) => {
          const count = item.key === "all" ? data.items.length : data.counts[item.key];
          return (
            <Link
              key={item.key}
              href={item.key === "all" ? "/pipeline" : `/pipeline?view=${item.key}`}
              aria-current={view === item.key ? "page" : undefined}
              className={cn(
                "rounded-[6px] px-2.5 py-1.5 text-[12px] font-medium",
                view === item.key ? "bg-ink text-white" : "text-ink-muted hover:bg-surface-subtle hover:text-ink",
              )}
            >
              {item.label} <span className="tabular-nums opacity-70">{count}</span>
            </Link>
          );
        })}
      </nav>

      {items.length ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-line text-[12px] text-ink-muted">
                <th className="py-2 pr-4 font-medium">Person</th>
                <th className="py-2 pr-4 font-medium">Campaign</th>
                <th className="w-52 py-2 pr-4 font-medium">Where they are</th>
                <th className="w-44 py-2 pr-4 font-medium">Last sent</th>
                <th className="w-44 py-2 pr-4 font-medium">Next</th>
                <th className="w-40 py-2 font-medium" />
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
          {view === "all" ? (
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
    <tr className="border-b border-line align-top">
      <td className="max-w-[260px] py-3 pr-4">
        <Link href={`/pipeline/${person.id}`} className="font-medium text-ink hover:underline">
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
        <Status tone={TONE[item.state]}>{item.status}</Status>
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
      <td className="py-3 text-right">
        <div className="flex flex-wrap justify-end gap-1.5">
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
