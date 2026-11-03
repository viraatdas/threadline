"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { enrollAction, findEmailsAction } from "@/app/(app)/actions";
import { PersonLinks, ProjectChips } from "@/components/contact";
import { ScoreBreakdown } from "@/components/score-breakdown";
import { PageHeader } from "@/components/shell/page-header";
import { Button, Chip, Empty, Pills, Select, Status, cn, relativeTime, tableHead, tableRow } from "@/components/ui";
import { describeInTouch } from "@/lib/domain";
import type { PeopleData, PersonRow } from "@/lib/queries";
import { STAKEHOLDER_LABELS } from "@/lib/rank";

const VIEWS = [
  { key: "best", label: "Best next" },
  { key: "active", label: "In sequence" },
  { key: "replied", label: "Replied" },
  { key: "held", label: "Already in touch" },
  { key: "shared", label: "In several projects" },
  { key: "closed", label: "Closed" },
  { key: "all", label: "All" },
] as const;

const MAX_BATCH = 25;

export function People({
  data,
  q,
  campaigns,
  apollo,
  lastFill,
  projectId,
  multiProject,
  personas,
  persona,
}: {
  data: PeopleData;
  q: string;
  personas: { id: string; name: string }[];
  persona: string;
  campaigns: { id: string; name: string }[];
  apollo: boolean;
  lastFill: { at: string; sourced: number; researched: number; enriched?: number; peopleFound: number; emails: number } | null;
  projectId: string | null;
  multiProject: boolean;
}) {
  const href = (patch: { view?: string; persona?: string }) => {
    const search = new URLSearchParams();
    const nextView = patch.view ?? data.view;
    const nextPersona = patch.persona ?? persona;
    if (nextView !== "best") search.set("view", nextView);
    if (nextPersona) search.set("persona", nextPersona);
    if (q) search.set("q", q);
    return search.toString() ? `/people?${search}` : "/people";
  };
  return (
    <div>
      <PageHeader
        title="People"
        description={
          <>
            Everyone you could reach, best first. A score is the company&apos;s fit × how close their role is to the decision
            × how you can reach them, adjusted by who has replied so far. Click any score to see how it&apos;s worked out.
            {lastFill ? (
              <span className="mt-1 block text-[12px] text-ink-faint">
                Hourly fill {relativeTime(lastFill.at)}: +{lastFill.sourced} companies, {lastFill.researched} researched,{" "}
                {lastFill.enriched ? `${lastFill.enriched} sized up, ` : ""}
                {lastFill.peopleFound} people found, {lastFill.emails} emails from Apollo.
              </span>
            ) : null}
          </>
        }
        action={
          <Link href="/find?tab=sources" className="text-[13px] font-medium text-accent-strong hover:underline">
            Find more companies →
          </Link>
        }
      />

      <div className="flex flex-wrap items-center justify-between gap-3 pt-5">
        {personas.length ? (
          <nav aria-label="Personas" className="flex flex-wrap gap-1.5">
            {[{ id: "", name: "All personas" }, ...personas].map((option) => (
              <Link
                key={option.id || "all"}
                href={href({ persona: option.id })}
                aria-current={persona === option.id ? "page" : undefined}
                className={cn(
                  "inline-flex h-7 items-center rounded-full border px-3 text-[12px] font-medium transition-colors",
                  persona === option.id ? "border-ink bg-ink text-white" : "border-line bg-white text-ink-muted hover:border-line-strong hover:text-ink",
                )}
              >
                {option.name}
              </Link>
            ))}
          </nav>
        ) : (
          <span />
        )}
        <form action="/people" className="flex items-center gap-2" role="search">
          {data.view !== "best" ? <input type="hidden" name="view" value={data.view} /> : null}
          {persona ? <input type="hidden" name="persona" value={persona} /> : null}
          <input
            name="q"
            defaultValue={q}
            placeholder="Name, title or company"
            aria-label="Search people"
            className="h-8 w-60 rounded-[7px] border border-line bg-white px-2.5 text-[12px] outline-none placeholder:text-ink-faint focus:border-accent"
          />
        </form>
      </div>
      <div className="py-4">
        <Pills
          label="People views"
          items={VIEWS.filter((item) => item.key !== "shared" || multiProject).map((item) => ({ href: href({ view: item.key }), label: item.label, active: data.view === item.key }))}
        />
      </div>

      <PeopleTable
        rows={data.rows}
        campaigns={campaigns}
        apollo={apollo}
        projectId={projectId}
        empty={
          data.view === "best" ? (
            <>
              No one to contact yet. Research companies on{" "}
              <Link href="/find" className="font-medium text-accent-strong hover:underline">Find</Link> and find
              their people, or give a project an audience and the hourly job will do it.
            </>
          ) : (
            "No one here."
          )
        }
      />
      {data.total > data.rows.length ? (
        <p className="mt-3 text-[12px] text-ink-faint">
          Showing the top {data.rows.length} of {data.total}. Search to narrow it down.
        </p>
      ) : null}

      <Learning learning={data.learning} />
    </div>
  );
}

