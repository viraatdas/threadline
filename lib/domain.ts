import { z } from "zod";

export const PERSON_STAGES = ["new", "active", "replied", "meeting", "closed"] as const;
export type PersonStage = (typeof PERSON_STAGES)[number];

export const COMPANY_STATUSES = ["new", "target", "archived"] as const;
export type CompanyStatus = (typeof COMPANY_STATUSES)[number];

export const CHANNELS = ["email", "linkedin_invite", "linkedin_message", "x_dm", "slack"] as const;
export type Channel = (typeof CHANNELS)[number];
export const LINKEDIN_CHANNELS = ["linkedin_invite", "linkedin_message"] as const satisfies Channel[];

export const CHANNEL_LABELS: Record<Channel, string> = {
  email: "Email",
  linkedin_invite: "LinkedIn invite",
  linkedin_message: "LinkedIn message",
  x_dm: "X DM",
  slack: "Slack",
};

export const campaignStepSchema = z.object({
  channel: z.enum(CHANNELS),
  // Days after the previous step was sent. Ignored for the first step.
  waitDays: z.number().int().min(0).max(60),
  guidance: z.string().trim().max(600).default(""),
});
export type CampaignStep = z.infer<typeof campaignStepSchema>;

// A project is the product being sold: research scores companies against
// its pitch and ICP, and drafts are written from them.
export const productSchema = z.object({
  name: z.string().trim().min(1).max(80),
  url: z.string().trim().url(),
  pitch: z.string().trim().min(1).max(2000),
  icp: z.string().trim().min(1).max(2000),
});
export type Product = z.infer<typeof productSchema>;

export const settingsSchema = z.object({
  senderName: z.string().trim().min(1).max(120),
  // Appended to every email, never written by the model.
  signature: z.string().max(600),
  dailyEmailLimit: z.number().int().min(0).max(200),
  dailyLinkedinLimit: z.number().int().min(0).max(100),
  // 200 for free LinkedIn accounts, 300 with Premium.
  inviteNoteLimit: z.number().int().min(0).max(300),
  // LinkedIn profiles whose recent posts the worker reads before drafting, per
  // 24h; 0 turns reading off.
  dailyActivityReads: z.number().int().min(0).max(100),
  // Verified-email lookups the hourly job makes in Apollo per day (one credit
  // each) for the best deciders and champions; 0 turns them off.
  dailyApolloLookups: z.number().int().min(0).max(500),
});
export type Settings = z.infer<typeof settingsSchema>;

export const DEFAULT_PROJECT: Product = {
  name: "Offstage",
  url: "https://offstage.cloud",
  pitch: [
    "Offstage gives agents and CI their own Mac: real macOS sandboxes (Mac Studio M5 Max, 128 GB, macOS 27, Xcode 27.2) behind a small API and SDK.",
    "Agents get a Mac from one setup prompt in Claude Code, Codex, or Cursor; they can run xcodebuild, swift test, simctl, drive desktop apps, and take screenshots.",
    "For CI, change `runs-on` to `offstage-macos` in GitHub Actions; every job gets a fresh Mac that is wiped afterwards.",
    "$1.10/hour billed per second, no seats or minimums, queue time is free, $5 free credit with no card.",
    "Enterprise offer: 1,000 credits.",
  ].join("\n"),
  icp: [
    "Teams shipping iOS/macOS apps who run CI on GitHub-hosted macOS runners (slow, 10x minute multiplier) or babysit their own Mac minis.",
    "Companies building AI agents that need to build, test, or operate Apple-platform software, or computer-use agents that need a real desktop.",
    "Best contacts: founders, CTOs, heads of engineering/platform/mobile, iOS leads, DevOps/infra owners.",
  ].join("\n"),
};

export const DEFAULT_SETTINGS: Settings = {
  senderName: "Viraat",
  signature: "Viraat\nOffstage · https://offstage.cloud",
  dailyEmailLimit: 40,
  dailyLinkedinLimit: 20,
  inviteNoteLimit: 200,
  dailyActivityReads: 25,
  dailyApolloLookups: 25,
};

