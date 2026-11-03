"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";
import { toast } from "sonner";

import {
  enrichCompaniesAction,
  enrollCompaniesAction,
  findPeopleForCompaniesAction,
  moveToCategoryAction,
  researchAction,
  setCompanyStatusAction,
} from "@/app/(app)/actions";
import { ContactLink, PersonLinks, ProjectChips } from "@/components/contact";
import { LinkedinMark } from "@/components/brand-icons";
import { Button, Chip, Empty, Pills, Score, Select, Status, cn, tableHead, tableRow } from "@/components/ui";
import { formatMoney, PIPELINE_LABELS, PROSPECT_SORTS, PROSPECT_VIEWS, SIGNAL_LABELS, type CompanyPipeline } from "@/lib/domain";
import type { ProspectRow } from "@/lib/queries";
import { STAKEHOLDER_LABELS } from "@/lib/rank";

type Option = { id: string; name: string };
type Outcome = { ok: true; data: unknown; message?: string } | { ok: false; error: string };

const PIPELINE_TONE: Record<CompanyPipeline, "accent" | "blue" | "neutral" | "warning"> = {
  meeting: "accent",
  replied: "accent",
  in_sequence: "blue",
  no_reply: "neutral",
  ready: "neutral",
  no_people: "warning",
};

// Views and sort as links, so the address bar reproduces the list.
export function ProspectFilters({ basePath, params }: { basePath: string; params: { view: string; sort: string; q: string; category?: string } }) {
  const href = (patch: Partial<typeof params>) => {
    const next = { ...params, ...patch };
    const search = new URLSearchParams();
    if (next.category) search.set("category", next.category);
    if (next.view !== "all") search.set("view", next.view);
    if (next.sort !== "fit") search.set("sort", next.sort);
    if (next.q) search.set("q", next.q);
    const query = search.toString();
    return query ? `${basePath}?${query}` : basePath;
  };
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 py-4">
      <Pills label="Company views" items={PROSPECT_VIEWS.map((item) => ({ href: href({ view: item.key }), label: item.label, active: params.view === item.key }))} />
      <p className="flex flex-wrap items-center gap-x-2.5 text-[12px] text-ink-muted">
        <span className="text-ink-faint">Sort</span>
        {PROSPECT_SORTS.map((item) => (
          <Link
            key={item.key}
            href={href({ sort: item.key })}
            aria-current={params.sort === item.key ? "true" : undefined}
            className={params.sort === item.key ? "font-semibold text-ink" : "hover:text-ink"}
          >
            {item.label}
          </Link>
        ))}
        {params.q ? (
          <span>
            · Matching “{params.q}” · <Link href={href({ q: "" })} className="underline">clear</Link>
          </span>
        ) : null}
      </p>
    </div>
  );
}