export function PeopleTable({
  rows,
  campaigns,
  apollo,
  empty,
  defaultCampaignId,
  projectId = null,
}: {
  rows: PersonRow[];
  campaigns: { id: string; name: string }[];
  apollo: boolean;
  empty: React.ReactNode;
  defaultCampaignId?: string;
  // The project in view; people also in other projects say so. null = all.
  projectId?: string | null;
}) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [campaignId, setCampaignId] = useState(defaultCampaignId ?? campaigns[0]?.id ?? "");
  const [pending, startTransition] = useTransition();
  const ids = [...selected];
  const allSelected = rows.length > 0 && rows.every((row) => selected.has(row.id));
  const tooMany = selected.size > MAX_BATCH;

  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const enroll = () =>
    startTransition(async () => {
      const result = await enrollAction(ids, campaignId);
      if (!result.ok) return void toast.error(result.error);
      if (result.message) toast.warning(result.message);
      else
        toast.success(
          `Enrolled ${result.data.enrolled}. ${
            result.data.waiting
              ? `${result.data.drafted ? "Some drafts are on Today; the rest" : "Drafts"} follow once their recent LinkedIn posts are read (a few minutes).`
              : result.data.drafted
                ? "Drafts are on Today."
                : "They wait in the campaign until it launches."
          }`,
        );
      setSelected(new Set());
      router.refresh();
    });

  const findEmails = () =>
    startTransition(async () => {
      const result = await findEmailsAction(ids);
      if (!result.ok) return void toast.error(result.error);
      toast.success(`Apollo found ${result.data.found} of ${result.data.checked} emails`);
      setSelected(new Set());
      router.refresh();
    });

  if (!rows.length) return <Empty>{empty}</Empty>;

  return (
    <>
      {selected.size ? (
        <div className="sticky top-0 z-10 mb-3 flex flex-wrap items-center gap-2 rounded-[8px] border border-line bg-white px-3 py-2 shadow-[0_4px_16px_oklch(0_0_0/0.06)]">
          <span className="mr-1 text-[13px] font-medium tabular-nums">{selected.size} selected</span>
          {tooMany ? <span className="text-[12px] text-warning">Up to {MAX_BATCH} at a time</span> : null}
          {campaigns.length ? (
            <>
              <Select aria-label="Campaign" value={campaignId} onChange={(event) => setCampaignId(event.target.value)} className="h-8 w-auto text-[12px]">
                {campaigns.map((campaign) => (
                  <option key={campaign.id} value={campaign.id}>
                    {campaign.name}
                  </option>
                ))}
              </Select>
              <Button size="sm" variant="primary" disabled={pending || !campaignId || tooMany} onClick={enroll}>
                Enroll
              </Button>
            </>
          ) : null}
          {apollo ? (
            <Button size="sm" disabled={pending || tooMany} onClick={findEmails} title="Uses one Apollo credit per person">
              Find emails
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => setSelected(new Set())}>
            Clear
          </Button>
        </div>
      ) : null}

      <div className="overflow-x-auto rounded-[10px] border border-line">
        <table className="w-full min-w-[980px] border-collapse text-left text-[13px]">
          <thead className="bg-surface-subtle/70">
            <tr className={tableHead}>
              <th className="w-10 py-2.5 pr-2 pl-3">
                <input
                  type="checkbox"
                  aria-label="Select all"
                  checked={allSelected}
                  onChange={() => setSelected(allSelected ? new Set() : new Set(rows.map((row) => row.id)))}
                  className="accent-[var(--accent)]"
                />
              </th>
              <th className="w-[26%] py-2.5 pr-4">Person</th>
              <th className="py-2.5 pr-4">Why them</th>
              <th className="w-48 py-2.5 pr-4">Reach</th>
              <th className="w-48 py-2.5 pr-4">Status</th>
              <th className="w-16 py-2.5 pr-3 text-right">Score</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className={cn(tableRow, "last:border-b-0", selected.has(row.id) && "bg-accent-subtle/50 hover:bg-accent-subtle/50")}>
                <td className="py-3 pr-2 pl-3">
                  <input
                    type="checkbox"
                    aria-label={`Select ${row.name}`}
                    checked={selected.has(row.id)}
                    onChange={() => toggle(row.id)}
                    className="accent-[var(--accent)]"
                  />
                </td>
                <td className="py-3 pr-4">
                  <Link href={`/pipeline/${row.id}`} className="font-semibold text-ink hover:underline">
                    {row.name}
                  </Link>
                  <p className="truncate text-[12px] text-ink-muted">{row.title ?? "No title"}</p>
                  <p className="mt-0.5 truncate text-[12px] text-ink-faint">
                    {STAKEHOLDER_LABELS[row.rank.stakeholder]}
                    {row.company ? (
                      <>
                        {" · "}
                        <Link href={`/prospects/${row.company.id}`} className="text-ink-muted hover:text-ink hover:underline">
                          {row.company.name}
                        </Link>
                      </>
                    ) : null}
                  </p>
                  <p className="mt-1 flex flex-wrap gap-1">
                    {row.persona ? <Chip>{row.persona.name}</Chip> : null}
                    <ProjectChips projects={row.projects} projectId={projectId} inline />
                  </p>
                </td>
                <td className="max-w-[380px] py-3 pr-4 text-[12px] leading-5 text-ink-muted">
                  <p className="line-clamp-3">{row.rank.reasons.slice(1).join(" · ")}</p>
                  <p className="mt-0.5 line-clamp-1 text-ink-faint">{row.rank.reasons[0]}</p>
                </td>
                <td className="py-3 pr-4 text-[12px] text-ink-muted">
                  <p className="flex items-center gap-0.5">
                    <PersonLinks person={row} />
                  </p>
                  {row.email ? (
                    <p className="mt-0.5 truncate text-ink-faint" title={row.email}>
                      {row.email}
                      {row.emailStatus && row.emailStatus !== "found" ? (
                        <span className={row.emailStatus === "bounced" ? "text-danger" : "text-warning"}> · {row.emailStatus}</span>
                      ) : null}
                    </p>
                  ) : null}
                </td>
                <td className="py-3 pr-4 text-[12px] text-ink-muted">
                  <PersonStatus row={row} projectId={projectId} />
                </td>
                <td className="py-2 pr-3 text-right">
                  <ScoreBreakdown rank={row.rank} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function PersonStatus({ row, projectId }: { row: PersonRow; projectId: string | null }) {
  // A sequence another project is running, named as such.
  const elsewhere = row.campaign?.project && (projectId ? row.campaign.projectId !== projectId : row.projects.length > 1) ? `${row.campaign.project}: ` : "";
  const touch = row.inTouch ? (
    <p className="mt-1">
      <Status tone={row.included ? "neutral" : "warning"}>
        {row.included ? "In touch, included" : "In touch"}
      </Status>
      <span className="block text-ink-faint">{describeInTouch(row.inTouch)}</span>
    </p>
  ) : null;
  if (row.stage === "active") {
    return (
      <>
        <Status tone={elsewhere && projectId ? "warning" : "blue"}>
          {row.campaign ? `${elsewhere}${row.campaign.name} · step ${row.nextStep + 1}/${row.campaign.steps}` : "In sequence"}
        </Status>
        {row.nextStepAt ? <p className="text-ink-faint">next {relativeTime(row.nextStepAt)}</p> : null}
        {touch}
      </>
    );
  }
  if (row.stage === "replied" || row.stage === "meeting") {
    return <Status tone="accent">{row.stage === "meeting" ? "Meeting" : `Replied ${relativeTime(row.repliedAt)}`}</Status>;
  }
  if (row.stage === "closed") {
    return <Status>Closed{row.closedReason ? ` (${row.closedReason.replaceAll("_", " ")})` : ""}</Status>;
  }
  return (
    <>
      <Status>{row.lastContactedAt ? `Contacted ${elsewhere ? `for ${elsewhere.slice(0, -2)} ` : ""}${relativeTime(row.lastContactedAt)}` : "Not contacted"}</Status>
      {touch}
    </>
  );
}

function Learning({ learning }: { learning: PeopleData["learning"] }) {
  return (
    <section className="mt-10 border-t border-line pt-6">
      <h2 className="text-[15px] font-semibold">What’s working</h2>
      {learning.replied === 0 ? (
        <p className="mt-1 max-w-2xl text-[13px] leading-6 text-ink-muted">
          {learning.contacted
            ? `${learning.contacted} contacted, no replies yet.`
            : "Nothing sent yet."}{" "}
          Once replies come in, reply rates by role, first channel and campaign show here, and roles that reply more
          rank higher (pulled toward the average until there are enough of them).
        </p>
      ) : (
        <>
          <p className="mt-1 text-[13px] text-ink-muted">
            {learning.replied} of {learning.contacted} contacted replied ({Math.round((learning.replied / learning.contacted) * 100)}%).
          </p>
          <div className="mt-4 grid gap-6 md:grid-cols-3">
            <RateTable title="By role" rows={learning.byRole} lifts={learning.lifts} />
            <RateTable title="By first channel" rows={learning.byChannel} />
            <RateTable title="By campaign" rows={learning.byCampaign} />
          </div>
        </>
      )}
    </section>
  );
}

function RateTable({
  title,
  rows,
  lifts,
}: {
  title: string;
  rows: { key: string; label: string; contacted: number; replied: number }[];
  lifts?: PeopleData["learning"]["lifts"];
}) {
  return (
    <table className="w-full text-left text-[12px]">
      <caption className="mb-1 text-left font-medium text-ink">{title}</caption>
      <thead>
        <tr className="border-b border-line text-ink-muted">
          <th className="py-1 pr-2 font-normal"> </th>
          <th className="py-1 pr-2 text-right font-normal">Replied</th>
          <th className="py-1 text-right font-normal">{lifts ? "Ranking ×" : "Rate"}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key} className="border-b border-line">
            <td className="py-1 pr-2">{row.label}</td>
            <td className="py-1 pr-2 text-right tabular-nums">
              {row.replied}/{row.contacted}
            </td>
            <td className="py-1 text-right tabular-nums">
              {lifts ? (lifts[row.key]?.lift ?? 1).toFixed(1) : `${Math.round((row.replied / row.contacted) * 100)}%`}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
