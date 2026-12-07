"use client";

import { AtSign, ExternalLink, UserRound, Mail, MessageSquare, Plus, Search, Sparkles } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import {
  addPersonAction,
  deletePersonAction,
  enrichCompaniesAction,
  enrollAction,
  fileInProjectAction,
  findPeopleAction,
  includeAnywayAction,
  moveToCategoryAction,
  researchAction,
  revealEmailAction,
  setCompanyStatusAction,
  updatePersonAction,
} from "@/app/(app)/actions";
import { Button, Empty, Field, Input, Score, Section, Select, Status, relativeTime } from "@/components/ui";
import type { Message } from "@/lib/db/schema";
import { CHANNEL_LABELS, describeFunding, describeInTouch, formatMoney, readInTouch, readSlackUrl } from "@/lib/domain";
import type { CompanyData } from "@/lib/queries";
import { STAKEHOLDER_LABELS, type Stakeholder } from "@/lib/rank";

type RankedPerson = CompanyData["people"][number];

const ROLE_GROUPS: { roles: Stakeholder[]; title: string; empty: string }[] = [
  { roles: ["decider"], title: "Decision makers", empty: "None found yet. Founders, CTOs and engineering VPs decide on CI spend." },
  { roles: ["champion"], title: "Champions", empty: "None found yet. A head of mobile, platform or infra can carry it to a decider." },
  { roles: ["user"], title: "Hands-on", empty: "" },
  { roles: ["other", "unknown"], title: "Others", empty: "" },
];

const STAGE_TONE = { new: "neutral", active: "blue", replied: "accent", meeting: "accent", closed: "neutral" } as const;

