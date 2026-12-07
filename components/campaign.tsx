"use client";

import { ExternalLink } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { findCampaignPeopleAction, launchCampaignAction, previewSequenceAction } from "@/app/(app)/actions";
import { PeopleTable } from "@/components/people";
import { SourceList } from "@/components/today";
import { Button, Section, Select, Status } from "@/components/ui";
import { CHANNEL_LABELS, type Channel } from "@/lib/domain";
import type { CampaignData } from "@/lib/queries";

type Preview = Awaited<ReturnType<typeof previewSequenceAction>> extends infer R ? (R extends { ok: true; data: infer D } ? D : never) : never;

export function CampaignView({
  data,
  campaigns,
  apollo,
}: {
  data: CampaignData;
  campaigns: { id: string; name: string }[];
  apollo: boolean;
}) {
  const { campaign, members, suggestions } = data;
  const count = (stages: string[]) => members.filter((member) => stages.includes(member.stage)).length;

  return (
    <div>
      <div className="flex flex-col gap-4 border-b border-line pb-6 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0 max-w-3xl">
          <Link href="/campaigns" className="text-[12px] text-ink-muted hover:text-ink">
            ← Campaigns
          </Link>
          <h1 className="mt-1 flex items-center gap-3 text-[26px] leading-[1.15] font-semibold tracking-[-0.03em]">
            {campaign.name}
            <Status tone={campaign.active ? "accent" : "neutral"}>{campaign.active ? "launched" : "not launched"}</Status>
          </h1>
          <p className="mt-2 text-[13px] leading-6 text-ink-muted">{campaign.angle}</p>
          <p className="mt-1 text-[12px] text-ink-faint">
            {data.categories.length ? (
              <>
                Default sequence for{" "}
                {data.categories.map((category, index) => (
                  <span key={category.id}>
                    {index ? ", " : ""}
                    <Link href={`/categories/${category.id}`} className="font-medium text-accent-strong hover:underline">
                      {category.name}
                    </Link>
                  </span>
                ))}
              </>
            ) : (
              <>
                No persona uses this as its sequence yet. Set it on a persona in{" "}
                <Link href="/projects" className="font-medium text-accent-strong hover:underline">
                  Projects
                </Link>
                .
              </>
            )}
          </p>
          <ol className="mt-3 flex flex-wrap gap-1.5 text-[12px]">
            {campaign.steps.map((step, index) => (
              <li key={index} className="rounded-[6px] border border-line px-2 py-1 text-ink-muted">
                {index === 0 ? "Day 0" : `+${step.waitDays}d`} · {CHANNEL_LABELS[step.channel]}
              </li>
            ))}
          </ol>
        </div>
        <dl className="grid shrink-0 grid-cols-4 gap-4 text-right text-[12px] text-ink-muted">
          {(
            [
              ["In sequence", count(["active"])],
              ["Replied", count(["replied", "meeting"])],
              ["Closed", count(["closed"])],
              ["Total", members.length],
            ] as const
          ).map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd className="text-[16px] font-semibold text-ink tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      </div>

      <LaunchBar campaignId={campaign.id} active={campaign.active} staged={count(["active"])} />

      <SequencePreview campaignId={campaign.id} people={[...members.filter((member) => member.stage === "active"), ...suggestions]} />

      <Section
        title={`In this campaign (${members.length})`}
        description={
          campaign.active
            ? "Everyone enrolled, with where they are in the sequence."
            : "Everyone enrolled. They wait here until you launch; nothing is drafted before that."
        }
      >
        <PeopleTable
          rows={members}
          campaigns={campaigns}
          apollo={apollo}
          defaultCampaignId={campaign.id}
          projectId={campaign.projectId}
          empty="No one enrolled yet. Pick from the best candidates below."
        />
      </Section>

      <Section
        title="Best next candidates"
        description={
          <>
            The highest-ranked people {data.categories.length ? `in ${data.categories.map((category) => category.name).join(", ")} ` : ""}not in any sequence
            and not already in touch with you. Enrolling drafts the first step on Today; nothing sends until you approve it.
            <ShortOfPeople {...data.shortOfPeople} channel={campaign.steps[0]?.channel} apollo={apollo} />
          </>
        }
        action={
          <FindPeopleButton
            campaignId={campaign.id}
            channel={campaign.steps[0]?.channel}
            // With nothing left to search, an email campaign can still look up addresses.
            disabled={!data.shortOfPeople.searchable && !(campaign.steps[0]?.channel === "email" && apollo && data.shortOfPeople.companies)}
          />
        }
      >
        <PeopleTable
          rows={suggestions}
          campaigns={campaigns}
          apollo={apollo}
          defaultCampaignId={campaign.id}
          projectId={campaign.projectId}
          empty={
            <>
              No candidates yet. See <Link href="/people" className="font-medium text-accent-strong hover:underline">People</Link>.
            </>
          }
        />
      </Section>
    </div>
  );
}

const reachedBy = (channel: Channel | undefined) =>
  channel === "email" ? "by email" : channel === "x_dm" ? "on X" : channel === "slack" ? "in Slack" : "on LinkedIn";

function ShortOfPeople({ companies, searchable, channel, apollo }: { companies: number; searchable: number; channel: Channel | undefined; apollo: boolean }) {
  if (!companies) return null;
  const lookups = channel === "email" && apollo ? "looks up to 5 verified emails there (an Apollo credit each)" : null;
  return (
    <span className="mt-1 block">
      {companies} good-fit {companies === 1 ? "company has" : "companies have"} nobody who decides or champions that you can reach {reachedBy(channel)}.{" "}
      {searchable
        ? `Find people searches YC, Apollo and the web for ${searchable === companies ? "them" : `the ${searchable} not searched this month`}, best fit first${lookups ? `, then ${lookups}` : ""}.`
        : `All were searched this month${lookups ? `; Find people still ${lookups}` : ""}. Add someone by hand or run a LinkedIn search from a company's page.`}
    </span>
  );
}

// Adds people to the CRM; enrolling them is still a choice made below.
function FindPeopleButton({ campaignId, channel, disabled }: { campaignId: string; channel: Channel | undefined; disabled: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const find = () =>
    startTransition(async () => {
      const result = await findCampaignPeopleAction(campaignId);
      if (!result.ok) return void toast.error(result.error);
      const { searched, added, reachable, emails, left, problems } = result.data;
      toast.success(
        `Searched ${searched} ${searched === 1 ? "company" : "companies"}: ${added} new ${added === 1 ? "person" : "people"}, ${reachable} more you can reach ${reachedBy(channel)}.${
          emails ? ` ${emails} verified email${emails === 1 ? "" : "s"}.` : ""
        }${left ? ` ${left} more to search; click again.` : ""}`,
      );
      if (problems.length) toast.warning(problems.join(" · "));
      router.refresh();
    });
  return (
    <Button size="sm" variant="primary" disabled={pending || disabled} onClick={find}>
      {pending ? "Finding people… (a minute or two)" : "Find people"}
    </Button>
  );
}

// Not launched: enrolled people wait and nothing is drafted. Launching drafts
// their first steps onto Today, where each still waits for a Send click.
function LaunchBar({ campaignId, active, staged }: { campaignId: string; active: boolean; staged: number }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const toggle = (launch: boolean) =>
    startTransition(async () => {
      const result = await launchCampaignAction(campaignId, launch);
      if (!result.ok) return void toast.error(result.error);
      const { drafted, waiting } = result.data;
      toast.success(
        launch
          ? `Launched. ${drafted} draft${drafted === 1 ? "" : "s"} on Today.${waiting ? ` ${waiting} more after their recent LinkedIn posts are read (a few minutes; Check replies on Today picks them up).` : ""}`
          : "Paused. Nothing new will be drafted.",
      );
      if (result.message) toast.warning(result.message);
      router.refresh();
    });
  return (
    <div className="mt-6 flex flex-col gap-3 rounded-[8px] border border-line px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <p className="text-[13px] leading-6 text-ink-muted">
        {active
          ? "Launched: due steps are drafted onto Today as they come up. Nothing sends until you click Send there."
          : `Not launched. ${staged ? `${staged} enrolled ${staged === 1 ? "person waits" : "people wait"} here; ` : "Enroll people below; "}nothing is drafted until you launch. Preview what they'd get first.`}
      </p>
      <Button size="sm" variant={active ? "ghost" : "primary"} disabled={pending} onClick={() => toggle(!active)}>
        {pending ? "Working…" : active ? "Pause" : "Launch"}
      </Button>
    </div>
  );
}

// Every step this campaign would send one person, written now from the CRM
// and a fresh web search, assuming no reply. Nothing is saved or sent.
function SequencePreview({ campaignId, people }: { campaignId: string; people: CampaignData["members"] }) {
  const options = people.filter((person, index) => people.findIndex((other) => other.id === person.id) === index).slice(0, 40);
  const [personId, setPersonId] = useState(options[0]?.id ?? "");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [pending, startTransition] = useTransition();
  if (!options.length) return null;
  const run = () =>
    startTransition(async () => {
      const result = await previewSequenceAction(campaignId, personId);
      if (!result.ok) return void toast.error(result.error);
      setPreview(result.data);
    });
  // Day each step lands on: the first at once, each later one after its wait.
  const days = (preview?.steps ?? []).reduce<number[]>((acc, step, index) => [...acc, index === 0 ? 0 : acc[index - 1]! + step.waitDays], []);
  return (
    <Section
      title="Preview"
      description="What this campaign would send someone, every step, written now from the CRM (persona, size, funding, role) and a fresh web search. Nothing is saved or sent."
    >
      <div className="flex flex-wrap items-center gap-2">
        <Select aria-label="Person to preview" value={personId} onChange={(event) => setPersonId(event.target.value)} className="h-8 w-auto max-w-full text-[13px]">
          {options.map((person) => (
            <option key={person.id} value={person.id}>
              {person.name}
              {person.company ? ` · ${person.company.name}` : ""}
            </option>
          ))}
        </Select>
        <Button size="sm" disabled={pending || !personId} onClick={run}>
          {pending ? "Writing…" : "Preview sequence"}
        </Button>
      </div>
      {preview ? (
        <div className="mt-4 grid gap-3">
          {preview.web.length ? (
            <div className="rounded-[8px] border border-line px-4 py-3 text-[12px] text-ink-muted">
              <p className="font-medium text-ink">From the web</p>
              <ul className="mt-1 grid gap-1">
                {preview.web.map((finding) => (
                  <li key={`${finding.url}${finding.fact}`}>
                    {finding.date} · {finding.fact}{" "}
                    {finding.url ? (
                      <a href={finding.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-accent-strong hover:underline">
                        source
                        <ExternalLink className="size-3" aria-hidden="true" />
                      </a>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {preview.steps.map((step, index) => {
            return (
              <article key={index} className="rounded-[8px] border border-line px-4 py-3">
                <p className="text-[12px] text-ink-muted">
                  Day {days[index]} · {CHANNEL_LABELS[step.channel]}
                  {step.subject ? ` · ${step.subject}` : ""}
                </p>
                {step.skipped ? (
                  <p className="mt-1 text-[13px] text-ink-faint">Skipped: {step.skipped.toLowerCase()}.</p>
                ) : (
                  <>
                    <p className="mt-1 whitespace-pre-line text-[13px] leading-6">{step.body}</p>
                    <div className="mt-2">
                      <SourceList sources={step.sources} />
                    </div>
                  </>
                )}
              </article>
            );
          })}
        </div>
      ) : null}
    </Section>
  );
}
