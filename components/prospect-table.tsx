"use client";

import { AtSign, Mail, UserRound } from "lucide-react";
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
import { ProjectChips } from "@/components/people";
import { Button, Empty, Score, Select, Status, cn } from "@/components/ui";
import { describeFunding, PIPELINE_LABELS, PROSPECT_SORTS, PROSPECT_VIEWS, type CompanyPipeline } from "@/lib/domain";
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
      <nav aria-label="Prospect views" className="flex flex-wrap gap-1">
        {PROSPECT_VIEWS.map((item) => (
          <Link
            key={item.key}
            href={href({ view: item.key })}
            aria-current={params.view === item.key ? "page" : undefined}
            className={cn(
              "rounded-[6px] px-2.5 py-1.5 text-[12px] font-medium",
              params.view === item.key ? "bg-ink text-white" : "text-ink-muted hover:bg-surface-subtle hover:text-ink",
            )}
          >
            {item.label}
          </Link>
        ))}
      </nav>
      <p className="flex flex-wrap items-center gap-x-2 text-[12px] text-ink-muted">
        Sort:
        {PROSPECT_SORTS.map((item) => (
          <Link
            key={item.key}
            href={href({ sort: item.key })}
            aria-current={params.sort === item.key ? "true" : undefined}
            className={params.sort === item.key ? "font-medium text-ink" : "hover:text-ink"}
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

      <div className="overflow-x-auto">
        <table className="w-full min-w-[1100px] table-fixed border-collapse text-left text-[13px]">
          <thead>
            <tr className="border-b border-line text-[12px] text-ink-muted">
              <th className="w-8 py-2 pr-2">
                <input
                  type="checkbox"
                  aria-label="Select all"
                  checked={allSelected}
                  onChange={() => setSelected(allSelected ? new Set() : new Set(rows.map((row) => row.id)))}
                  className="accent-[var(--accent)]"
                />
              </th>
              <th className="w-[26%] py-2 pr-4 font-medium">Company</th>
              <th className="w-14 py-2 pr-4 font-medium">Fit</th>
              <th className="w-36 py-2 pr-4 font-medium">Size</th>
              <th className="w-48 py-2 pr-4 font-medium">Funding</th>
              <th className="py-2 pr-4 font-medium">Key stakeholders</th>
              <th className="w-32 py-2 font-medium">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const funding = describeFunding(row);
              return (
                <tr key={row.id} className={cn("border-b border-line align-top", selected.has(row.id) && "bg-accent-subtle/50")}>
                  <td className="py-3 pr-2">
                    <input
                      type="checkbox"
                      aria-label={`Select ${row.name}`}
                      checked={selected.has(row.id)}
                      onChange={() => toggle(row.id)}
                      className="accent-[var(--accent)]"
                    />
                  </td>
                  <td className="py-3 pr-4">
                    <Link href={`/prospects/${row.id}`} className="font-medium text-ink hover:underline">
                      {row.name}
                    </Link>
                    <p className="truncate text-[12px] text-ink-muted">
                      {[row.domain, row.ycBatch ? `YC ${row.ycBatch}` : null, row.location].filter(Boolean).join(" · ") || row.source}
                    </p>
                    {showCategory && row.category ? (
                      <Link href={`/categories/${row.category.id}`} className="text-[12px] text-ink-faint hover:text-ink">
                        {row.category.name}
                      </Link>
                    ) : null}
                    <ProjectChips projects={row.fits} projectId={projectId} />
                    {row.fitSummary ? (
                      <p className="mt-1 line-clamp-2 text-[12px] leading-5 text-ink-muted">{row.fitSummary}</p>
                    ) : row.topSignal ? (
                      <p className="mt-1 line-clamp-2 text-[12px] leading-5 text-ink-muted">{row.topSignal}</p>
                    ) : null}
                  </td>
                  <td className="py-3 pr-4">
                    <Score value={row.score} />
                  </td>
                  <td className="py-3 pr-4 text-[12px] leading-5">
                    {row.teamSize ? <p className="tabular-nums">{row.teamSize.toLocaleString()} people</p> : null}
                    {row.engineers ? <p className="text-ink-muted tabular-nums">{row.engineers.toLocaleString()} in engineering</p> : null}
                    {!row.teamSize && !row.engineers ? <span className="text-ink-faint">—</span> : null}
                  </td>
                  <td className="py-3 pr-4 text-[12px] leading-5">
                    {funding ? (
                      <p>{funding}</p>
                    ) : (
                      <span className="text-ink-faint">{row.enrichedAt ? "None on record" : "—"}</span>
                    )}
                    {row.industry ? <p className="truncate text-ink-faint">{row.industry}</p> : null}
                  </td>
                  <td className="py-3 pr-4">
                    {row.stakeholders.length ? (
                      <ul className="space-y-1">
                        {row.stakeholders.map((person) => (
                          <li key={person.id} className="flex min-w-0 items-center gap-1.5 text-[12px] leading-5">
                            <Reach reach={person.reach} />
                            <span className="truncate">
                              <span className="font-medium text-ink">{person.name}</span>
                              <span className="text-ink-muted"> · {person.title || STAKEHOLDER_LABELS[person.stakeholder]}</span>
                            </span>
                            <span className="shrink-0 text-ink-faint">{SHORT_ROLE[person.stakeholder]}</span>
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
                  <td className="py-3 text-[12px]">
                    <Status tone={PIPELINE_TONE[row.pipeline]}>{PIPELINE_LABELS[row.pipeline]}</Status>
                    {row.contacted ? <p className="mt-0.5 text-ink-faint tabular-nums">{row.contacted} contacted</p> : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const SHORT_ROLE = { decider: "decides", champion: "champion", user: "hands-on", other: "", unknown: "" } as const;

export function Reach({ reach }: { reach: "email" | "guessed" | "linkedin" | "x" | "none" }) {
  const label = { email: "Email found", guessed: "Email guessed", linkedin: "LinkedIn only", x: "X only", none: "No way to reach yet" }[reach];
  const Icon = reach === "email" || reach === "guessed" ? Mail : reach === "linkedin" ? UserRound : reach === "x" ? AtSign : null;
  return (
    <span title={label} className={cn("inline-flex size-3.5 shrink-0 items-center justify-center", reach === "email" ? "text-accent-strong" : "text-ink-faint")}>
      {Icon ? <Icon className="size-3" aria-hidden="true" /> : <span className="size-1 rounded-full bg-ink-faint" aria-hidden="true" />}
      <span className="sr-only">{label}</span>
    </span>
  );
}
