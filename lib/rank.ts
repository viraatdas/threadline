import type { Person } from "@/lib/db/schema";
import { readInTouch, readSlackUrl, type Channel } from "@/lib/domain";

// Who to contact first. A person's score is their company's fit (from
// research), how close their role is to the CI decision, and whether we can
// reach them, adjusted by what replies have shown so far. Every factor comes
// back as a plain reason so the owner can see why someone ranks where they do.

export const STAKEHOLDERS = ["decider", "champion", "user", "other", "unknown"] as const;
export type Stakeholder = (typeof STAKEHOLDERS)[number];

export const STAKEHOLDER_LABELS: Record<Stakeholder, string> = {
  decider: "Decision maker",
  champion: "Champion",
  user: "Hands-on",
  other: "Other role",
  unknown: "Role unknown",
};

const TECH = /engineer|engineering|developer|\bdev\b|ios|macos|mobile|swift|platform|infra|devops|\bsre\b|build|release|\bci\b|\bqa\b|quality|test|technical|technology/i;

// Why a step on this channel can't reach this person, or null when it can.
export function unreachableOn(
  person: Pick<Person, "email" | "emailStatus" | "twitterUrl" | "linkedinUrl"> & { metadata?: Record<string, unknown> },
  channel: Channel,
) {
  if (channel === "email") return !person.email || person.emailStatus === "bounced" ? "No usable email address" : null;
  if (channel === "x_dm") return person.twitterUrl ? null : "No X profile";
  if (channel === "slack") return readSlackUrl(person.metadata) ? null : "No Slack channel link";
  return person.linkedinUrl ? null : "No LinkedIn profile";
}

export function stakeholderOf(title: string | null | undefined): Stakeholder {
  if (!title?.trim()) return "unknown";
  if (/founder|\bceo\b|\bcto\b|\bpresident\b/i.test(title)) return "decider";
  // Chiefs and VPs decide when their remit covers engineering (not sales or marketing).
  if (/\bchief\b/i.test(title) && (TECH.test(title) || /executive|operating|product/i.test(title))) return "decider";
  if (/\bvp\b|vice president/i.test(title) && TECH.test(title)) return "decider";
  if (/head|director|lead|manager|principal|staff|architect/i.test(title) && TECH.test(title)) return "champion";
  if (TECH.test(title)) return "user";
  return "other";
}

const ROLE: Record<Stakeholder, { weight: number; reason: string }> = {
  decider: { weight: 1, reason: "can decide on CI spend" },
  champion: { weight: 0.9, reason: "owns the build pain and can bring it to a decider" },
  user: { weight: 0.65, reason: "feels slow Mac builds daily; a likely champion" },
  other: { weight: 0.25, reason: "role is far from CI" },
  unknown: { weight: 0.5, reason: "no title yet" },
};

export interface RankInput {
  title: string | null;
  email: string | null;
  emailStatus: "found" | "guessed" | "bounced" | null;
  linkedinUrl: string | null;
  twitterUrl: string | null;
  slackUrl?: string | null;
  company: { name: string; score: number | null; hook: string | null; fitSummary: string | null; targetTitles: string[] } | null;
  inTouch: boolean;
}

export interface Rank {
  score: number;
  stakeholder: Stakeholder;
  reasons: string[];
  // score = fit × role × reach × lift, capped at 100: shown as the breakdown.
  factors: { fit: number; role: number; reach: number; lift: number };
}