export const DEFAULT_CAMPAIGN = {
  name: "Mac CI pain",
  angle:
    "They run iOS/macOS builds on GitHub-hosted macOS runners or their own Macs. Offstage is a drop-in `runs-on: offstage-macos` with a fresh M5 Max per job at $1.10/hr. Lead with the specific evidence we found (their workflow, their app, their launch).",
  steps: [
    { channel: "email", waitDays: 0, guidance: "Short first touch. Name the evidence, one sentence on Offstage, one low-friction ask." },
    { channel: "linkedin_invite", waitDays: 1, guidance: "Connection note, no pitch beyond one line. Under the note limit." },
    { channel: "email", waitDays: 3, guidance: "Reply in thread. Add one new concrete detail (price per build, setup is one line). Two sentences." },
    { channel: "linkedin_message", waitDays: 4, guidance: "Only if connected. Casual, one question." },
    { channel: "email", waitDays: 5, guidance: "Polite close-the-loop. Offer $5 free credit link. No guilt." },
  ] satisfies CampaignStep[],
};

// For people found through their own posts on X (`pnpm scout x`). X DMs are
// opened prefilled on Today and sent by the owner inside X.
export const X_CAMPAIGN = {
  name: "Saw your post on X",
  angle:
    "They posted about Mac build pain, Mac minis for agents, or macOS CI. Reply to what they actually said, as a fellow builder. Offstage gives them a fresh M5 Max per job or agent session, pay per second at $1.10/hr, `runs-on: offstage-macos` for CI.",
  steps: [
    { channel: "x_dm", waitDays: 0, guidance: "Reference their post in a few words. One line on Offstage. Ask if it would help." },
    { channel: "email", waitDays: 3, guidance: "Only if we have their email. Two sentences: the post, the offer." },
    { channel: "x_dm", waitDays: 5, guidance: "Short, friendly last nudge with one concrete detail (setup is one line). No guilt." },
  ] satisfies CampaignStep[],
};

// For companies building agents that need to drive or build on a real Mac.
export const AGENT_CAMPAIGN = {
  name: "Agents that need a Mac",
  angle:
    "They build AI agents that write, build or test Apple-platform software, or computer-use agents that need a real desktop. Offstage gives every agent session its own fresh Mac (M5 Max, Xcode 27.2) from one setup prompt in Claude Code, Codex or Cursor, at $1.10/hr per second. Lead with what their agent does.",
  steps: [
    { channel: "email", waitDays: 0, guidance: "Name what their agent does and where a real Mac fits. One sentence on Offstage, one question." },
    { channel: "linkedin_invite", waitDays: 2, guidance: "Short note about their agent. No pitch beyond one line." },
    { channel: "email", waitDays: 4, guidance: "Reply in thread with one concrete detail: setup is one prompt, $5 free credit. Two sentences." },
  ] satisfies CampaignStep[],
};

// What a fresh install's Offstage project starts with. `campaign` names the
// default campaign each category enrolls into.
export const DEFAULT_CATEGORIES = [
  {
    name: "Mac CI pain",
    description: "Teams shipping iOS/macOS apps or running Mac CI: they feel slow, expensive Mac builds.",
    audience: "ios, macos, mobile app, swift, iphone, ipad, app store, react native, xcode",
    targetTitles: ["CTO", "Head of Mobile", "iOS Lead", "Head of Engineering", "VP Engineering", "DevOps Lead", "Founder"],
    campaign: DEFAULT_CAMPAIGN.name,
  },
  {
    name: "Agents that need a Mac",
    description: "Companies building computer-use or coding agents that need a real Mac to build, test or drive apps.",
    audience: "computer use, desktop agent, browser agent, coding agent, computer-use agent",
    targetTitles: ["CTO", "Founder", "Head of AI", "Head of Engineering", "Founding Engineer", "Infrastructure Lead"],
    campaign: AGENT_CAMPAIGN.name,
  },
  {
    name: "Posted Mac pain on X",
    description: "People who posted about slow Mac CI, Xcode Cloud or buying Mac minis for agents, found with bird. Reach them by DM.",
    audience: null,
    targetTitles: [],
    campaign: X_CAMPAIGN.name,
  },
] as const;