export function ProspectTable({
  rows,
  view,
  campaigns,
  categories,
  defaultCampaignId,
  showCategory,
  apollo,
  empty,
  projectId = null,
}: {
  rows: ProspectRow[];
  view: string;
  campaigns: Option[];
  categories: Option[];
  defaultCampaignId?: string | undefined;
  showCategory?: boolean;
  apollo: boolean;
  empty: ReactNode;
  // The project in view; companies also in other projects say so.
  projectId?: string | null;
}) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [campaignId, setCampaignId] = useState(defaultCampaignId ?? campaigns[0]?.id ?? "");
  const [categoryId, setCategoryId] = useState(categories[0]?.id ?? "");
  const [pending, startTransition] = useTransition();
  const ids = [...selected];
  const allSelected = rows.length > 0 && rows.every((row) => selected.has(row.id));

  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const act = <T extends Outcome>(work: () => Promise<T>, success: (result: Extract<T, { ok: true }>) => string) =>
    startTransition(async () => {
      const result = await work();
      if (!result.ok) return void toast.error(result.error);
      if (result.message) toast.warning(result.message);
      else toast.success(success(result as Extract<T, { ok: true }>));
      setSelected(new Set());
      router.refresh();
    });

  if (rows.length === 0) return <Empty>{empty}</Empty>;

  return (
    <div>
      {selected.size ? (
        <div className="sticky top-0 z-10 mb-3 flex flex-wrap items-center gap-2 rounded-[8px] border border-line bg-white px-3 py-2 shadow-[0_4px_16px_oklch(0_0_0/0.06)]">
          <span className="mr-1 text-[13px] font-medium tabular-nums">{selected.size} selected</span>
          <Button
            size="sm"
            disabled={pending || selected.size > 15}
            title={selected.size > 15 ? "Research up to 15 at a time" : undefined}
            onClick={() => act(() => researchAction(ids), (r) => `Researched ${r.data.done}${r.data.failures.length ? `, ${r.data.failures.length} failed` : ""}`)}
          >
            Research
          </Button>
          {apollo ? (
            <Button
              size="sm"
              disabled={pending || selected.size > 25}
              title={selected.size > 25 ? "Up to 25 at a time" : `Size and funding from Apollo: ${selected.size} credit${selected.size === 1 ? "" : "s"}`}
              onClick={() => act(() => enrichCompaniesAction(ids), (r) => `Apollo knew ${r.data.found} of ${r.data.checked}`)}
            >
              Get size &amp; funding
            </Button>
          ) : null}
          <Button
            size="sm"
            disabled={pending || selected.size > 5}
            title={selected.size > 5 ? "Find people for up to 5 companies at a time" : "YC founder pages and Apollo search"}
            onClick={() =>
              act(
                () => findPeopleForCompaniesAction(ids),
                (r) => [`Added ${r.data.added} people`, ...r.data.notes].join(". "),
              )
            }
          >
            Find people
          </Button>
          {campaigns.length ? (
            <span className="inline-flex items-center gap-1">
              <Select aria-label="Campaign" value={campaignId} onChange={(event) => setCampaignId(event.target.value)} className="h-8 w-auto text-[12px]">
                {campaigns.map((campaign) => (
                  <option key={campaign.id} value={campaign.id}>
                    {campaign.name}
                  </option>
                ))}
              </Select>
              <Button
                size="sm"
                variant="primary"
                disabled={pending || !campaignId || selected.size > 25}
                onClick={() => act(() => enrollCompaniesAction(ids, campaignId), (r) =>
                    r.data.waiting
                      ? "Enrolled. Drafts follow once their recent LinkedIn posts are read"
                      : r.data.drafted
                        ? "Enrolled. Drafts are on Today"
                        : "Enrolled. They wait in the campaign until it launches",
                )}
              >
                Enroll their people
              </Button>
            </span>
          ) : null}
          {categories.length ? (
            <span className="inline-flex items-center gap-1">
              <Select aria-label="Persona" value={categoryId} onChange={(event) => setCategoryId(event.target.value)} className="h-8 w-auto text-[12px]">
                {categories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name}
                  </option>
                ))}
                <option value="">No persona</option>
              </Select>
              <Button size="sm" disabled={pending} onClick={() => act(() => moveToCategoryAction(ids, categoryId || null), () => "Moved")}>
                Move
              </Button>
            </span>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={() =>
              act(() => setCompanyStatusAction(ids, view === "archived" ? "new" : "archived"), () => (view === "archived" ? "Restored" : "Archived"))
            }
          >
            {view === "archived" ? "Restore" : "Archive"}
          </Button>
          {pending ? <span className="text-[12px] text-ink-muted">Working…</span> : null}
        </div>
      ) : null}

      <div className="overflow-x-auto rounded-[10px] border border-line">
        <table className="w-full min-w-[1240px] table-fixed border-collapse text-left text-[13px]">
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
              <th className="w-[19%] py-2.5 pr-4">Company</th>
              <th className="w-14 py-2.5 pr-3">Fit</th>
              <th className="w-24 py-2.5 pr-3">Team</th>
              <th className="w-36 py-2.5 pr-4">Funding</th>
              <th className="py-2.5 pr-4">What they&apos;re dealing with</th>
              <th className="w-[23%] py-2.5 pr-4">People</th>
              <th className="w-28 py-2.5 pr-3">Status</th>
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
                  <Link href={`/prospects/${row.id}`} className="font-semibold text-ink hover:underline">
                    {row.name}
                  </Link>
                  <p className="mt-0.5 flex min-w-0 items-center gap-2 text-[12px] text-ink-muted">
                    {row.domain ? (
                      <a href={row.website ?? `https://${row.domain}`} target="_blank" rel="noreferrer" className="truncate hover:text-ink hover:underline">
                        {row.domain}
                      </a>
                    ) : (
                      <span className="truncate">{row.source}</span>
                    )}
                    {row.linkedinUrl ? <ContactLink href={row.linkedinUrl} label={`${row.name} on LinkedIn`} icon={LinkedinMark} /> : null}
                  </p>
                  <p className="mt-1 flex flex-wrap gap-1">
                    {showCategory && row.category ? (
                      <Link href={`/categories/${row.category.id}`} className="max-w-full">
                        <Chip>{row.category.name}</Chip>
                      </Link>
                    ) : null}
                    {row.ycBatch ? <Chip tone="warning">YC {row.ycBatch}</Chip> : null}
                  </p>
                  {row.location ? <p className="mt-1 truncate text-[11px] text-ink-faint">{row.location}</p> : null}
                  <ProjectChips projects={row.fits} projectId={projectId} />
                </td>
                <td className="py-3 pr-3">
                  <Score value={row.score} />
                </td>
                <td className="py-3 pr-3 text-[12px] leading-5">
                  {row.teamSize ? <p className="font-medium text-ink tabular-nums">{row.teamSize.toLocaleString()}</p> : <span className="text-ink-faint">—</span>}
                  {row.engineers ? <p className="text-ink-muted tabular-nums">{row.engineers.toLocaleString()} eng</p> : null}
                </td>
                <td className="py-3 pr-4 text-[12px] leading-5">
                  <Funding row={row} />
                  {row.industry ? <p className="truncate text-ink-faint">{row.industry}</p> : null}
                </td>
                <td className="py-3 pr-4 text-[12px] leading-5">
                  {row.pains.length ? (
                    <ul className="space-y-1.5">
                      {row.pains.map((pain) => (
                        <li key={`${pain.kind}:${pain.title}`} className="min-w-0">
                          <p className="text-[11px] text-ink-faint">
                            {SIGNAL_LABELS[pain.kind] ?? pain.kind} · {day(pain.observedAt)}
                            {pain.strength >= 3 ? <span className="ml-1 font-medium text-accent-strong">· feeling it now</span> : null}
                          </p>
                          {pain.url ? (
                            <a href={pain.url} target="_blank" rel="noreferrer" className="line-clamp-2 text-ink hover:underline">
                              {pain.title}
                            </a>
                          ) : (
                            <p className="line-clamp-2 text-ink">{pain.title}</p>
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : row.fitSummary || row.topSignal ? (
                    <p className="line-clamp-3 text-ink-muted">{row.fitSummary ?? row.topSignal}</p>
                  ) : (
                    <span className="text-ink-faint">Not researched yet</span>
                  )}
                </td>
                <td className="py-3 pr-4">
                  {row.stakeholders.length ? (
                    <ul className="space-y-1.5">
                      {row.stakeholders.map((person) => (
                        <li key={person.id} className="min-w-0 text-[12px] leading-5">
                          <p className="flex min-w-0 items-center gap-1.5">
                            <Link href={`/pipeline/${person.id}`} className="truncate font-medium text-ink hover:underline">
                              {person.name}
                            </Link>
                            {SHORT_ROLE[person.stakeholder] ? <span className="shrink-0 text-[11px] text-ink-faint">{SHORT_ROLE[person.stakeholder]}</span> : null}
                            <span className="ml-auto flex shrink-0 items-center gap-0.5">
                              <PersonLinks person={person} />
                            </span>
                          </p>
                          <p className="truncate text-ink-muted">{person.title || STAKEHOLDER_LABELS[person.stakeholder]}</p>
                        </li>
                      ))}
                      {row.peopleCount > row.stakeholders.length ? (
                        <li className="text-[12px] text-ink-faint">+{row.peopleCount - row.stakeholders.length} more</li>
                      ) : null}
                      {row.missing.includes("decider") ? <li className="text-[12px] text-warning">No decision maker yet</li> : null}
                    </ul>
                  ) : (
                    <span className="text-[12px] text-ink-faint">No people yet</span>
                  )}
                </td>
                <td className="py-3 pr-3 text-[12px]">
                  <Status tone={PIPELINE_TONE[row.pipeline]}>{PIPELINE_LABELS[row.pipeline]}</Status>
                  {row.contacted ? <p className="mt-0.5 text-ink-faint tabular-nums">{row.contacted} contacted</p> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const day = (value: Date | string) => new Date(value).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

function Funding({ row }: { row: ProspectRow }) {
  if (!row.fundingStage && !row.totalFunding) {
    return <span className="text-ink-faint">{row.enrichedAt ? "None on record" : "—"}</span>;
  }
  const when = row.fundingDate ? new Date(row.fundingDate).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" }) : null;
  return (
    <>
      {row.fundingStage ? <p className="font-medium text-ink">{row.fundingStage}</p> : null}
      <p className="text-ink-muted">{[when, row.totalFunding ? `${formatMoney(row.totalFunding)} raised` : null].filter(Boolean).join(" · ")}</p>
    </>
  );
}

const SHORT_ROLE = { decider: "decides", champion: "champion", user: "hands-on", other: "", unknown: "" } as const;