// `opensWith` is the channel a campaign starts on: someone reachable there
// counts as fully reachable for that campaign (an X poster for an X-first one).
export function rankPerson(input: RankInput, lifts: Lifts = {}, opensWith?: Channel): Rank {
  const stakeholder = stakeholderOf(input.title);
  const role = ROLE[stakeholder];
  // Research names the titles that buy at this company; a match counts as close to a decider.
  const targeted = Boolean(
    input.title &&
      input.company?.targetTitles.some((target) => {
        const a = target.toLowerCase();
        const b = input.title!.toLowerCase();
        return a.length > 1 && (b.includes(a) || a.includes(b));
      }),
  );
  const roleWeight = targeted ? Math.max(role.weight, 0.95) : role.weight;
  const reasons = [`${input.title?.trim() || STAKEHOLDER_LABELS[stakeholder]}: ${targeted && stakeholder !== "decider" ? "a title research says buys here" : role.reason}`];

  const fit = input.company?.score ?? 35;
  if (!input.company) reasons.push("no company on file");
  else if (input.company.score === null) reasons.push(`${input.company.name} isn't researched yet`);
  else {
    const why = clip(input.company.hook || input.company.fitSummary, 90);
    reasons.push(`${input.company.name} fit ${input.company.score}${why ? `: ${why}` : ""}`);
  }

  const usableEmail = input.email && input.emailStatus !== "bounced";
  const opensOn =
    opensWith === "x_dm"
      ? Boolean(input.twitterUrl)
      : opensWith === "slack"
        ? Boolean(input.slackUrl)
        : opensWith === "linkedin_invite" || opensWith === "linkedin_message"
          ? Boolean(input.linkedinUrl)
          : false;
  // An X DM or Slack check-in is opened prefilled and sent by hand.
  const reach = opensOn ? 1 : usableEmail ? (input.emailStatus === "guessed" ? 0.8 : 1) : input.slackUrl ? 0.9 : input.linkedinUrl ? 0.75 : input.twitterUrl ? 0.6 : 0.3;
  reasons.push(
    opensOn
      ? `on ${opensWith === "x_dm" ? "X" : opensWith === "slack" ? "Slack" : "LinkedIn"}, where this campaign starts`
      : usableEmail
      ? input.emailStatus === "guessed"
        ? "email guessed, unverified"
        : "email found"
      : input.slackUrl
        ? "Slack channel linked"
        : input.linkedinUrl
        ? "LinkedIn only"
        : input.twitterUrl
          ? "X only"
          : input.emailStatus === "bounced"
          ? "email bounced, no other way to reach"
          : "no way to reach yet",
  );

  const lift = lifts[stakeholder];
  if (lift && lift.lift !== 1) {
    reasons.push(`${STAKEHOLDER_LABELS[stakeholder]}s reply ${lift.lift.toFixed(1)}× average so far (${lift.replied}/${lift.contacted})`);
  }
  if (input.inTouch) reasons.push("you're already in touch");

  const factors = { fit, role: roleWeight, reach, lift: lift?.lift ?? 1 };
  return { score: Math.round(Math.min(100, fit * roleWeight * reach * factors.lift)), stakeholder, reasons, factors };
}

// What ranking reads from a company's fit for the project in view.
// `personaTitles` are the key stakeholders the owner named for its persona;
// they count like the titles research names.
export interface FitView {
  score: number | null;
  hook: string | null;
  fitSummary: string | null;
  targetTitles: string[];
  personaTitles: string[];
}

export function rankInputFor(
  person: Pick<Person, "title" | "email" | "emailStatus" | "linkedinUrl" | "twitterUrl" | "metadata">,
  company: { name: string } | null,
  fit: FitView | null,
): RankInput {
  return {
    title: person.title,
    email: person.email,
    emailStatus: person.emailStatus,
    linkedinUrl: person.linkedinUrl,
    twitterUrl: person.twitterUrl,
    slackUrl: readSlackUrl(person.metadata),
    company: company
      ? {
          name: company.name,
          score: fit?.score ?? null,
          hook: fit?.hook ?? null,
          fitSummary: fit?.fitSummary ?? null,
          targetTitles: [...(fit?.personaTitles ?? []), ...(fit?.targetTitles ?? [])],
        }
      : null,
    inTouch: Boolean(readInTouch(person.metadata)) && person.metadata.inTouchOverride !== true,
  };
}

// ── Learning from replies ────────────────────────────────────────────────────
// Reply rate per group, pulled toward the overall rate until there's enough
// data (PRIOR people's worth), so one early reply doesn't reorder everything.

export interface GroupStat {
  key: string;
  contacted: number;
  replied: number;
}
export type Lifts = Partial<Record<string, { lift: number; contacted: number; replied: number; rate: number }>>;

const PRIOR = 10;

export function learnLifts(groups: GroupStat[]): Lifts {
  const contacted = groups.reduce((sum, group) => sum + group.contacted, 0);
  const replied = groups.reduce((sum, group) => sum + group.replied, 0);
  if (!contacted || !replied) return {};
  const base = replied / contacted;
  const lifts: Lifts = {};
  for (const group of groups) {
    if (!group.contacted) continue;
    const smoothed = (group.replied + PRIOR * base) / (group.contacted + PRIOR);
    const lift = Math.round(Math.min(2, Math.max(0.5, smoothed / base)) * 10) / 10;
    lifts[group.key] = { lift, contacted: group.contacted, replied: group.replied, rate: group.replied / group.contacted };
  }
  return lifts;
}

function clip(value: string | null | undefined, max: number) {
  const text = value?.replace(/\s+/g, " ").trim();
  if (!text) return "";
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}