// Titles to search for at a persona's companies, as the owner types them.
export const parseTitles = (value: string) =>
  [...new Set(value.split(",").map((title) => title.trim().replace(/\s+/g, " ")).filter(Boolean))].slice(0, 12);

// Contact the owner has had outside Threadline, stored on people.metadata.inTouch
// by the engine's check at enroll and before each send.
export const inTouchSchema = z.object({
  gmail: z.object({ threads: z.number(), lastAt: z.string().nullable() }).optional(),
  linkedin: z.object({ when: z.string().nullable() }).optional(),
  // Threadline already wrote to someone with this name under another record.
  threadline: z.object({ company: z.string().nullable(), lastAt: z.string().nullable() }).optional(),
  checkedAt: z.string(),
});
export type InTouch = z.infer<typeof inTouchSchema>;

export function readInTouch(metadata: Record<string, unknown>): InTouch | null {
  const parsed = inTouchSchema.safeParse(metadata.inTouch);
  return parsed.success ? parsed.data : null;
}

// Optional shared Slack channel or thread link stored on people.metadata.slackUrl
// (or on a sent message's metadata.slackUrl) for customer follow-up sequences.
export function readSlackUrl(metadata: Record<string, unknown> | null | undefined): string | null {
  const raw = typeof metadata?.slackUrl === "string" ? metadata.slackUrl.trim() : "";
  return /^https:\/\/(?:[a-z0-9-]+\.)?slack\.com\/\S+$/i.test(raw) ? raw : null;
}

// The signals a draft says it refers to (the post, launch or repo it
// mentions). Stored on the message so Today can link the owner to them.
const draftSourceSchema = z.object({
  kind: z.string(),
  title: z.string(),
  url: z.string().nullable(),
  date: z.string(),
});
export type DraftSource = z.infer<typeof draftSourceSchema>;

