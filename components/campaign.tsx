"use client";

import Link from "next/link";

import { PeopleTable } from "@/components/people";
import { Section, Status } from "@/components/ui";
import { CHANNEL_LABELS } from "@/lib/domain";
import type { CampaignData } from "@/lib/queries";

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
          <h1 className="mt-1 flex items-center gap-3 text-[28px] leading-[1.15] font-semibold tracking-[-0.035em]">
            {campaign.name}
            <Status tone={campaign.active ? "accent" : "neutral"}>{campaign.active ? "active" : "paused"}</Status>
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
                No category uses this as its sequence yet. Set it on a category in{" "}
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

      <Section title={`In this campaign (${members.length})`} description="Everyone enrolled, with where they are in the sequence.">
        <PeopleTable
          rows={members}
          campaigns={campaigns}
          apollo={apollo}
          defaultCampaignId={campaign.id}
          empty="No one enrolled yet. Pick from the best candidates below."
        />
      </Section>

      <Section
        title="Best next candidates"
        description={`The highest-ranked people ${data.categories.length ? `in ${data.categories.map((category) => category.name).join(", ")} ` : ""}not in any sequence and not already in touch with you. Enrolling drafts the first step on Today; nothing sends until you approve it.`}
      >
        <PeopleTable
          rows={suggestions}
          campaigns={campaigns}
          apollo={apollo}
          defaultCampaignId={campaign.id}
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