export function CompanyView({
  data,
  campaigns,
  categories,
  projects,
  projectId,
  apollo,
}: {
  data: CompanyData;
  campaigns: { id: string; name: string }[];
  categories: { id: string; name: string; projectId: string | null }[];
  projects: { id: string; name: string }[];
  // The project in view (null = all).
  projectId: string | null;
  apollo: boolean;
}) {
  const { company, fit, fits } = data;
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const metadata = company.metadata as {
    fundingEvents?: { date?: string; type?: string; amount?: number; investors?: string }[];
    revenue?: string;
    headcountGrowth12m?: number;
    apolloUnknown?: boolean;
  };
  const funding = describeFunding(company);
  const category = fit?.persona ?? null;
  // Not filed in the project in view: it can be added there.
  const missingHere = projectId && !fit ? projects.find((project) => project.id === projectId) : null;
  const personas = categories.filter((option) => option.projectId === fit?.projectId);

  const act = <T,>(work: () => Promise<{ ok: true; data: T } | { ok: false; error: string }>, onDone?: (data: T) => void) =>
    startTransition(async () => {
      const result = await work();
      if (!result.ok) return void toast.error(result.error);
      onDone?.(result.data);
      router.refresh();
    });

  const links = [
    company.website ? { label: company.domain ?? "website", href: company.website } : null,
    company.linkedinUrl ? { label: "LinkedIn", href: company.linkedinUrl } : null,
    company.githubLogin ? { label: `github/${company.githubLogin}`, href: `https://github.com/${company.githubLogin}` } : null,
    company.ycSlug ? { label: `YC ${company.ycBatch ?? ""}`.trim(), href: `https://www.ycombinator.com/companies/${company.ycSlug}` } : null,
  ].filter((link): link is { label: string; href: string } => link !== null);

  return (
    <div>
      <div className="flex flex-col gap-5 border-b border-line pb-6 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 max-w-3xl">
          <p className="text-[12px] text-ink-muted">
            {category ? (
              <Link href={`/categories/${category.id}`} className="hover:text-ink">
                ← {category.name}
              </Link>
            ) : (
              <Link href="/find" className="hover:text-ink">
                ← Find
              </Link>
            )}
          </p>
          <h1 className="mt-1 text-[26px] leading-[1.15] font-semibold tracking-[-0.03em]">{company.name}</h1>
          <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[13px] text-ink-muted">
            {links.map((link) => (
              <a key={link.href} href={link.href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-ink">
                {link.label}
                <ExternalLink className="size-3" aria-hidden="true" />
              </a>
            ))}
            {company.location ? <span>{company.location}</span> : null}
            {company.teamSize ? <span>{company.teamSize.toLocaleString()} people</span> : null}
            {company.engineers ? <span>{company.engineers.toLocaleString()} in engineering</span> : null}
            {funding ? <span>{funding}</span> : null}
          </p>
          {company.description ? <p className="mt-3 text-[14px] leading-6 text-ink-muted">{company.description}</p> : null}
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {missingHere ? (
            <Button
              variant="primary"
              disabled={pending}
              onClick={() => act(() => fileInProjectAction(company.id, missingHere.id, true), () => toast.success(`Added to ${missingHere.name} and researched`))}
            >
              <Plus className="size-3.5" aria-hidden="true" />
              {pending ? "Working…" : `Add to ${missingHere.name}`}
            </Button>
          ) : (
            <Button disabled={pending} onClick={() => act(() => researchAction([company.id]), () => toast.success("Researched"))}>
              <Sparkles className="size-3.5" aria-hidden="true" />
              {fit?.researchedAt ? "Re-research" : "Research"}
            </Button>
          )}
          <Button
            variant={missingHere ? "secondary" : "primary"}
            disabled={pending}
            onClick={() =>
              act(
                () => findPeopleAction(company.id),
                (result) => {
                  toast.success(`Found ${result.found}, added ${result.added}`);
                  result.notes.forEach((note) => toast.message(note));
                },
              )
            }
          >
            <Search className="size-3.5" aria-hidden="true" />
            {pending ? "Working…" : "Find people"}
          </Button>
          {fit ? (
            <Button
              variant="ghost"
              disabled={pending}
              onClick={() => act(() => setCompanyStatusAction([company.id], fit.status === "archived" ? "new" : "archived"))}
            >
              {fit.status === "archived" ? "Restore" : "Archive"}
            </Button>
          ) : null}
          {fit && personas.length ? (
            <Select
              aria-label="Persona"
              value={fit.categoryId ?? ""}
              disabled={pending}
              onChange={(event) =>
                act(() => moveToCategoryAction([company.id], event.target.value || null), () => toast.success("Moved"))
              }
              className="h-9 w-auto text-[13px]"
            >
              <option value="">No persona</option>
              {personas.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </Select>
          ) : null}
        </div>
      </div>

      <Section
        title={fit && projects.length > 1 ? `Fit for ${fit.project.name}` : "Fit"}
        description={
          missingHere
            ? `Not in ${missingHere.name} yet. Adding it researches it against ${missingHere.name}'s pitch.`
            : fit?.researchedAt
              ? `Researched ${relativeTime(fit.researchedAt)}`
              : "Not researched yet — Research reads their site and signals and scores them against your pitch."
        }
      >
        {fit?.researchedAt ? (
          <div className="grid gap-4 sm:grid-cols-[80px_1fr]">
            <div className="text-[28px] leading-none">
              <Score value={fit.score} />
            </div>
            <div className="space-y-2 text-[14px] leading-6">
              <p>{fit.fitSummary}</p>
              {fit.hook ? (
                <p className="text-ink-muted">
                  <span className="font-medium text-ink">Hook:</span> {fit.hook}
                </p>
              ) : null}
              {fit.targetTitles.length ? (
                <p className="text-[13px] text-ink-muted">
                  <span className="font-medium text-ink">Contact:</span> {fit.targetTitles.join(", ")}
                </p>
              ) : null}
            </div>
          </div>
        ) : null}
      </Section>

      {projects.length > 1 ? (
        <ProjectFits companyId={company.id} fits={fits} projects={projects} pending={pending} act={act} />
      ) : null}

      <Section
        title="Company"
        description={
          company.enrichedAt
            ? metadata.apolloUnknown
              ? `Apollo had no record of ${company.domain ?? "this domain"} (${relativeTime(company.enrichedAt)}).`
              : `Size and funding from Apollo, ${relativeTime(company.enrichedAt)}.`
            : apollo
              ? "Size and funding aren't looked up yet. The hourly job does it for good fits, or look it up now (one Apollo credit)."
              : "Add an Apollo key in Settings to see size and funding."
        }
        action={
          apollo && company.domain ? (
            <Button
              size="sm"
              disabled={pending}
              onClick={() =>
                act(
                  () => enrichCompaniesAction([company.id]),
                  (result) => (result.found ? toast.success("Updated from Apollo") : toast.message("Apollo has no record of this company")),
                )
              }
            >
              {company.enrichedAt ? "Refresh from Apollo" : "Get size & funding"}
            </Button>
          ) : null
        }
      >
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-[13px] sm:grid-cols-4">
          {(
            [
              ["People", company.teamSize?.toLocaleString()],
              ["In engineering", company.engineers?.toLocaleString()],
              ["Headcount, 12 mo", metadata.headcountGrowth12m !== undefined ? `${metadata.headcountGrowth12m > 0 ? "+" : ""}${metadata.headcountGrowth12m}%` : undefined],
              ["Latest round", [company.fundingStage, company.fundingDate ? new Date(company.fundingDate).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" }) : null].filter(Boolean).join(", ")],
              ["Total raised", company.totalFunding ? formatMoney(company.totalFunding) : undefined],
              ["Revenue", metadata.revenue ? `$${metadata.revenue}` : undefined],
              ["Founded", company.foundedYear?.toString()],
              ["Industry", company.industry ?? undefined],
            ] as const
          ).map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-[12px] text-ink-muted">{label}</dt>
              <dd className="truncate">{value || <span className="text-ink-faint">—</span>}</dd>
            </div>
          ))}
        </dl>
        {metadata.fundingEvents?.length ? (
          <ul className="mt-4 divide-y divide-line border-y border-line text-[13px]">
            {metadata.fundingEvents.map((event, index) => (
              <li key={index} className="flex flex-wrap items-baseline justify-between gap-x-4 py-2">
                <span>
                  <span className="font-medium">{event.type ?? "Round"}</span>
                  {event.amount ? <span className="text-ink-muted"> · {formatMoney(event.amount)}</span> : null}
                  {event.investors ? <span className="text-ink-muted"> · {event.investors}</span> : null}
                </span>
                <span className="text-[12px] text-ink-faint">
                  {event.date ? new Date(event.date).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" }) : ""}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </Section>

      <Section title={`Signals (${data.signals.length})`}>
        {data.signals.length ? (
          <ul className="divide-y divide-line border-y border-line">
            {data.signals.map((signal) => (
              <li key={signal.id} className="flex items-start justify-between gap-4 py-2.5 text-[13px]">
                <div className="min-w-0">
                  <p>
                    {signal.url ? (
                      <a href={signal.url} target="_blank" rel="noreferrer" className="hover:underline">
                        {signal.title}
                      </a>
                    ) : (
                      signal.title
                    )}
                  </p>
                  {signal.detail ? <p className="text-[12px] text-ink-muted">{signal.detail}</p> : null}
                </div>
                <div className="shrink-0 text-right">
                  <Status tone={signal.strength === 3 ? "accent" : signal.strength === 2 ? "blue" : "neutral"}>
                    {signal.kind.replaceAll("_", " ")}
                  </Status>
                  <p className="text-[11px] text-ink-faint">{relativeTime(signal.observedAt)}</p>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <Empty>No signals yet.</Empty>
        )}
      </Section>

      <Section
        title={`Key stakeholders (${data.people.length})`}
        description="Grouped by how close each role is to the CI decision, best-ranked first. Enroll someone to draft their first message onto Today. Guessed emails (first@domain) are unverified, so check before sending."
      >
        {data.people.length ? (
          <div className="space-y-6">
            {ROLE_GROUPS.map((group) => {
              const members = data.people.filter((person) => group.roles.includes(person.rank.stakeholder));
              // At a founder-sized team the founders are the champions too.
              const small = company.teamSize !== null && company.teamSize <= 15;
              if (!members.length && (!group.empty || (small && group.roles.includes("champion")))) return null;
              return (
                <div key={group.title}>
                  <h3 className="mb-1 text-[12px] font-medium text-ink-muted">
                    {group.title} ({members.length})
                  </h3>
                  {members.length ? (
                    <ul className="divide-y divide-line border-y border-line">
                      {members.map((person) => (
                        <PersonRow
                          key={person.id}
                          person={person}
                          messages={data.messages.filter((message) => message.personId === person.id)}
                          campaigns={campaigns}
                          defaultCampaignId={data.categoryCampaignId}
                          apollo={apollo}
                        />
                      ))}
                    </ul>
                  ) : (
                    <p className="text-[12px] text-warning">{group.empty}</p>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <Empty>No people yet. Use Find people, or add someone below.</Empty>
        )}
        <AddPerson companyId={company.id} />
      </Section>
    </div>
  );
}

function PersonRow({
  person,
  messages,
  campaigns,
  defaultCampaignId,
  apollo,
}: {
  person: RankedPerson;
  messages: Message[];
  campaigns: { id: string; name: string }[];
  defaultCampaignId: string | null;
  apollo: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [campaignId, setCampaignId] = useState(
    campaigns.some((campaign) => campaign.id === defaultCampaignId) ? defaultCampaignId! : (campaigns[0]?.id ?? ""),
  );
  const [editing, setEditing] = useState(false);
  const [email, setEmail] = useState(person.email ?? "");
  const [linkedinUrl, setLinkedinUrl] = useState(person.linkedinUrl ?? "");
  const [slackUrl, setSlackUrl] = useState(readSlackUrl(person.metadata) ?? "");
  const [open, setOpen] = useState(false);

  const act = (work: () => Promise<{ ok: true; message?: string } | { ok: false; error: string }>, success?: string) =>
    startTransition(async () => {
      const result = await work();
      if (!result.ok) return void toast.error(result.error);
      if (result.message) toast.warning(result.message);
      else if (success) toast.success(success);
      router.refresh();
    });

  const sent = messages.filter((m) => m.status === "sent" || m.status === "received");
  const inTouch = readInTouch(person.metadata);
  const included = person.metadata.inTouchOverride === true;

  return (
    <li className="py-3">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <p className="text-[14px] font-medium">
            {person.name}
            {person.title ? <span className="font-normal text-ink-muted"> · {person.title}</span> : null}
          </p>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-ink-muted">
            <span title={person.rank.reasons.join(" · ")} className="font-medium tabular-nums text-ink">
              {STAKEHOLDER_LABELS[person.rank.stakeholder]} · {person.rank.score}
            </span>
            <Status tone={STAGE_TONE[person.stage]}>
              {person.stage}
              {person.closedReason ? ` (${person.closedReason.replaceAll("_", " ")})` : ""}
            </Status>
            {person.email ? (
              <span className="inline-flex items-center gap-1">
                <Mail className="size-3" aria-hidden="true" />
                {person.email}
                {person.emailStatus === "guessed" ? <span className="text-warning">· guessed</span> : null}
                {person.emailStatus === "bounced" ? <span className="text-danger">· bounced</span> : null}
              </span>
            ) : (
              <span>no email</span>
            )}
            {person.linkedinUrl ? (
              <a href={person.linkedinUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-ink">
                <UserRound className="size-3" aria-hidden="true" />
                LinkedIn
              </a>
            ) : null}
            {person.twitterUrl ? (
              <a href={person.twitterUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-ink">
                <AtSign className="size-3" aria-hidden="true" />
                X
              </a>
            ) : null}
            {readSlackUrl(person.metadata) ? (
              <a href={readSlackUrl(person.metadata)!} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-ink">
                <MessageSquare className="size-3" aria-hidden="true" />
                Slack
              </a>
            ) : null}
            {inTouch ? (
              <Status tone={included ? "neutral" : "warning"}>
                in touch: {describeInTouch(inTouch)}
                {included ? " · included anyway" : ""}
              </Status>
            ) : null}
            {sent.length ? (
              <button type="button" className="underline-offset-2 hover:underline" onClick={() => setOpen(!open)}>
                {sent.length} message{sent.length === 1 ? "" : "s"}
              </button>
            ) : null}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {person.stage === "new" && campaigns.length ? (
            <>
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
                disabled={pending || !campaignId}
                onClick={() => act(() => enrollAction([person.id], campaignId), "Enrolled — draft is on Today")}
              >
                Enroll
              </Button>
            </>
          ) : null}
          {inTouch && !included && (person.stage === "new" || person.stage === "active") ? (
            <Button size="sm" disabled={pending} onClick={() => act(() => includeAnywayAction(person.id), "Included — enroll or send as usual")}>
              Include anyway
            </Button>
          ) : null}
          {person.stage === "active" ? (
            <Button size="sm" disabled={pending} onClick={() => act(() => updatePersonAction(person.id, { stage: "closed" }).then((r) => (r.ok ? { ok: true as const } : r)), "Sequence stopped")}>
              Stop
            </Button>
          ) : null}
          {apollo && person.emailStatus !== "found" ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={pending}
              onClick={() =>
                act(
                  () => revealEmailAction(person.id).then((r) => (r.ok ? { ok: true as const } : r)),
                  "Checked Apollo",
                )
              }
            >
              Find email
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" onClick={() => setEditing(!editing)}>
            Edit
          </Button>
        </div>
      </div>
      {editing ? (
        <form
          className="mt-3 grid gap-3 sm:grid-cols-[1fr_1fr_1fr_auto_auto] sm:items-end"
          onSubmit={(event) => {
            event.preventDefault();
            act(() => updatePersonAction(person.id, { email, linkedinUrl, slackUrl }).then((r) => (r.ok ? { ok: true as const } : r)), "Saved");
            setEditing(false);
          }}
        >
          <Field label="Email">
            <Input value={email} onChange={(event) => setEmail(event.target.value)} type="email" />
          </Field>
          <Field label="LinkedIn URL">
            <Input value={linkedinUrl} onChange={(event) => setLinkedinUrl(event.target.value)} />
          </Field>
          <Field label="Slack channel / thread URL">
            <Input value={slackUrl} onChange={(event) => setSlackUrl(event.target.value)} placeholder="https://*.slack.com/archives/..." />
          </Field>
          <Button type="submit" variant="primary" disabled={pending}>
            Save
          </Button>
          <Button
            variant="danger"
            disabled={pending}
            onClick={() => act(() => deletePersonAction(person.id).then((r) => (r.ok ? { ok: true as const } : r)), "Removed")}
          >
            Remove
          </Button>
        </form>
      ) : null}
      {open ? (
        <ol className="mt-3 space-y-2 border-l border-line pl-4">
          {sent.map((message) => (
            <li key={message.id} className="text-[13px]">
              <p className="text-[12px] text-ink-muted">
                {message.direction === "in" ? "Reply" : CHANNEL_LABELS[message.channel]} · {relativeTime(message.sentAt)}
              </p>
              {message.subject ? <p className="font-medium">{message.subject}</p> : null}
              <p className="whitespace-pre-wrap text-ink-muted">{message.body}</p>
            </li>
          ))}
        </ol>
      ) : null}
    </li>
  );
}

function AddPerson({ companyId }: { companyId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [form, setForm] = useState({ name: "", title: "", email: "", linkedinUrl: "", slackUrl: "" });
  if (!open) {
    return (
      <Button size="sm" variant="ghost" className="mt-3" onClick={() => setOpen(true)}>
        <Plus className="size-3.5" aria-hidden="true" />
        Add person
      </Button>
    );
  }
  return (
    <form
      className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_1fr_1fr_auto] lg:items-end"
      onSubmit={(event) => {
        event.preventDefault();
        startTransition(async () => {
          const result = await addPersonAction(companyId, form);
          if (!result.ok) return void toast.error(result.error);
          setForm({ name: "", title: "", email: "", linkedinUrl: "", slackUrl: "" });
          setOpen(false);
          router.refresh();
        });
      }}
    >
      {(["name", "title", "email", "linkedinUrl", "slackUrl"] as const).map((key) => (
        <Field key={key} label={{ name: "Name", title: "Title", email: "Email", linkedinUrl: "LinkedIn URL", slackUrl: "Slack URL" }[key]}>
          <Input
            value={form[key]}
            required={key === "name"}
            onChange={(event) => setForm({ ...form, [key]: event.target.value })}
          />
        </Field>
      ))}
      <Button type="submit" variant="primary" disabled={pending}>
        Add
      </Button>
    </form>
  );
}

// One company, every project it's filed in: the same record and the same
// people, scored separately against each project's pitch.
function ProjectFits({
  companyId,
  fits,
  projects,
  pending,
  act,
}: {
  companyId: string;
  fits: CompanyData["fits"];
  projects: { id: string; name: string }[];
  pending: boolean;
  act: <T>(work: () => Promise<{ ok: true; data: T } | { ok: false; error: string }>, onDone?: (data: T) => void) => void;
}) {
  const elsewhere = projects.filter((project) => !fits.some((fit) => fit.projectId === project.id));
  return (
    <Section title="Projects" description="The same company and people in each project, scored against that project's pitch. Messages from any project show below.">
      <ul className="divide-y divide-line border-y border-line text-[13px]">
        {fits.map((fit) => (
          <li key={fit.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
            <span className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="font-medium text-ink">{fit.project.name}</span>
              {fit.researchedAt ? <Score value={fit.score} /> : <span className="text-ink-faint">not researched</span>}
              <span className="text-ink-muted">· {fit.persona?.name ?? "No persona"}</span>
              {fit.status === "archived" ? <Status tone="neutral">archived</Status> : null}
            </span>
            <span className="flex gap-2">
              <Button size="sm" variant="ghost" disabled={pending} onClick={() => act(() => fileInProjectAction(companyId, fit.projectId, true), () => toast.success(`Researched for ${fit.project.name}`))}>
                {fit.researchedAt ? "Re-research" : "Research"}
              </Button>
              {fits.length > 1 ? (
                <Button size="sm" variant="ghost" disabled={pending} onClick={() => act(() => fileInProjectAction(companyId, fit.projectId, false), () => toast.success(`Removed from ${fit.project.name}`))}>
                  Remove
                </Button>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
      {elsewhere.length ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Select
            aria-label="Add to project"
            value=""
            disabled={pending}
            onChange={(event) => {
              const project = elsewhere.find((row) => row.id === event.target.value);
              if (project) act(() => fileInProjectAction(companyId, project.id, true), () => toast.success(`Added to ${project.name} and researched`));
            }}
            className="h-8 w-auto text-[13px]"
          >
            <option value="">Add to project…</option>
            {elsewhere.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </Select>
        </div>
      ) : null}
    </Section>
  );
}