export function readSources(metadata: Record<string, unknown>): DraftSource[] {
  const parsed = z.array(draftSourceSchema).safeParse(metadata.sources);
  // Signal URLs come from scraped pages: only plain web links become hrefs.
  return parsed.success ? parsed.data.map((source) => ({ ...source, url: source.url && /^https?:\/\//i.test(source.url) ? source.url : null })) : [];
}

// ── Conversations ──────────────────────────────────────────────────────────
// What a reply means, read by the model when it arrives, so the owner sees at a
// glance who to answer first. Only "unsubscribe" acts on its own (it closes the
// person); everything else is a label and a suggestion.
export const REPLY_INTENTS = ["interested", "question", "not_now", "not_interested", "out_of_office", "unsubscribe", "referral", "other"] as const;
export type ReplyIntent = (typeof REPLY_INTENTS)[number];

export const REPLY_INTENT_LABELS: Record<ReplyIntent, string> = {
  interested: "Interested",
  question: "Has a question",
  not_now: "Not now",
  not_interested: "Not interested",
  out_of_office: "Out of office",
  unsubscribe: "Unsubscribe",
  referral: "Pointed to someone else",
  other: "Replied",
};

// Who wrote last once someone has replied: them (the owner owes an answer) or
// us (waiting on them). Kept on people.metadata.conversation.
const conversationSchema = z.object({
  lastFrom: z.enum(["them", "us"]),
  lastAt: z.string(),
  intent: z.enum(REPLY_INTENTS).optional(),
});
export type Conversation = z.infer<typeof conversationSchema>;

export function readConversation(metadata: Record<string, unknown>): Conversation | null {
  const parsed = conversationSchema.safeParse(metadata.conversation);
  return parsed.success ? parsed.data : null;
}

// How an owner's reply from a conversation is sent: into this Gmail thread,
// answering this message. Stored on the outbound message's metadata.reply.
const replyTargetSchema = z.object({
  threadId: z.string().max(200).optional(),
  inReplyTo: z.string().max(500).optional(),
  subject: z.string().max(300).optional(),
});
export type ReplyTarget = z.infer<typeof replyTargetSchema>;

export function readReplyTarget(metadata: Record<string, unknown>): ReplyTarget | null {
  const parsed = replyTargetSchema.safeParse(metadata.reply);
  return parsed.success ? parsed.data : null;
}

export const SIGNAL_LABELS: Record<string, string> = {
  x: "X post",
  web: "Web",
  github_macos_ci: "GitHub",
  github_ios: "GitHub",
  yc: "YC",
  hn: "Hacker News",
  website: "Website",
  hiring: "Hiring",
  linkedin: "LinkedIn",
  manual: "Note",
};

export function describeInTouch(touch: InTouch) {
  const day = (iso: string) =>
    new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Los_Angeles" });
  return [
    touch.gmail
      ? `${touch.gmail.threads === 1 ? "an email thread" : `${touch.gmail.threads} email threads`}${touch.gmail.lastAt ? `, last ${day(touch.gmail.lastAt)}` : ""}`
      : null,
    touch.linkedin ? `a LinkedIn conversation${touch.linkedin.when ? `, last ${touch.linkedin.when}` : ""}` : null,
    touch.threadline
      ? `Threadline already wrote to them as another record${touch.threadline.company ? ` at ${touch.threadline.company}` : ""}${touch.threadline.lastAt ? `, last ${day(touch.threadline.lastAt)}` : ""}`
      : null,
  ]
    .filter(Boolean)
    .join(" and ");
}

// ── Companies as CRM accounts ────────────────────────────────────────────────
export const PROSPECT_VIEWS = [
  { key: "all", label: "All" },
  { key: "hot", label: "Fit 70+" },
  { key: "unresearched", label: "Not researched" },
  { key: "ready", label: "Not contacted" },
  { key: "in_sequence", label: "In sequence" },
  { key: "replied", label: "Replied" },
  { key: "archived", label: "Archived" },
] as const;
export const PROSPECT_SORTS = [
  { key: "fit", label: "Fit" },
  { key: "size", label: "Size" },
  { key: "funding", label: "Latest funding" },
  { key: "added", label: "Newest" },
] as const;

// Where a company stands, from its people: the furthest any of them got.
export const COMPANY_PIPELINE = ["meeting", "replied", "in_sequence", "no_reply", "ready", "no_people"] as const;
export type CompanyPipeline = (typeof COMPANY_PIPELINE)[number];

export const PIPELINE_LABELS: Record<CompanyPipeline, string> = {
  meeting: "Meeting",
  replied: "Replied",
  in_sequence: "In sequence",
  no_reply: "No reply",
  ready: "Not contacted",
  no_people: "No people yet",
};

export function companyPipeline(counts: { people: number; active: number; replied: number; meeting: number; closed: number }): CompanyPipeline {
  if (counts.meeting) return "meeting";
  if (counts.replied) return "replied";
  if (counts.active) return "in_sequence";
  if (counts.closed) return "no_reply";
  return counts.people ? "ready" : "no_people";
}

export function formatMoney(amount: number): string {
  const units: [number, string][] = [
    [1e9, "B"],
    [1e6, "M"],
    [1e3, "K"],
  ];
  for (const [size, unit] of units) {
    if (amount >= size) {
      const value = amount / size;
      return `$${value >= 100 ? Math.round(value) : Math.round(value * 10) / 10}${unit}`;
    }
  }
  return `$${Math.round(amount)}`;
}

// "Series A, Mar 2025 · $14M raised", or null when nothing is known.
export function describeFunding(company: { fundingStage: string | null; fundingDate: Date | string | null; totalFunding: number | null }): string | null {
  const when = company.fundingDate
    ? new Date(company.fundingDate).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" })
    : null;
  const round = [company.fundingStage, when].filter(Boolean).join(", ");
  const raised = company.totalFunding ? `${formatMoney(company.totalFunding)} raised` : null;
  return [round, raised].filter(Boolean).join(" · ") || null;
}
