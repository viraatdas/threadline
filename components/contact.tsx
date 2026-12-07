"use client";

import { Mail, MessageSquare } from "lucide-react";
import type { ReactNode } from "react";

import { LinkedinMark, XMark } from "@/components/brand-icons";
import { Chip, cn } from "@/components/ui";

// Other projects this person's company is filed in (every one, with all
// projects in view), so the same person is never pitched twice unknowingly.
export function ProjectChips({ projects, projectId, inline }: { projects: { projectId: string; project: string }[]; projectId: string | null; inline?: boolean }) {
  const shown = projectId ? projects.filter((row) => row.projectId !== projectId) : projects.length > 1 ? projects : [];
  if (!shown.length) return null;
  const chips = shown.map((row) => (
    <Chip key={row.projectId} tone="blue" title="The same company is filed in this project too; it's one record">
      {projectId ? `Also in ${row.project}` : row.project}
    </Chip>
  ));
  return inline ? <>{chips}</> : <p className="mt-1 flex flex-wrap gap-1">{chips}</p>;
}

export function ContactLink({ href, label, icon: Icon, tone }: { href: string; label: string; icon: (props: { className?: string }) => ReactNode; tone?: "warning" }) {
  return (
    <a
      href={href}
      target={href.startsWith("mailto:") ? undefined : "_blank"}
      rel="noreferrer"
      title={label}
      aria-label={label}
      className={cn(
        "grid size-6 shrink-0 place-items-center rounded-[5px] transition-colors hover:bg-surface-subtle",
        tone === "warning" ? "text-warning" : "text-ink-muted hover:text-ink",
      )}
    >
      <Icon className="size-3.5" />
    </a>
  );
}

// Every way to reach someone, as links: email, Slack, LinkedIn, X.
export function PersonLinks({
  person,
}: {
  person: { name: string; email: string | null; emailStatus: string | null; linkedinUrl: string | null; twitterUrl: string | null; slackUrl?: string | null };
}) {
  if (!person.email && !person.slackUrl && !person.linkedinUrl && !person.twitterUrl) return <span className="text-[11px] text-ink-faint">no contact</span>;
  return (
    <>
      {person.email ? (
        <ContactLink
          href={`mailto:${person.email}`}
          label={`${person.email}${person.emailStatus === "guessed" ? " (guessed, unverified)" : ""}`}
          icon={Mail}
          {...(person.emailStatus === "guessed" ? { tone: "warning" as const } : {})}
        />
      ) : null}
      {person.slackUrl ? <ContactLink href={person.slackUrl} label={`${person.name} in Slack`} icon={MessageSquare} /> : null}
      {person.linkedinUrl ? <ContactLink href={person.linkedinUrl} label={`${person.name} on LinkedIn`} icon={LinkedinMark} /> : null}
      {person.twitterUrl ? <ContactLink href={person.twitterUrl} label={`${person.name} on X`} icon={XMark} /> : null}
    </>
  );
}

