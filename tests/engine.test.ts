import { randomBytes } from "node:crypto";

import { PGlite } from "@electric-sql/pglite";
import { and, eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import { migrate as migratePostgres } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

import * as schema from "@/lib/db/schema";
import { readSources } from "@/lib/domain";

const harness = vi.hoisted(() => ({
  db: undefined as unknown,
  sent: [] as Record<string, unknown>[],
  reply: null as null | { at: Date; snippet: string; from: string; bounced: boolean; threadId?: string },
  replyFrom: "extra@acme.dev",
  linkedinStarts: [] as Record<string, unknown>[],
  linkedinOutcome: { status: "completed", data: null } as Record<string, unknown>,
  inboxRuns: 0,
  inbox: { conversations: [] } as unknown,
  // Gmail threads the owner has outside Threadline, and whether Gmail answers.
  gmailThreads: [] as { email: string; id: string; at: Date }[],
  gmailDown: false,
  // What the YC directory and Apollo return to the hourly fill.
  ycFound: { source: "yc", warnings: [], companies: [] } as Record<string, unknown>,
  ycSearches: 0,
  apolloPeople: [] as { name: string; title: string; apolloId?: string; apolloHasEmail?: boolean }[],
  apolloLookups: 0,
  companyLookups: 0,
  // What drafts were written from, what the web search returns, and the titles people search asked Apollo for.
  draftInputs: [] as { crm?: unknown; signals: { kind: string; title: string }[] }[],
  webFindings: [] as { fact: string; url: string; date: string }[],
  webSearches: 0,
  // What a web search for people returns, by company name, and who was searched.
  webPeople: {} as Record<string, { name: string; title: string | null; linkedinUrl: string | null }[]>,
  webPeopleSearches: [] as string[],
  apolloTitles: [] as (string[] | undefined)[],
  // What Exa returns: companies for a persona, people by company name; and what was asked.
  exaCompanies: [] as Record<string, unknown>[],
  exaCompanySearches: [] as { query: string; excludeDomains: string[] }[],
  exaPeople: {} as Record<string, { name: string; title: string; linkedinUrl: string }[]>,
  exaPeopleSearches: [] as string[],
  acceptsMail: false,
  // What a reply is read as, and the Gmail threads a conversation shows.
  replyIntent: "interested" as string,
  threads: {} as Record<string, { id: string; threadId: string; at: Date; from: string; fromUs: boolean; subject: string; messageId: string | null; text: string }[]>,
  // LinkedIn activity reads: off unless a test turns the worker on for them.
  activityOn: false,
  activityStarts: [] as string[],
  activityRuns: {} as Record<string, Record<string, unknown>>,
}));

vi.mock("@/lib/db/client", () => ({ getDatabase: () => harness.db }));

vi.mock("@/lib/ai", () => ({
  researchCompany: async () => ({ score: 88, fitSummary: "Runs macOS CI.", hook: "Your ios.yml", targetTitles: ["CTO"] }),
  draftStep: async (input: {
    stepIndex: number;
    history: unknown[];
    campaign: { steps: { channel: string }[] };
    crm?: unknown;
    signals: { kind: string; title: string; url: string | null; observedAt: Date }[];
  }) => {
    harness.draftInputs.push({ crm: input.crm, signals: input.signals });
    const channel = input.campaign.steps[input.stepIndex]!.channel;
    const firstEmail = channel === "email" && input.history.length === 0;
    // Like the model, cite the web finding the message opens with.
    const sources = input.signals
      .filter((signal) => signal.kind === "web")
      .slice(0, 1)
      .map((signal) => ({ kind: signal.kind, title: signal.title, url: signal.url, date: signal.observedAt.toISOString().slice(0, 10) }));
    return { subject: firstEmail ? "mac ci at acme" : null, body: `step ${input.stepIndex + 1} body`, sources };
  },
  searchWeb: async () => {
    harness.webSearches += 1;
    return harness.webFindings;
  },
  classifyReply: async () => harness.replyIntent,
  draftReply: async () => "Happy to show you. Does Tuesday work?",
  findPeopleOnWeb: async (input: { company: { name: string } }) => {
    harness.webPeopleSearches.push(input.company.name);
    return harness.webPeople[input.company.name] ?? [];
  },
}));

vi.mock("@/lib/gmail", () => ({
  GmailClient: {
    load: async () => ({
      email: "owner@exla.ai",
      send: async (input: Record<string, unknown>) => {
        harness.sent.push(input);
        const n = harness.sent.length;
        return { id: `gm-${n}`, threadId: "thread-1", rfcMessageId: `<msg-${n}@mail.gmail.com>` };
      },
      otherThreadsWith: async (email: string, exclude: string[], since?: Date) => {
        if (harness.gmailDown) throw new Error("Gmail 503");
        const threads = harness.gmailThreads.filter(
          (thread) => thread.email === email && !exclude.includes(thread.id) && (!since || thread.at >= since),
        );
        const last = Math.max(...threads.map((thread) => thread.at.getTime()));
        return { threads: threads.length, lastAt: threads.length ? new Date(last) : null };
      },
      findReply: async (input: { email?: string | null; since: Date }) =>
        input.email === harness.replyFrom && harness.reply && harness.reply.at >= input.since ? harness.reply : null,
      readThread: async (threadId: string) => harness.threads[threadId] ?? [],
      verify: async () => {
        if (harness.gmailDown) throw new Error("Gmail API request failed (HTTP 401).");
      },
    }),
  },
}));

vi.mock("@/lib/sources/yc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sources/yc")>()),
  searchYcDirectory: async () => {
    harness.ycSearches += 1;
    return harness.ycFound;
  },
}));

vi.mock("@/lib/sources/apollo", () => ({
  apolloFindPeople: async (input: { titles?: string[] }) => {
    harness.apolloTitles.push(input.titles);
    return harness.apolloPeople;
  },
  apolloCompanyFacts: async (input: { domain: string }) => {
    harness.companyLookups += 1;
    if (input.domain !== "sourced.dev") return undefined;
    return {
      employees: 140,
      engineers: 38,
      fundingStage: "Series B",
      fundingDate: "2026-03-01T00:00:00.000Z",
      totalFunding: 42_000_000,
      foundedYear: 2019,
      industry: "Mobile apps",
      location: "Austin, Texas, United States",
      headcountGrowth12m: 21.5,
      fundingEvents: [{ date: "2026-03-01T00:00:00.000Z", type: "Series B", amount: 30_000_000, investors: "Example Ventures" }],
    };
  },
  // Like the real search: first names only, with an id a lookup can use.
  apolloRevealEmail: async (input: { name: string; apolloId?: string; domain?: string }) => {
    harness.apolloLookups += 1;
    if (!input.apolloId) return {};
    return { email: `${input.name.split(" ")[0]!.toLowerCase()}@${input.domain}`, name: `${input.name} Fullname` };
  },
}));

vi.mock("@/lib/sources/exa", () => ({
  exaFindCompanies: async (input: { query: string; excludeDomains?: string[] }) => {
    harness.exaCompanySearches.push({ query: input.query, excludeDomains: input.excludeDomains ?? [] });
    return { source: "exa", warnings: [], companies: harness.exaCompanies };
  },
  exaFindPeople: async (input: { company: { name: string } }) => {
    harness.exaPeopleSearches.push(input.company.name);
    return harness.exaPeople[input.company.name] ?? [];
  },
}));

vi.mock("@/lib/sources/email-guess", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sources/email-guess")>()),
  domainAcceptsMail: async () => harness.acceptsMail,
}));

vi.mock("@/lib/linkedin", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/linkedin")>();
  const client = {
    startConnectionRequest: async (personUrl: string, note: string) => {
      harness.linkedinStarts.push({ kind: "invite", personUrl, note });
      return "wf-1";
    },
    startMessage: async (personUrl: string, text: string) => {
      harness.linkedinStarts.push({ kind: "message", personUrl, text });
      return "wf-2";
    },
    waitFor: async (workflowId: string) => ({ workflowId, ...harness.linkedinOutcome }),
    startInboxCheck: async () => {
      harness.inboxRuns += 1;
      return "inbox-run";
    },
    startActivityRead: async (personUrl: string) => {
      if (!harness.activityOn) throw new Error("Browser worker request failed (HTTP 503).");
      harness.activityStarts.push(personUrl);
      return `activity-${harness.activityStarts.length}`;
    },
    workflow: async (workflowId: string) =>
      workflowId.startsWith("activity-")
        ? { workflowId, ...(harness.activityRuns[workflowId] ?? { status: "running" }) }
        : { workflowId, status: "completed", data: harness.inbox },
  };
  return { ...actual, LinkedinClient: { load: async () => client } };
});

const { ingest } = await import("@/lib/ingest");
const { ensureDefaults, loadProducts } = await import("@/lib/seed");
const engine = await import("@/lib/engine");
const queries = await import("@/lib/queries");
const { saveSettings, loadSettings, saveRuntimeState, loadRuntimeState } = await import("@/lib/store");

type Db = ReturnType<typeof drizzle<typeof schema>>;
let db: Db;
let campaignId: string;
let close: () => Promise<void> = async () => undefined;

// In-memory PGlite by default; a real Postgres (as CI and production use) when
// TEST_DATABASE_URL is set. That database is wiped, so it must be a test one.
beforeAll(async () => {
  process.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  const url = process.env.TEST_DATABASE_URL;
  if (url) {
    if (!/test/i.test(url)) throw new Error("TEST_DATABASE_URL must name a disposable *test* database.");
    const client = postgres(url, { max: 4, prepare: false, onnotice: () => undefined });
    const real = drizzlePostgres(client, { schema });
    await real.execute(sql`drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;`);
    await migratePostgres(real, { migrationsFolder: "migrations" });
    db = real as unknown as Db;
    close = () => client.end();
  } else {
    db = drizzle(new PGlite(), { schema });
    await migrate(db, { migrationsFolder: "migrations" });
  }
  harness.db = db;
  const [campaign] = await db
    .insert(schema.campaigns)
    .values({
      name: "Mac CI pain",
      angle: "They run macOS CI.",
      steps: [
        { channel: "email", waitDays: 0, guidance: "" },
        { channel: "linkedin_invite", waitDays: 1, guidance: "" },
        { channel: "email", waitDays: 3, guidance: "" },
      ],
    })
    .returning();
  campaignId = campaign!.id;
});

afterAll(() => close());

const person = async (name: string) => {
  const [row] = await db.select().from(schema.people).where(eq(schema.people.name, name));
  return row!;
};
const firstProjectId = async () => (await db.select().from(schema.projects).orderBy(schema.projects.createdAt).limit(1))[0]!.id;
const fitsOf = async (companyId: string) => db.select().from(schema.fits).where(eq(schema.fits.companyId, companyId));
const draftsFor = async (personId: string) =>
  db.select().from(schema.messages).where(eq(schema.messages.personId, personId)).orderBy(schema.messages.step);

describe("seed", () => {
  it("starts a fresh install with the Offstage project, its campaigns and categories, once", async () => {
    // An owner who edited the pitch in Settings before projects existed keeps it.
    await db.insert(schema.settings).values({ id: "owner", value: { productName: "Offstage", pitch: "Macs for agents and CI, per second." } });
    const [first, second] = await Promise.all([ensureDefaults(), ensureDefaults()]);
    expect(second!.id).toBe(first!.id);
    expect(await db.select().from(schema.projects)).toHaveLength(1);
    expect(first).toMatchObject({ name: "Offstage", url: "https://offstage.cloud", pitch: "Macs for agents and CI, per second." });

    // Campaigns from before projects are kept and join it; categories link to them by name.
    const campaigns = await db.select().from(schema.campaigns);
    expect(campaigns.map((campaign) => [campaign.id, campaign.projectId])).toEqual([[campaignId, first!.id]]);
    const categories = await db.select().from(schema.categories);
    expect(categories.map((category) => category.name).sort()).toEqual(["Agents that need a Mac", "Mac CI pain", "Posted Mac pain on X"]);
    expect(categories.every((category) => category.projectId === first!.id)).toBe(true);
    expect(categories.find((category) => category.name === "Mac CI pain")).toMatchObject({ campaignId, audience: expect.stringContaining("ios") });
    const x = categories.find((category) => category.name === "Posted Mac pain on X")!;
    expect(x).toMatchObject({ audience: null, campaignId: null });

    // Research and drafts sell the project's product.
    expect((await loadProducts())(x.projectId)).toMatchObject({ name: "Offstage", pitch: "Macs for agents and CI, per second." });
    // The seeded audiences would source on every hourly fill below; these tests add their own.
    await db.update(schema.categories).set({ active: false });
  });
});

describe("ingest", () => {
  it("dedupes companies, signals and people across sources and fills gaps", async () => {
    const found = {
      source: "github",
      warnings: [],
      companies: [
        {
          name: "Acme",
          githubLogin: "acme",
          signals: [{ kind: "github_macos_ci" as const, title: "Runs macOS CI", strength: 3 as const, dedupeKey: "github:acme/app:ci.yml" }],
          people: [],
        },
      ],
    };
    const projectId = await firstProjectId();
    const first = await ingest(found, { projectId });
    const again = await ingest(found, { projectId });
    expect(first.newCompanies).toBe(1);
    expect(again).toMatchObject({ newCompanies: 0, signals: 0 });

    const yc = await ingest({
      source: "yc",
      warnings: [],
      companies: [
        {
          name: "Acme Inc",
          domain: "acme.dev",
          githubLogin: "acme",
          ycBatch: "Winter 2026",
          signals: [],
          people: [
            { name: "Ada Founder", title: "CTO", email: "ada@acme.dev", emailStatus: "found" as const },
            { name: "Lin Kedin", title: "Head of Mobile", linkedinUrl: "https://www.linkedin.com/in/linkedin-lin" },
          ],
        },
      ],
    });
    expect(yc.newCompanies).toBe(0);
    expect(yc.newPeople).toBe(2);
    const companies = await db.select().from(schema.companies);
    expect(companies).toHaveLength(1);
    expect(companies[0]).toMatchObject({ name: "Acme", domain: "acme.dev", ycBatch: "Winter 2026", source: "github" });
  });
});

describe("sequence", () => {
  it("drafts the first reachable step for each person on enroll", async () => {
    const ada = await person("Ada Founder");
    const lin = await person("Lin Kedin");
    const result = await engine.enroll([ada.id, lin.id], campaignId);
    expect(result).toMatchObject({ enrolled: 2, drafted: 2 });

    expect((await person("Ada Founder")).metadata).not.toHaveProperty("inTouch");
    const adaDrafts = await draftsFor(ada.id);
    expect(adaDrafts.map((m) => [m.step, m.channel, m.status])).toEqual([[0, "email", "draft"]]);
    // Lin has no email: step 1 is skipped, the LinkedIn invite is drafted.
    const linDrafts = await draftsFor(lin.id);
    expect(linDrafts.map((m) => [m.step, m.status])).toEqual([
      [0, "skipped"],
      [1, "draft"],
    ]);
  });

  it("sends an approved email once, with the owner's edits and signature", async () => {
    const ada = await person("Ada Founder");
    const [draft] = await draftsFor(ada.id);
    const preview = await engine.previewEmail({ messageId: draft!.id, subject: "quick q", body: "Edited body" });
    expect(preview).toMatchObject({ to: "ada@acme.dev", name: "Ada Founder", subject: "quick q", body: expect.stringContaining("Edited body\n\nViraat") });
    expect(harness.sent).toHaveLength(0);
    expect((await draftsFor(ada.id))[0]).toMatchObject({ status: "draft", body: draft!.body });
    const outcome = await engine.sendMessage(draft!.id, { subject: "quick q", body: "Edited body" });
    expect(outcome).toEqual({ status: "sent" });
    expect(await engine.sendMessage(draft!.id)).toMatchObject({ status: "skipped" });
    expect(harness.sent).toHaveLength(1);
    expect(harness.sent[0]).toMatchObject({ to: "ada@acme.dev", subject: "quick q" });
    expect(String(harness.sent[0]!.body)).toContain("Edited body\n\nViraat");
    expect(harness.sent[0]).toMatchObject({ subject: preview.subject, body: preview.body, to: preview.to });

    const after = await person("Ada Founder");
    expect(after.nextStep).toBe(1);
    expect(after.nextStepAt!.getTime() - Date.now()).toBeGreaterThan(23 * 3600_000);
  });

  it("threads the follow-up email under the first one", async () => {
    const ada = await person("Ada Founder");
    await db.update(schema.people).set({ nextStepAt: new Date(Date.now() - 1000) }).where(eq(schema.people.id, ada.id));
    await engine.draftDue();
    const drafts = await draftsFor(ada.id);
    // Ada has no LinkedIn, so the invite is skipped and the follow-up drafted.
    expect(drafts.map((m) => [m.step, m.status])).toEqual([
      [0, "sent"],
      [1, "skipped"],
      [2, "draft"],
    ]);
    expect(await engine.previewEmail({ messageId: drafts[2]!.id, body: drafts[2]!.body })).toMatchObject({ subject: "Re: quick q" });
    await engine.sendMessage(drafts[2]!.id);
    expect(harness.sent[1]).toMatchObject({
      subject: "Re: quick q",
      threadId: "thread-1",
      inReplyTo: "<msg-1@mail.gmail.com>",
    });
  });

  it("enforces the daily email limit", async () => {
    await saveSettings({ ...(await loadSettings()), dailyEmailLimit: 1 });
    const [company] = await db.select().from(schema.companies);
    const [extra] = await db
      .insert(schema.people)
      .values({ companyId: company!.id, name: "Extra Person", email: "extra@acme.dev", emailStatus: "found", source: "manual" })
      .returning();
    await engine.enroll([extra!.id], campaignId);
    const [draft] = await draftsFor(extra!.id);
    const outcome = await engine.sendMessage(draft!.id);
    expect(outcome.status).toBe("failed");
    expect(outcome).toMatchObject({ detail: expect.stringContaining("Daily email limit") });
    const [stored] = await draftsFor(extra!.id);
    expect(stored).toMatchObject({ status: "failed", sentAt: null });
    await saveSettings({ ...(await loadSettings()), dailyEmailLimit: 40 });
  });

  it("sends a LinkedIn invite and treats 'already connected' as done", async () => {
    const lin = await person("Lin Kedin");
    const drafts = await draftsFor(lin.id);
    expect(await engine.sendMessage(drafts[1]!.id)).toEqual({ status: "sent" });
    expect(harness.linkedinStarts[0]).toMatchObject({ kind: "invite", personUrl: "https://www.linkedin.com/in/linkedin-lin" });

    const extra = await person("Extra Person");
    await db
      .update(schema.people)
      .set({ linkedinUrl: "https://www.linkedin.com/in/extra" })
      .where(eq(schema.people.id, extra.id));
    const [emailDraft] = await draftsFor(extra.id);
    await engine.skipMessage(emailDraft!.id);
    await engine.draftDue();
    const invite = (await draftsFor(extra.id)).find((m) => m.step === 1)!;
    harness.linkedinOutcome = { status: "failed", code: "alreadyConnected", message: "Already connected." };
    expect(await engine.sendMessage(invite.id)).toMatchObject({ status: "skipped" });
    expect((await person("Extra Person")).nextStep).toBe(2);
    harness.linkedinOutcome = { status: "completed", data: null };
  });

  it("stops the sequence when they reply and never sends after that", async () => {
    const extra = await person("Extra Person");
    // Give Extra a sent email so the reply check has a thread to look at.
    await db.insert(schema.messages).values({
      personId: extra.id,
      campaignId,
      channel: "email",
      status: "sent",
      body: "earlier",
      sentAt: new Date(Date.now() - 3600_000),
      threadId: "thread-x",
    });
    await db
      .update(schema.people)
      .set({ lastContactedAt: new Date(Date.now() - 3600_000), nextStepAt: new Date(Date.now() - 1000) })
      .where(eq(schema.people.id, extra.id));
    await engine.draftDue();
    const pending = (await draftsFor(extra.id)).find((m) => m.status === "draft")!;

    harness.reply = { at: new Date(), snippet: "Sounds interesting, send details", from: "Extra <extra@acme.dev>", bounced: false };
    const summary = await engine.refresh();
    expect(summary.replies).toBeGreaterThanOrEqual(1);
    const after = await person("Extra Person");
    expect(after.stage).toBe("replied");
    const messages = await draftsFor(extra.id);
    expect(messages.find((m) => m.id === pending.id)?.status).toBe("skipped");
    expect(messages.some((m) => m.direction === "in" && m.body.includes("Sounds interesting"))).toBe(true);

    const sentBefore = harness.sent.length;
    expect(await engine.sendMessage(pending.id)).toMatchObject({ status: "skipped" });
    expect(harness.sent).toHaveLength(sentBefore);
    harness.reply = null;
  });

  it("closes the sequence as no_reply after the last step's grace period", async () => {
    const ada = await person("Ada Founder");
    expect(ada.nextStep).toBe(3);
    await db.update(schema.people).set({ nextStepAt: new Date(Date.now() - 1000) }).where(eq(schema.people.id, ada.id));
    const result = await engine.draftDue();
    expect(result.closed).toBe(1);
    expect(await person("Ada Founder")).toMatchObject({ stage: "closed", closedReason: "no_reply" });
  });
});

describe("page loaders", () => {
  it("load every surface from the same data", async () => {
    const today = await queries.loadToday();
    expect(today.stats.sentWeek).toBeGreaterThanOrEqual(3);
    expect(today.stats.repliesWeek).toBe(1);
    expect(today.replies[0]?.person.name).toBe("Extra Person");

    const prospects = await queries.loadProspects({ projectId: null, view: "all" });
    expect(prospects[0]).toMatchObject({ name: "Acme", signalCount: 1, topStrength: 3, peopleCount: 3 });
    expect(await queries.loadProspects({ projectId: null, q: "nomatch" })).toEqual([]);

    const company = await queries.loadCompany(prospects[0]!.id, null);
    expect(company?.people).toHaveLength(3);
    expect(company?.messages.length).toBeGreaterThan(3);

    const [campaign] = await queries.loadCampaigns();
    expect(campaign).toMatchObject({ enrolled: 3, replied: 1 });
    expect(campaign!.sent).toBeGreaterThanOrEqual(3);

    const settings = await queries.loadSettingsData();
    expect(settings.settings.senderName).toBe("Viraat");
    expect(settings.gmail).toBeNull();
  });
});

describe("X", () => {
  it("imports a poster from bird, drafts an X DM, and records it sent without any API call", async () => {
    const { parseBirdSearch } = await import("@/lib/sources/x");
    const found = parseBirdSearch(
      JSON.stringify([
        {
          id: "9001",
          text: "our macos runners are so slow",
          author: { username: "pat_ships", name: "Pat Ships" },
          authorId: "77",
          _raw: { core: { user_results: { result: { legacy: { description: "founder", followers_count: 300 } } } } },
        },
      ]),
    );
    const first = await ingest(found);
    const again = await ingest(found);
    expect(first).toMatchObject({ newCompanies: 1, newPeople: 1 });
    expect(again).toMatchObject({ newCompanies: 0, newPeople: 0, signals: 0 });
    const pat = await person("Pat Ships");
    expect(pat).toMatchObject({ twitterUrl: "https://x.com/pat_ships", metadata: { xUserId: "77" } });

    const [xCampaign] = await db
      .insert(schema.campaigns)
      .values({
        name: "Saw your post",
        angle: "They posted about it.",
        steps: [
          { channel: "x_dm", waitDays: 0, guidance: "" },
          { channel: "email", waitDays: 3, guidance: "" },
        ],
      })
      .returning();
    await engine.enroll([pat.id], xCampaign!.id);
    const [dm] = await draftsFor(pat.id);
    expect(dm).toMatchObject({ channel: "x_dm", status: "draft" });

    const sentBefore = harness.sent.length;
    const startsBefore = harness.linkedinStarts.length;
    expect(await engine.sendMessage(dm!.id, { body: "edited dm" })).toEqual({ status: "sent" });
    expect(harness.sent).toHaveLength(sentBefore);
    expect(harness.linkedinStarts).toHaveLength(startsBefore);
    const [after] = await draftsFor(pat.id);
    expect(after).toMatchObject({ status: "sent", body: "edited dm" });
    expect(await person("Pat Ships")).toMatchObject({ nextStep: 1, stage: "active" });
    const today = await queries.loadToday();
    expect(today.queue.map((row) => row.message.id)).not.toContain(dm!.id);
    expect(today.recent.find((row) => row.message.id === dm!.id)).toMatchObject({
      person: { id: pat.id, name: "Pat Ships" },
      message: { status: "sent", channel: "x_dm", body: "edited dm" },
    });
    // History is loaded from the database, so opening another tab or reloading
    // doesn't lose the person or the edited text.
    expect((await queries.loadToday()).recent.map((row) => row.message.id)).toContain(dm!.id);
  });
});

describe("LinkedIn replies", () => {
  it("starts an inbox run on one refresh, collects it on the next, and stops the sequence", async () => {
    await ingest({
      source: "manual",
      warnings: [],
      companies: [
        {
          name: "Replyco",
          domain: "replyco.dev",
          signals: [],
          people: [{ name: "Rae Plier", title: "CTO", linkedinUrl: "https://www.linkedin.com/in/rae" }],
        },
      ],
    });
    const rae = await person("Rae Plier");
    const [linkedinOnly] = await db
      .insert(schema.campaigns)
      .values({ name: "LinkedIn only", angle: "x", steps: [{ channel: "linkedin_invite", waitDays: 0, guidance: "" }, { channel: "linkedin_message", waitDays: 2, guidance: "" }] })
      .returning();
    await engine.enroll([rae.id], linkedinOnly!.id);
    const [invite] = await draftsFor(rae.id);
    harness.linkedinOutcome = { status: "completed", data: null };
    expect(await engine.sendMessage(invite!.id)).toEqual({ status: "sent" });

    await saveRuntimeState({ linkedinInboxRun: null, linkedinInboxCheckedAt: "2020-01-01T00:00:00.000Z" });
    const runsBefore = harness.inboxRuns;
    await engine.refresh();
    expect(harness.inboxRuns).toBe(runsBefore + 1);
    expect((await person("Rae Plier")).stage).toBe("active");

    harness.inbox = { conversations: [{ name: "Rae Plier", lastMessageFromThem: true, preview: "Sure, send details", when: "2:14 PM" }] };
    const second = await engine.refresh();
    expect(second.replies).toBeGreaterThanOrEqual(1);
    expect((await person("Rae Plier")).stage).toBe("replied");
    // The same read keeps the conversation list for the "already in touch" check.
    expect((await loadRuntimeState()).linkedinConversations).toEqual([{ name: "Rae Plier", when: "2:14 PM" }]);
    // The run was collected; the next one waits for the interval.
    await engine.refresh();
    expect(harness.inboxRuns).toBe(runsBefore + 1);
  });
});

describe("already in touch", () => {
  let warmCampaignId: string;
  const addPerson = async (name: string, email: string | null) => {
    const [company] = await db.insert(schema.companies).values({ name: `${name} Co`, source: "manual" }).returning();
    const [row] = await db
      .insert(schema.people)
      .values({ companyId: company!.id, name, email, emailStatus: email ? "found" : null, source: "manual" })
      .returning();
    return row!;
  };
  const includeAnyway = (id: string) =>
    db
      .update(schema.people)
      .set({ metadata: sql`${schema.people.metadata} || '{"inTouchOverride": true}'::jsonb` })
      .where(eq(schema.people.id, id));

  beforeAll(async () => {
    const [campaign] = await db
      .insert(schema.campaigns)
      .values({
        name: "Two emails",
        angle: "x",
        steps: [
          { channel: "email", waitDays: 0, guidance: "" },
          { channel: "email", waitDays: 3, guidance: "" },
        ],
      })
      .returning();
    warmCampaignId = campaign!.id;
  });

  it("holds back someone with an email thread until the owner includes them anyway", async () => {
    const kim = await addPerson("Kim Known", "kim@known.dev");
    harness.gmailThreads.push({ email: "kim@known.dev", id: "t-kim", at: new Date("2026-10-01T17:00:00Z") });

    const held = await engine.enroll([kim.id], warmCampaignId);
    expect(held).toMatchObject({ enrolled: 0, heldBack: ["Kim Known"] });
    const after = await person("Kim Known");
    expect(after.stage).toBe("new");
    expect(after.metadata).toMatchObject({ inTouch: { gmail: { threads: 1, lastAt: "2026-10-01T17:00:00.000Z" } } });
    expect(await draftsFor(kim.id)).toEqual([]);

    await includeAnyway(kim.id);
    expect(await engine.enroll([kim.id], warmCampaignId)).toMatchObject({ enrolled: 1, heldBack: [] });
    const [draft] = await draftsFor(kim.id);
    const sentBefore = harness.sent.length;
    expect(await engine.sendMessage(draft!.id)).toEqual({ status: "sent" });
    expect(harness.sent).toHaveLength(sentBefore + 1);
  });

  it("holds back someone in the latest LinkedIn conversation list", async () => {
    await saveRuntimeState({ linkedinConversations: [{ name: "Lee Linked", when: "Oct 20" }] });
    const lee = await addPerson("Lée Linked", "lee@linked.dev");
    expect(await engine.enroll([lee.id], warmCampaignId)).toMatchObject({ enrolled: 0, heldBack: ["Lée Linked"] });
    expect((await person("Lée Linked")).metadata).toMatchObject({ inTouch: { linkedin: { when: "Oct 20" } } });
  });

  it("checks again before every send, and only counts mail outside the sequence once it starts", async () => {
    const sam = await addPerson("Sam Later", "sam@later.dev");
    expect(await engine.enroll([sam.id], warmCampaignId)).toMatchObject({ enrolled: 1 });
    const [first] = await draftsFor(sam.id);

    // The owner emailed Sam directly after enrolling: the first send stops.
    harness.gmailThreads.push({ email: "sam@later.dev", id: "t-sam-old", at: new Date(Date.now() - 3600_000) });
    const sentBefore = harness.sent.length;
    const blocked = await engine.sendMessage(first!.id);
    expect(blocked).toMatchObject({ status: "failed", detail: expect.stringContaining("already in touch with Sam Later") });
    expect(harness.sent).toHaveLength(sentBefore);
    expect((await draftsFor(sam.id))[0]).toMatchObject({ status: "failed", sentAt: null });
    expect((await person("Sam Later")).metadata).toMatchObject({ inTouch: { gmail: { threads: 1 } } });

    // If the check can't run, nothing is sent.
    harness.gmailThreads = harness.gmailThreads.filter((thread) => thread.email !== "sam@later.dev");
    harness.gmailDown = true;
    expect(await engine.sendMessage(first!.id)).toMatchObject({ status: "failed", detail: expect.stringContaining("Couldn't check") });
    harness.gmailDown = false;
    expect(await engine.sendMessage(first!.id)).toEqual({ status: "sent" });

    // Mail from before the sequence started no longer counts; mail since does.
    harness.gmailThreads.push({ email: "sam@later.dev", id: "t-sam-before", at: new Date(Date.now() - 86_400_000) });
    await db.update(schema.people).set({ nextStepAt: new Date(Date.now() - 1000) }).where(eq(schema.people.id, sam.id));
    await engine.draftDue();
    const followUp = (await draftsFor(sam.id)).find((m) => m.step === 1)!;
    harness.gmailThreads.push({ email: "sam@later.dev", id: "t-sam-since", at: new Date(Date.now() + 1000) });
    expect(await engine.sendMessage(followUp.id)).toMatchObject({
      status: "failed",
      detail: expect.stringContaining("outside this sequence since it started"),
    });

    await includeAnyway(sam.id);
    expect(await engine.sendMessage(followUp.id)).toEqual({ status: "sent" });
  });

  it("holds back a second record of someone Threadline already wrote to", async () => {
    const first = await addPerson("Dee Dupe", "dee@one.dev");
    await engine.enroll([first.id], warmCampaignId);
    const [draft] = await draftsFor(first.id);
    expect(await engine.sendMessage(draft!.id)).toEqual({ status: "sent" });

    const second = await addPerson("Dee Dupe", "dee@two.dev");
    expect(await engine.enroll([second.id], warmCampaignId)).toMatchObject({ enrolled: 0, heldBack: ["Dee Dupe"] });
    const byId = async (id: string) => (await db.select().from(schema.people).where(eq(schema.people.id, id)))[0]!;
    expect((await byId(first.id)).metadata).not.toHaveProperty("inTouch");
    expect((await byId(second.id)).metadata).toMatchObject({ inTouch: { threadline: { company: "Dee Dupe Co" } } });
  });

  it("keeps the last good conversation list when an inbox read comes back empty", async () => {
    await saveRuntimeState({
      linkedinInboxRun: "inbox-run",
      linkedinConversations: [{ name: "Lee Linked", when: "Oct 20" }],
    });
    harness.inbox = { conversations: [] };
    const result = await engine.refresh();
    expect(result.problems).toContain("LinkedIn: LinkedIn inbox read returned no usable conversations. Check the browser's sign-in and Messaging view in Settings.");
    const state = await loadRuntimeState();
    expect(state.linkedinInboxRun).toBeNull();
    expect(state.linkedinConversations).toEqual([{ name: "Lee Linked", when: "Oct 20" }]);

    // A later read adds newer conversations in front of the ones it no longer shows.
    await saveRuntimeState({ linkedinInboxRun: "inbox-run" });
    harness.inbox = {
      conversations: [
        { name: "Nia New", lastMessageFromThem: false, preview: "", when: "9:02 AM" },
        { name: "Lee Linked", lastMessageFromThem: false, preview: "", when: "Oct 30" },
      ],
    };
    await engine.refresh();
    expect((await loadRuntimeState()).linkedinConversations).toEqual([
      { name: "Nia New", when: "9:02 AM" },
      { name: "Lee Linked", when: "Oct 30" },
    ]);
  });
});

describe("health", () => {
  it("records what's broken on each refresh and clears it once fixed", async () => {
    harness.gmailDown = true;
    await engine.refresh();
    expect((await loadRuntimeState()).health?.problems).toEqual(
      expect.arrayContaining([expect.stringContaining("Gmail stopped working (Gmail API request failed (HTTP 401).)")]),
    );
    harness.gmailDown = false;
    await engine.refresh();
    expect((await loadRuntimeState()).health?.problems.some((problem) => problem.startsWith("Gmail"))).toBe(false);
  });

  it("flags LinkedIn actions stuck in the queue", async () => {
    const [someone] = await db.select().from(schema.people).limit(1);
    const [stuck] = await db
      .insert(schema.messages)
      .values({
        personId: someone!.id,
        channel: "linkedin_message",
        status: "sending",
        body: "x",
        sentAt: new Date(Date.now() - 4 * 3600_000),
      })
      .returning();
    await engine.refresh();
    expect((await loadRuntimeState()).health?.problems).toContain("1 LinkedIn action has been queued for over 3 hours.");
    await db.delete(schema.messages).where(eq(schema.messages.id, stuck!.id));
  });

  it("merges concurrent runtime saves instead of overwriting", async () => {
    await Promise.all([
      saveRuntimeState({ linkedinInboxCheckedAt: "2026-10-31T01:00:00.000Z" }),
      saveRuntimeState({ lastRefreshAt: "2026-10-31T02:00:00.000Z" }),
    ]);
    expect(await loadRuntimeState()).toMatchObject({
      linkedinInboxCheckedAt: "2026-10-31T01:00:00.000Z",
      lastRefreshAt: "2026-10-31T02:00:00.000Z",
    });
  });
});

describe("hourly fill", () => {
  it("sources a category's audience into it, researches, sizes up, finds people and looks up the best emails, once", async () => {
    // Only what this test adds should need work.
    await db.update(schema.fits).set({ researchedAt: new Date() }).where(sql`researched_at is null`);
    await db.update(schema.companies).set({ enrichedAt: new Date() }).where(sql`enriched_at is null`);
    await db
      .update(schema.companies)
      .set({ metadata: sql`metadata || ${JSON.stringify({ peopleSearchedAt: "2026-01-01", webPeopleSearchedAt: new Date().toISOString() })}::jsonb` });
    await db.update(schema.categories).set({ active: false });
    const [category] = await db.insert(schema.categories).values({ name: "iOS teams", audience: "ios" }).returning();
    harness.ycFound = {
      source: "yc",
      warnings: [],
      companies: [{ name: "Sourced Co", domain: "sourced.dev", description: "An iOS app", teamSize: 12, signals: [], people: [] }],
    };
    harness.apolloPeople = [
      { name: "Cara", title: "CTO", apolloId: "aaaaaaaaaaaaaaaaaaaaaaa1", apolloHasEmail: true },
      { name: "Ivan", title: "iOS Engineer", apolloId: "aaaaaaaaaaaaaaaaaaaaaaa2", apolloHasEmail: true },
      // Apollo says it has no email for Nora: not worth a credit.
      { name: "Nora", title: "Founder", apolloId: "aaaaaaaaaaaaaaaaaaaaaaa3", apolloHasEmail: false },
    ];
    process.env.APOLLO_API_KEY = "test-key";
    try {
      const first = await engine.fillPipeline(Date.now() + 60_000);
      expect(first).toEqual({ sourced: 1, researched: 1, enriched: 1, peopleFound: 3, emails: 1, problems: [] });
      // Filed under the category, with Apollo's headcount over YC's.
      const [sourced] = await db.select().from(schema.companies).where(eq(schema.companies.domain, "sourced.dev"));
      expect(await fitsOf(sourced!.id)).toEqual([expect.objectContaining({ categoryId: category!.id, score: 88 })]);
      expect(sourced).toMatchObject({
        teamSize: 140,
        engineers: 38,
        fundingStage: "Series B",
        totalFunding: 42_000_000,
        foundedYear: 2019,
        location: "Austin, Texas, United States",
        metadata: { headcountGrowth12m: 21.5, fundingEvents: [expect.objectContaining({ type: "Series B" })] },
      });
      expect(sourced!.fundingDate?.toISOString()).toBe("2026-03-01T00:00:00.000Z");
      // Looked up by id, which also brings the last name the search hid.
      expect(await person("Cara Fullname")).toMatchObject({ email: "cara@sourced.dev", emailStatus: "found", stage: "new" });
      // Hands-on engineers aren't worth a credit up front.
      expect((await person("Ivan")).email).toBeNull();
      expect((await person("Nora")).metadata).not.toHaveProperty("apolloCheckedAt");
      expect(harness.apolloLookups).toBe(1);

      // The next search returns Cara by first name again; her id keeps her one person.
      await db.update(schema.companies).set({ metadata: sql`metadata - 'peopleSearchedAt'` }).where(eq(schema.companies.name, "Sourced Co"));
      await engine.findPeopleForCompany((await person("Cara Fullname")).companyId!, { linkedin: false });
      expect(await db.select().from(schema.people).where(sql`name like 'Cara%'`)).toHaveLength(1);

      const again = await engine.fillPipeline(Date.now() + 60_000);
      expect(again).toEqual({ sourced: 0, researched: 0, enriched: 0, peopleFound: 0, emails: 0, problems: [] });
      expect(harness.ycSearches).toBe(1);
      expect(harness.apolloLookups).toBe(1);
      expect(harness.companyLookups).toBe(1);
      expect((await loadRuntimeState()).apolloCompanyLookups).toMatchObject({ count: 1 });
      expect((await loadRuntimeState()).lastFill).toMatchObject({ sourced: 0, researched: 0 });
      // Nobody was enrolled or contacted.
      expect((await person("Cara Fullname")).campaignId).toBeNull();
    } finally {
      delete process.env.APOLLO_API_KEY;
    }
  });

  it("sources each persona from Exa too, leaving out every domain on file, once a day", async () => {
    await db.update(schema.fits).set({ researchedAt: new Date() }).where(sql`researched_at is null`);
    await db.update(schema.categories).set({ active: false });
    const [category] = await db
      .insert(schema.categories)
      .values({ name: "Mac CI teams", audience: "ios", description: "Teams shipping iOS apps." })
      .returning();
    harness.ycFound = { source: "yc", warnings: [], companies: [] };
    harness.exaCompanies = [
      { name: "Exa Found", domain: "exafound.dev", website: "https://exafound.dev", description: "An iOS app", teamSize: 30, signals: [], people: [] },
    ];
    process.env.EXA_API_KEY = "test-key";
    try {
      const first = await engine.fillPipeline(Date.now() + 60_000);
      expect(first).toMatchObject({ sourced: 1, researched: 1, problems: [] });
      expect(harness.exaCompanySearches).toHaveLength(1);
      expect(harness.exaCompanySearches[0]!.query).toBe("Startups and small companies (under 200 people) whose own product is ios");
      expect(harness.exaCompanySearches[0]!.excludeDomains).toContain("sourced.dev");
      const [found] = await db.select().from(schema.companies).where(eq(schema.companies.domain, "exafound.dev"));
      expect(await fitsOf(found!.id)).toEqual([expect.objectContaining({ categoryId: category!.id, score: 88 })]);
      // Nobody was enrolled.
      expect(await db.select().from(schema.people).where(eq(schema.people.companyId, found!.id))).toEqual([]);

      await engine.fillPipeline(Date.now() + 60_000);
      expect(harness.exaCompanySearches).toHaveLength(1);
    } finally {
      delete process.env.EXA_API_KEY;
      harness.exaCompanies = [];
    }
  });

  it("finds the Apollo id for someone on file by first name only, then their email and full name", async () => {
    const companyId = (await person("Cara Fullname")).companyId!;
    const [zed] = await db.insert(schema.people).values({ companyId, name: "Zed", title: "CTO", source: "find-people" }).returning();
    harness.apolloPeople = [{ name: "Zed", title: "CTO", apolloId: "aaaaaaaaaaaaaaaaaaaaaaa4", apolloHasEmail: true }];
    process.env.APOLLO_API_KEY = "test-key";
    try {
      expect(await engine.revealEmail(zed!.id)).toBe("zed@sourced.dev");
    } finally {
      delete process.env.APOLLO_API_KEY;
    }
    const [after] = await db.select().from(schema.people).where(eq(schema.people.id, zed!.id));
    expect(after).toMatchObject({ name: "Zed Fullname", emailStatus: "found", metadata: { apolloId: "aaaaaaaaaaaaaaaaaaaaaaa4" } });
  });

  it("ranks the CRM with reasons and learns from who replied", async () => {
    const best = await queries.loadPeople({ projectId: null, view: "best" });
    const cara = best.rows.find((row) => row.name === "Cara Fullname")!;
    // Rae, a CTO, replied earlier, so deciders already rank a little higher.
    const lift = best.learning.lifts.decider!;
    expect(lift.lift).toBeGreaterThan(1);
    expect(cara.rank).toMatchObject({ stakeholder: "decider", score: Math.round(Math.min(100, 88 * lift.lift)) });
    expect(cara.rank.reasons).toEqual([
      "CTO: can decide on CI spend",
      "Sourced Co fit 88: Your ios.yml",
      "email found",
      `Decision makers reply ${lift.lift.toFixed(1)}× average so far (${lift.replied}/${lift.contacted})`,
    ]);
    const ivan = best.rows.find((row) => row.name === "Ivan")!;
    expect(best.rows.indexOf(cara)).toBeLessThan(best.rows.indexOf(ivan));
    // Held back people aren't "best next".
    expect(best.rows.some((row) => row.name === "Lée Linked")).toBe(false);
    expect((await queries.loadPeople({ projectId: null, view: "held" })).rows.some((row) => row.name === "Lée Linked")).toBe(true);

    const { learning } = await queries.loadPeople({ projectId: null, view: "all" });
    expect(learning.contacted).toBeGreaterThan(0);
    expect(learning.replied).toBeGreaterThan(0);
    expect(learning.byRole.map((row) => row.key)).toContain("unknown");
  });
});

describe("categories", () => {
  it("shows a category's prospects with size, funding, key stakeholders and where each stands", async () => {
    const [category] = await db.select().from(schema.categories).where(eq(schema.categories.name, "iOS teams"));
    const rows = await queries.loadProspects({ projectId: null, categoryId: category!.id });
    expect(rows.map((row) => row.name)).toEqual(["Sourced Co"]);
    const [row] = rows;
    expect(row).toMatchObject({
      teamSize: 140,
      engineers: 38,
      fundingStage: "Series B",
      category: { id: category!.id, name: "iOS teams" },
      pipeline: "ready",
      contacted: 0,
      missing: ["champion"],
    });
    // Deciders first, then the rest by rank; at most three.
    expect(row!.stakeholders.map((person) => [person.name, person.stakeholder, person.reach])).toEqual([
      ["Cara Fullname", "decider", "email"],
      ["Zed Fullname", "decider", "email"],
      ["Nora", "decider", "none"],
    ]);
    expect(await queries.loadProspects({ projectId: null, categoryId: category!.id, view: "in_sequence" })).toEqual([]);
    expect((await queries.loadProspects({ projectId: null, categoryId: "none" })).some((other) => other.name === "Sourced Co")).toBe(false);

    // The category sits in the Offstage project, whose totals include it.
    const [project] = await queries.loadProjects();
    const overview = await queries.loadProject(project!.id);
    expect(overview!.categories.find((other) => other.id === category!.id)?.stats).toMatchObject({ companies: 1, goodFit: 1, withPeople: 1, contacted: 0 });
    expect(overview!.stats.companies).toBeGreaterThanOrEqual(1);
    expect((await queries.loadCategory(category!.id))?.project).toEqual({ id: project!.id, name: "Offstage" });
  });

  it("suggests a campaign's candidates from the categories that enroll into it", async () => {
    const [category] = await db.select().from(schema.categories).where(eq(schema.categories.name, "iOS teams"));
    const [campaign] = await db
      .insert(schema.campaigns)
      .values({ name: "iOS teams sequence", angle: "x", steps: [{ channel: "email", waitDays: 0, guidance: "" }] })
      .returning();
    await db.update(schema.categories).set({ campaignId: campaign!.id }).where(eq(schema.categories.id, category!.id));
    const data = await queries.loadCampaign(campaign!.id);
    expect(data!.categories.map((other) => other.name)).toEqual(["iOS teams"]);
    expect(data!.suggestions.length).toBeGreaterThan(0);
    expect(data!.suggestions.every((person) => person.company?.name === "Sourced Co")).toBe(true);
    await db.update(schema.categories).set({ campaignId: null }).where(eq(schema.categories.id, category!.id));
    await db.delete(schema.campaigns).where(eq(schema.campaigns.id, campaign!.id));
  });

  it("files imports under a category without moving companies already filed elsewhere", async () => {
    const [category] = await db.select().from(schema.categories).where(eq(schema.categories.name, "iOS teams"));
    const [other] = await db.insert(schema.categories).values({ name: "Agents" }).returning();
    const summary = await ingest(
      {
        source: "manual",
        warnings: [],
        companies: [
          { name: "Sourced Co", domain: "sourced.dev", signals: [], people: [] },
          { name: "Fresh Agents", domain: "fresh-agents.dev", signals: [], people: [] },
        ],
      },
      { categoryId: other!.id },
    );
    expect(summary.newCompanies).toBe(1);
    const filed = await db
      .select({ name: schema.companies.name, categoryId: schema.fits.categoryId })
      .from(schema.fits)
      .innerJoin(schema.companies, eq(schema.companies.id, schema.fits.companyId))
      .where(sql`domain in ('sourced.dev', 'fresh-agents.dev')`);
    expect(Object.fromEntries(filed.map((row) => [row.name, row.categoryId]))).toEqual({ "Sourced Co": category!.id, "Fresh Agents": other!.id });

    // Deleting a persona keeps its companies in the project, without one.
    await db.delete(schema.categories).where(eq(schema.categories.id, other!.id));
    const [fresh] = await db.select().from(schema.companies).where(eq(schema.companies.domain, "fresh-agents.dev"));
    expect(await fitsOf(fresh!.id)).toEqual([expect.objectContaining({ categoryId: null })]);
  });

  it("stamps a company Apollo doesn't know so it isn't paid for twice", async () => {
    const [company] = await db.insert(schema.companies).values({ name: "Unknown Co", domain: "unknown-co.dev", source: "manual", teamSize: 4 }).returning();
    process.env.APOLLO_API_KEY = "test-key";
    try {
      expect(await engine.enrichCompany(company!.id)).toEqual({ found: false });
    } finally {
      delete process.env.APOLLO_API_KEY;
    }
    const [after] = await db.select().from(schema.companies).where(eq(schema.companies.id, company!.id));
    expect(after).toMatchObject({ teamSize: 4, metadata: { apolloUnknown: true } });
    expect(after!.enrichedAt).not.toBeNull();
  });
});

describe("projects", () => {
  it("keeps one record per company and person, with a fit per project, and won't pitch someone twice", async () => {
    const offstage = await firstProjectId();
    const [libra] = await db
      .insert(schema.projects)
      .values({ name: "Libra", url: "https://libra.dev", pitch: "An ops agent for AWS and GitHub.", icp: "Teams on AWS." })
      .returning();
    const found = {
      source: "manual",
      warnings: [],
      companies: [
        {
          name: "Shared Co",
          domain: "shared.dev",
          signals: [],
          people: [{ name: "Sam Shared", title: "CTO", email: "sam@shared.dev", emailStatus: "found" as const }],
        },
      ],
    };
    await ingest(found, { projectId: offstage });
    // Libra finds the same company: still one company and one person, now in both projects.
    expect(await ingest(found, { projectId: libra!.id })).toMatchObject({ newCompanies: 0, newPeople: 0 });
    const [company] = await db.select().from(schema.companies).where(eq(schema.companies.domain, "shared.dev"));
    expect((await fitsOf(company!.id)).map((fit) => fit.projectId).sort()).toEqual([offstage, libra!.id].sort());

    // Research scores it against one project's pitch without touching the other.
    await engine.researchCompanyById(company!.id, libra!.id);
    const scored = await fitsOf(company!.id);
    expect(scored.find((fit) => fit.projectId === libra!.id)).toMatchObject({ score: 88, targetTitles: ["CTO"] });
    expect(scored.find((fit) => fit.projectId === offstage)).toMatchObject({ score: null, researchedAt: null });

    // Each project's view shows its own fit; the person says where else they are.
    const [inLibra] = await queries.loadProspects({ projectId: libra!.id, q: "Shared" });
    expect(inLibra).toMatchObject({ name: "Shared Co", score: 88, fits: expect.arrayContaining([expect.objectContaining({ project: "Offstage" })]) });
    expect((await queries.loadProspects({ projectId: offstage, q: "Shared" }))[0]).toMatchObject({ score: null });
    const people = await queries.loadPeople({ projectId: offstage, view: "shared" });
    expect(people.rows.find((row) => row.name === "Sam Shared")?.projects.map((row) => row.project).sort()).toEqual(["Libra", "Offstage"]);

    // Archiving is per project.
    await db.update(schema.fits).set({ status: "archived" }).where(and(eq(schema.fits.companyId, company!.id), eq(schema.fits.projectId, libra!.id)));
    expect(await queries.loadProspects({ projectId: libra!.id, q: "Shared" })).toEqual([]);
    expect(await queries.loadProspects({ projectId: offstage, q: "Shared" })).toHaveLength(1);
    await db.update(schema.fits).set({ status: "new" }).where(eq(schema.fits.companyId, company!.id));

    const steps = [{ channel: "email" as const, waitDays: 0, guidance: "" }];
    const [offstageCampaign] = await db.insert(schema.campaigns).values({ projectId: offstage, name: "Offstage only", angle: "x", steps, active: false }).returning();
    const [libraCampaign] = await db.insert(schema.campaigns).values({ projectId: libra!.id, name: "Libra intro", angle: "x", steps, active: false }).returning();
    const sam = await person("Sam Shared");
    expect(await engine.enroll([sam.id], offstageCampaign!.id)).toMatchObject({ enrolled: 1 });

    // In Offstage's sequence: Libra's campaign holds them back instead of moving them.
    expect(await engine.enroll([sam.id], libraCampaign!.id)).toMatchObject({ enrolled: 0, otherProject: ["Sam Shared (in Offstage's sequence)"] });
    expect(await person("Sam Shared")).toMatchObject({ stage: "active", campaignId: offstageCampaign!.id });

    // Written to for Offstage last week: Libra waits, unless the owner includes them anyway.
    await db.update(schema.people).set({ stage: "closed", closedReason: "no_reply", lastContactedAt: new Date(Date.now() - 7 * 86_400_000) }).where(eq(schema.people.id, sam.id));
    expect(await engine.enroll([sam.id], libraCampaign!.id)).toMatchObject({ enrolled: 0, otherProject: ["Sam Shared (written to for Offstage 7d ago)"] });
    await db.update(schema.people).set({ metadata: { inTouchOverride: true } }).where(eq(schema.people.id, sam.id));
    expect(await engine.enroll([sam.id], libraCampaign!.id)).toMatchObject({ enrolled: 1, otherProject: [] });

    // Someone a project's campaign reaches is filed in that project.
    const [loner] = await db.insert(schema.companies).values({ name: "Loner Co", domain: "loner.dev", source: "manual" }).returning();
    const [lou] = await db.insert(schema.people).values({ companyId: loner!.id, name: "Lou Loner", email: "lou@loner.dev", emailStatus: "found", source: "manual" }).returning();
    await engine.enroll([lou!.id], libraCampaign!.id);
    expect((await fitsOf(loner!.id)).map((fit) => fit.projectId)).toEqual([libra!.id]);

    for (const id of [sam.id, lou!.id]) await db.update(schema.people).set({ stage: "closed", campaignId: null }).where(eq(schema.people.id, id));
    await db.delete(schema.campaigns).where(inArray(schema.campaigns.id, [offstageCampaign!.id, libraCampaign!.id]));
    await db.delete(schema.projects).where(eq(schema.projects.id, libra!.id));
  });
});

describe("personas and campaigns", () => {
  let n = 0;
  async function setup() {
    n += 1;
    const domain = `persona${n}.dev`;
    const projectId = await firstProjectId();
    const [persona] = await db
      .insert(schema.categories)
      .values({ projectId, name: "Persona test", description: "Series A teams shipping iOS apps.", targetTitles: ["Head of Mobile"] })
      .returning();
    const [company] = await db
      .insert(schema.companies)
      .values({ name: `Persona Co ${n}`, domain, source: "manual", teamSize: 40, engineers: 12, fundingStage: "Series A" })
      .returning();
    await db.insert(schema.fits).values({ companyId: company!.id, projectId, categoryId: persona!.id, targetTitles: ["CTO"] });
    const [person] = await db
      .insert(schema.people)
      .values({
        companyId: company!.id,
        name: "Pia Persona",
        title: "Head of Mobile",
        email: `pia@${domain}`,
        emailStatus: "found",
        linkedinUrl: `https://www.linkedin.com/in/pia-persona-${n}`,
        source: "manual",
      })
      .returning();
    const [campaign] = await db
      .insert(schema.campaigns)
      .values({
        projectId,
        name: `Email then LinkedIn ${n}`,
        angle: "x",
        active: false,
        steps: [
          { channel: "email", waitDays: 0, guidance: "" },
          { channel: "linkedin_invite", waitDays: 1, guidance: "" },
        ],
      })
      .returning();
    return { persona: persona!, company: company!, person: person!, campaign: campaign! };
  }

  it("searches for a persona's key stakeholders first, then the titles research named", async () => {
    const { company } = await setup();
    harness.apolloPeople = [];
    process.env.APOLLO_API_KEY = "test-key";
    try {
      await engine.findPeopleForCompany(company.id, { linkedin: false });
    } finally {
      delete process.env.APOLLO_API_KEY;
    }
    expect(harness.apolloTitles.at(-1)).toEqual(["Head of Mobile", "CTO"]);
  });

  it("guesses an email only from a full name, never from Apollo's first-name search results", async () => {
    const { company } = await setup();
    harness.apolloPeople = [
      { name: "Mark", title: "CTO", apolloId: "a1b2c3d4e5f6a7b8c9d0" },
      { name: "Pat Fullname", title: "Head of Mobile" },
    ];
    process.env.APOLLO_API_KEY = "test-key";
    harness.acceptsMail = true;
    try {
      await engine.findPeopleForCompany(company.id, { linkedin: false });
    } finally {
      delete process.env.APOLLO_API_KEY;
      harness.apolloPeople = [];
      harness.acceptsMail = false;
    }
    const found = await db.select().from(schema.people).where(eq(schema.people.companyId, company.id));
    expect(found.find((person) => person.name === "Mark")).toMatchObject({ email: null, emailStatus: null });
    expect(found.find((person) => person.name === "Pat Fullname")).toMatchObject({ emailStatus: "guessed" });
  });

  it("holds people in a campaign that isn't launched, then drafts from the CRM and the web once it is", async () => {
    const { company, person, campaign } = await setup();
    const staged = await engine.enroll([person.id], campaign.id);
    expect(staged).toMatchObject({ enrolled: 1, drafted: 0 });
    expect(await db.select().from(schema.messages).where(eq(schema.messages.personId, person.id))).toEqual([]);

    harness.webFindings = [{ fact: "Shipped v2 of their iOS app.", url: "https://persona.dev/blog/v2", date: "2026-10-01" }];
    const searches = harness.webSearches;
    expect(await engine.launchCampaign(campaign.id)).toEqual({ drafted: 1, heldBack: [], waiting: 0 });
    expect(harness.webSearches).toBe(searches + 1);

    // The web finding is on file with its source and its own date.
    const [web] = await db.select().from(schema.signals).where(and(eq(schema.signals.companyId, company.id), eq(schema.signals.kind, "web")));
    expect(web).toMatchObject({ title: "Shipped v2 of their iOS app.", url: "https://persona.dev/blog/v2", strength: 3 });
    expect(web!.observedAt.toISOString().slice(0, 10)).toBe("2026-10-01");

    const input = harness.draftInputs.at(-1)!;
    expect(input.crm).toMatchObject({
      persona: { name: "Persona test", description: "Series A teams shipping iOS apps." },
      facts: ["Team: 40 people, 12 in engineering", "Funding: Series A"],
      role: "Champion",
      colleagues: [],
    });
    expect(input.signals.some((signal) => signal.kind === "web")).toBe(true);

    // The draft keeps what it refers to, so Today can link the page.
    const [draft] = await db.select().from(schema.messages).where(eq(schema.messages.personId, person.id));
    expect(readSources(draft!.metadata)).toEqual([{ kind: "web", title: "Shipped v2 of their iOS app.", url: "https://persona.dev/blog/v2", date: "2026-10-01" }]);

    // Within two weeks the next draft reuses what the web search found.
    await engine.redraft(draft!.id);
    expect(harness.webSearches).toBe(searches + 1);
  });

  it("re-checks who the owner is in touch with at launch and returns them to the pool", async () => {
    const { person, campaign } = await setup();
    await engine.enroll([person.id], campaign.id);
    harness.gmailThreads.push({ email: person.email!, id: "t-launch", at: new Date() });
    try {
      expect(await engine.launchCampaign(campaign.id)).toEqual({ drafted: 0, heldBack: ["Pia Persona"], waiting: 0 });
    } finally {
      harness.gmailThreads = harness.gmailThreads.filter((thread) => thread.id !== "t-launch");
    }
    const [after] = await db.select().from(schema.people).where(eq(schema.people.id, person.id));
    expect(after).toMatchObject({ stage: "new", campaignId: null });
    expect(await db.select().from(schema.messages).where(eq(schema.messages.personId, person.id))).toEqual([]);
  });

  it("previews every step for someone without saving anything", async () => {
    const { person, campaign } = await setup();
    const preview = await engine.previewSequence(campaign.id, person.id);
    expect(preview.steps.map((step) => [step.channel, step.subject, step.body, step.skipped])).toEqual([
      ["email", "mac ci at acme", "step 1 body", null],
      ["linkedin_invite", null, "step 2 body", null],
    ]);
    expect(await db.select().from(schema.messages).where(eq(schema.messages.personId, person.id))).toEqual([]);
  });
});

describe("finding people", () => {
  let n = 0;
  // A project of its own, so only this test's companies are short of people.
  async function setup(options: { channel?: "email" | "linkedin_invite"; teamSize?: number } = {}) {
    n += 1;
    const [project] = await db
      .insert(schema.projects)
      .values({ name: `People test ${n}`, url: `https://people${n}.dev`, pitch: "x", icp: "x" })
      .returning();
    const company = async (name: string, score: number) => {
      const [row] = await db
        .insert(schema.companies)
        .values({ name: `${name} ${n}`, domain: `${name.toLowerCase()}${n}.dev`, source: "manual", teamSize: options.teamSize ?? 20 })
        .returning();
      await db.insert(schema.fits).values({ companyId: row!.id, projectId: project!.id, score });
      return row!;
    };
    const [campaign] = await db
      .insert(schema.campaigns)
      .values({ projectId: project!.id, name: `Find people ${n}`, angle: "x", active: false, steps: [{ channel: options.channel ?? "linkedin_invite", waitDays: 0, guidance: "" }] })
      .returning();
    return { company, campaign: campaign! };
  }
  const staffOf = async (companyId: string) => db.select().from(schema.people).where(eq(schema.people.companyId, companyId));

  afterEach(() => {
    harness.webPeople = {};
    harness.exaPeople = {};
    harness.apolloPeople = [];
    harness.acceptsMail = false;
    delete process.env.APOLLO_API_KEY;
    delete process.env.EXA_API_KEY;
  });

  it("asks Exa first once it's set up, even at companies the web search tried this month", async () => {
    const { company, campaign } = await setup({ channel: "linkedin_invite" });
    const tried = await company("Tried", 90);
    await db
      .update(schema.companies)
      .set({ metadata: { peopleSearchedAt: "2026-01-01T00:00:00.000Z", webPeopleSearchedAt: new Date().toISOString() } })
      .where(eq(schema.companies.id, tried.id));
    expect((await queries.loadCampaign(campaign.id))!.shortOfPeople).toEqual({ companies: 1, searchable: 0 });

    process.env.EXA_API_KEY = "test-key";
    expect((await queries.loadCampaign(campaign.id))!.shortOfPeople).toEqual({ companies: 1, searchable: 1 });
    harness.exaPeople[tried.name] = [{ name: "Tia Lead", title: "Head of Mobile", linkedinUrl: `https://www.linkedin.com/in/tia-${n}` }];
    const webBefore = harness.webPeopleSearches.length;
    expect(await engine.findPeopleForCampaign(campaign.id, Date.now() + 60_000)).toMatchObject({ searched: 1, added: 1, reachable: 1 });
    // Exa found someone, so the web search didn't run again.
    expect(harness.webPeopleSearches.length).toBe(webBefore);
    expect(harness.exaPeopleSearches.at(-1)).toBe(tried.name);
    expect(await staffOf(tried.id)).toEqual([expect.objectContaining({ name: "Tia Lead", linkedinUrl: `https://www.linkedin.com/in/tia-${n}`, stage: "new" })]);

    // Nobody this time: the web search fills in, and both wait a month.
    await db.delete(schema.people).where(eq(schema.people.companyId, tried.id));
    await db.update(schema.companies).set({ metadata: { peopleSearchedAt: "2026-01-01T00:00:00.000Z" } }).where(eq(schema.companies.id, tried.id));
    harness.exaPeople[tried.name] = [];
    await engine.findPeopleForCompany(tried.id, { linkedin: false });
    expect(harness.webPeopleSearches.at(-1)).toBe(tried.name);
    const [after] = await db.select().from(schema.companies).where(eq(schema.companies.id, tried.id));
    expect(after!.metadata).toMatchObject({ exaPeopleSearchedAt: expect.any(String), webPeopleSearchedAt: expect.any(String) });
    await db.update(schema.companies).set({ metadata: { ...after!.metadata, peopleSearchedAt: "2026-01-01T00:00:00.000Z" } }).where(eq(schema.companies.id, tried.id));
    expect((await queries.loadCampaign(campaign.id))!.shortOfPeople).toEqual({ companies: 1, searchable: 0 });
  });

  it("joins a web search's full names and LinkedIn profiles to Apollo's first names, one person each", async () => {
    const { company } = await setup();
    const webby = await company("Webby", 90);
    // On file by first name only, from an earlier Apollo search.
    const [finn] = await db.insert(schema.people).values({ companyId: webby.id, name: "Finn", title: "VP Engineering", source: "find-people" }).returning();
    await db.insert(schema.people).values({ companyId: webby.id, name: "Gus", title: "CTO", source: "find-people" });
    harness.apolloPeople = [{ name: "Dana", title: "CTO", apolloId: "bbbbbbbbbbbbbbbbbbbbbbb1", apolloHasEmail: true }];
    harness.webPeople[webby.name] = [
      { name: "Dana Smith", title: "Chief Technology Officer", linkedinUrl: "https://www.linkedin.com/in/dana-smith-web" },
      { name: "Finn Hale", title: "VP of Engineering", linkedinUrl: "https://www.linkedin.com/in/finn-hale-web" },
      { name: "Eli Jones", title: "Head of Mobile", linkedinUrl: "https://www.linkedin.com/in/eli-jones-web" },
      // Gus on file is the CTO; an iOS engineer named Gus is someone else.
      { name: "Gus Ray", title: "iOS Engineer", linkedinUrl: null },
    ];
    harness.acceptsMail = true;
    process.env.APOLLO_API_KEY = "test-key";
    await engine.findPeopleForCompany(webby.id, { linkedin: false });

    const staff = await staffOf(webby.id);
    expect(staff.map((row) => row.name).sort()).toEqual(["Dana Smith", "Eli Jones", "Finn Hale", "Gus", "Gus Ray"]);
    // Apollo's id stays with her, so its lookup finds her address; no guess for her.
    expect(staff.find((row) => row.name === "Dana Smith")).toMatchObject({
      linkedinUrl: "https://www.linkedin.com/in/dana-smith-web",
      email: null,
      metadata: expect.objectContaining({ apolloId: "bbbbbbbbbbbbbbbbbbbbbbb1" }),
    });
    expect(staff.find((row) => row.name === "Finn Hale")).toMatchObject({ id: finn!.id, linkedinUrl: "https://www.linkedin.com/in/finn-hale-web" });
    expect(staff.find((row) => row.name === "Eli Jones")).toMatchObject({ email: `eli@webby${n}.dev`, emailStatus: "guessed" });
    expect(staff.find((row) => row.name === "Gus")).toMatchObject({ title: "CTO", linkedinUrl: null });
    const [after] = await db.select().from(schema.companies).where(eq(schema.companies.id, webby.id));
    expect(after!.metadata).toHaveProperty("webPeopleSearchedAt");
  });

  it("files Apollo's first name under the full name a web search put on file", async () => {
    const { company } = await setup();
    const known = await company("Known", 90);
    const [kim] = await db
      .insert(schema.people)
      .values({ companyId: known.id, name: "Kim Park", title: "Chief Technology Officer", linkedinUrl: `https://www.linkedin.com/in/kim-park-${n}`, source: "find-people" })
      .returning();
    harness.apolloPeople = [{ name: "Kim", title: "CTO", apolloId: "ddddddddddddddddddddddd1", apolloHasEmail: true }];
    process.env.APOLLO_API_KEY = "test-key";
    await engine.findPeopleForCompany(known.id, { linkedin: false });
    expect(await staffOf(known.id)).toEqual([
      expect.objectContaining({ id: kim!.id, name: "Kim Park", metadata: expect.objectContaining({ apolloId: "ddddddddddddddddddddddd1" }) }),
    ]);
  });

  it("guesses first@ only at a company known to be small, and only from a last name", async () => {
    const { company } = await setup({ teamSize: 400 });
    const big = await company("Bigco", 90);
    const unsized = await company("Unsized", 90);
    await db.update(schema.companies).set({ teamSize: null }).where(eq(schema.companies.id, unsized.id));
    const small = await company("Smallco", 90);
    await db.update(schema.companies).set({ teamSize: 12 }).where(eq(schema.companies.id, small.id));
    harness.webPeople[big.name] = [{ name: "Hana Lee", title: "Director of Mobile", linkedinUrl: null }];
    harness.webPeople[unsized.name] = [{ name: "Ivo Kurz", title: "CTO", linkedinUrl: null }];
    harness.webPeople[small.name] = [
      { name: "Jeff C.", title: "VP Engineering", linkedinUrl: `https://www.linkedin.com/in/jeff-c-${n}` },
      { name: "Lia Moss", title: "CTO", linkedinUrl: null },
    ];
    harness.acceptsMail = true;
    for (const { id } of [big, unsized, small]) await engine.findPeopleForCompany(id, { linkedin: false });
    expect(await staffOf(big.id)).toEqual([expect.objectContaining({ name: "Hana Lee", email: null })]);
    expect(await staffOf(unsized.id)).toEqual([expect.objectContaining({ name: "Ivo Kurz", email: null })]);
    const smallStaff = await staffOf(small.id);
    expect(smallStaff.find((row) => row.name === "Jeff C.")).toMatchObject({ email: null });
    expect(smallStaff.find((row) => row.name === "Lia Moss")).toMatchObject({ email: `lia@smallco${n}.dev`, emailStatus: "guessed" });
  });

  it("searches a campaign's good fits that have nobody its first step reaches, best first, once a month", async () => {
    const { company, campaign } = await setup({ channel: "linkedin_invite" });
    const covered = await company("Covered", 95);
    await db.insert(schema.people).values({ companyId: covered.id, name: "Cora Covered", title: "CTO", linkedinUrl: `https://www.linkedin.com/in/cora-${n}`, source: "manual" });
    const empty = await company("Empty", 92);
    const engineers = await company("Engineers", 80);
    // Reachable, but not someone who buys.
    await db.insert(schema.people).values({ companyId: engineers.id, name: "Ian Engineer", title: "iOS Engineer", linkedinUrl: `https://www.linkedin.com/in/ian-${n}`, source: "manual" });
    await company("Weak", 40);
    harness.webPeople[empty.name] = [{ name: "Wes Lead", title: "Head of Platform", linkedinUrl: `https://www.linkedin.com/in/wes-${n}` }];
    harness.webPeople[engineers.name] = [{ name: "Ena Boss", title: "VP Engineering", linkedinUrl: `https://www.linkedin.com/in/ena-${n}` }];
    expect((await queries.loadCampaign(campaign.id))!.shortOfPeople).toEqual({ companies: 2, searchable: 2 });
    const searchedBefore = harness.webPeopleSearches.length;

    const result = await engine.findPeopleForCampaign(campaign.id, Date.now() + 60_000);
    expect(result).toEqual({ searched: 2, added: 2, reachable: 2, emails: 0, left: 0, problems: [] });
    expect(harness.webPeopleSearches.slice(searchedBefore)).toEqual([empty.name, engineers.name]);
    expect((await queries.loadCampaign(campaign.id))!.shortOfPeople).toEqual({ companies: 0, searchable: 0 });
    // They're candidates now, not enrolled.
    expect((await staffOf(empty.id))[0]).toMatchObject({ name: "Wes Lead", campaignId: null, stage: "new" });

    // Still short (nobody found) but searched this month: not again.
    harness.webPeople[empty.name] = [];
    await db.delete(schema.people).where(eq(schema.people.companyId, empty.id));
    expect(await engine.findPeopleForCampaign(campaign.id, Date.now() + 60_000)).toMatchObject({ searched: 0 });
    expect((await queries.loadCampaign(campaign.id))!.shortOfPeople).toEqual({ companies: 1, searchable: 0 });
  });

  it("looks up verified emails for the deciders and champions at good fits an email campaign can't reach yet", async () => {
    const { company, campaign } = await setup({ channel: "email" });
    // Searched this month already (say, for the LinkedIn campaign), and still nobody to email.
    const earlier = await company("Earlier", 95);
    await db
      .update(schema.companies)
      .set({ metadata: { peopleSearchedAt: new Date().toISOString(), webPeopleSearchedAt: new Date().toISOString() } })
      .where(eq(schema.companies.id, earlier.id));
    await db.insert(schema.people).values({ companyId: earlier.id, name: "Pam", title: "CTO", source: "find-people", metadata: { apolloId: "ccccccccccccccccccccccc0" } });
    const mailer = await company("Mailer", 90);
    harness.apolloPeople = [
      { name: "Mo", title: "CTO", apolloId: "ccccccccccccccccccccccc1", apolloHasEmail: true },
      { name: "Ned", title: "iOS Engineer", apolloId: "ccccccccccccccccccccccc2", apolloHasEmail: true },
    ];
    process.env.APOLLO_API_KEY = "test-key";
    const lookups = harness.apolloLookups;
    expect(await engine.findPeopleForCampaign(campaign.id, Date.now() + 60_000)).toMatchObject({ searched: 1, added: 2, emails: 2, reachable: 2 });
    // Deciders only, best fit first; the iOS engineer isn't worth a credit.
    expect(harness.apolloLookups - lookups).toBe(2);
    expect((await staffOf(earlier.id))[0]).toMatchObject({ name: "Pam Fullname", email: `pam@earlier${n}.dev` });
    const staff = await staffOf(mailer.id);
    expect(staff.find((row) => row.name === "Mo Fullname")).toMatchObject({ email: `mo@mailer${n}.dev`, emailStatus: "found" });
    expect(staff.find((row) => row.name === "Ned")).toMatchObject({ email: null });
  });
});

describe("conversations", () => {
  let n = 0;
  // Someone who got our first email in thread-c<n>.
  async function setup() {
    n += 1;
    const email = `cleo${n}@talk.dev`;
    const [company] = await db.insert(schema.companies).values({ name: `Talk Co ${n}`, domain: `talk${n}.dev`, source: "manual" }).returning();
    const [someone] = await db
      .insert(schema.people)
      .values({ companyId: company!.id, name: `Cleo Talker${n}`, title: "CTO", email, emailStatus: "found", source: "manual", stage: "active", campaignId, nextStep: 1, nextStepAt: new Date(Date.now() + 86_400_000), lastContactedAt: new Date(Date.now() - 3 * 3600_000) })
      .returning();
    const threadId = `thread-c${n}`;
    await db.insert(schema.messages).values({ personId: someone!.id, campaignId, step: 0, channel: "email", status: "sent", subject: "mac ci at talk", body: "first", sentAt: new Date(Date.now() - 3 * 3600_000), threadId });
    harness.replyFrom = email;
    return { person: someone!, threadId, email };
  }
  const reload = async (id: string) => (await db.select().from(schema.people).where(eq(schema.people.id, id)))[0]!;

  afterEach(() => {
    harness.reply = null;
    harness.replyFrom = "extra@acme.dev";
    harness.replyIntent = "interested";
    harness.threads = {};
  });

  it("reads what a reply means, answers it in the same Gmail thread, and tracks whose turn it is", async () => {
    const { person: cleo, threadId, email } = await setup();
    const repliedAt = new Date(Date.now() - 3600_000);
    harness.reply = { at: repliedAt, snippet: "Interesting, how does billing work?", from: `Cleo <${email}>`, bounced: false, threadId };
    await engine.refresh();
    const replied = await reload(cleo.id);
    expect(replied).toMatchObject({ stage: "replied", metadata: expect.objectContaining({ conversation: { lastFrom: "them", lastAt: repliedAt.toISOString(), intent: "interested" } }) });
    const [inbound] = await db.select().from(schema.messages).where(and(eq(schema.messages.personId, cleo.id), eq(schema.messages.direction, "in")));
    expect(inbound).toMatchObject({ threadId, metadata: { intent: "interested" } });
    expect((await queries.loadToday()).replies.map((reply) => reply.person.id)).toContain(cleo.id);

    // The conversation shows Gmail's thread, and a reply goes into it.
    harness.threads[threadId] = [
      { id: "g1", threadId, at: new Date(Date.now() - 3 * 3600_000), from: "Viraat <owner@exla.ai>", fromUs: true, subject: "mac ci at talk", messageId: "<ours@mail.gmail.com>", text: "first" },
      { id: "g2", threadId, at: repliedAt, from: `Cleo <${email}>`, fromUs: false, subject: "Re: mac ci at talk", messageId: "<theirs@talk.dev>", text: "Interesting, how does billing work?" },
    ];
    const conversation = (await engine.loadConversation(cleo.id))!;
    expect(conversation.entries.map((entry) => [entry.from, entry.text, entry.intent])).toEqual([
      ["us", "first", null],
      ["them", "Interesting, how does billing work?", "interested"],
    ]);
    expect(conversation.emailTarget).toEqual({ threadId, inReplyTo: "<theirs@talk.dev>", subject: "Re: mac ci at talk" });
    expect(await engine.suggestReply(cleo.id, "email")).toBe("Happy to show you. Does Tuesday work?");

    const sentBefore = harness.sent.length;
    const messagesBefore = (await db.select().from(schema.messages).where(eq(schema.messages.personId, cleo.id))).length;
    const preview = await engine.previewEmail({ personId: cleo.id, body: "Per second, $1.10/hr. Want a quick call?" });
    expect(preview).toMatchObject({ to: email, subject: "Re: mac ci at talk" });
    expect(harness.sent).toHaveLength(sentBefore);
    expect(await db.select().from(schema.messages).where(eq(schema.messages.personId, cleo.id))).toHaveLength(messagesBefore);
    const { outcome } = await engine.sendReply(cleo.id, { channel: "email", body: "Per second, $1.10/hr. Want a quick call?" });
    expect(outcome).toEqual({ status: "sent" });
    expect(harness.sent.slice(sentBefore)).toEqual([
      expect.objectContaining({ to: email, threadId, inReplyTo: "<theirs@talk.dev>", subject: "Re: mac ci at talk" }),
    ]);
    const answered = await reload(cleo.id);
    // Still a conversation, now waiting on them; the sequence didn't move.
    expect(answered).toMatchObject({ stage: "replied", nextStep: 1, metadata: expect.objectContaining({ conversation: expect.objectContaining({ lastFrom: "us" }) }) });
    expect((await queries.loadToday()).replies.map((reply) => reply.person.id)).not.toContain(cleo.id);
    const tracked = (await queries.loadPipeline(null)).items.find((item) => item.person.id === cleo.id);
    expect(tracked).toMatchObject({ state: "replied", status: "Waiting on them" });

    // They write again: the next check sees it and it's their turn.
    harness.reply = { at: new Date(Date.now() + 5000), snippet: "Tuesday works", from: `Cleo <${email}>`, bounced: false, threadId };
    await engine.refresh();
    expect((await reload(cleo.id)).metadata).toMatchObject({ conversation: expect.objectContaining({ lastFrom: "them" }) });
    expect((await queries.loadPipeline(null)).items.find((item) => item.person.id === cleo.id)).toMatchObject({
      state: "needs-you",
      status: "Needs your reply · Interested",
    });
  });

  it("closes someone who asks to unsubscribe, and won't send them anything more", async () => {
    const { person: cleo, threadId, email } = await setup();
    harness.replyIntent = "unsubscribe";
    harness.reply = { at: new Date(Date.now() - 60_000), snippet: "Please remove me from your list", from: `Cleo <${email}>`, bounced: false, threadId };
    await engine.refresh();
    expect(await reload(cleo.id)).toMatchObject({ stage: "closed", closedReason: "unsubscribed" });
    const sentBefore = harness.sent.length;
    expect((await engine.sendReply(cleo.id, { channel: "email", body: "Sorry!" })).outcome).toMatchObject({ status: "skipped" });
    expect(harness.sent).toHaveLength(sentBefore);
  });
});

describe("pipeline", () => {
  it("tracks where everyone enrolled stands, in their campaign's project", async () => {
    const [project] = await db
      .insert(schema.projects)
      .values({ name: "Pipeline test", url: "https://pipeline.dev", pitch: "x", icp: "x" })
      .returning();
    const [company] = await db.insert(schema.companies).values({ name: "Pipe Co", domain: "pipe.dev", source: "manual" }).returning();
    await db.insert(schema.fits).values({ companyId: company!.id, projectId: project!.id, score: 80 });
    const [waiting, drafted] = await db
      .insert(schema.people)
      .values(
        ["Wren Waits", "Dov Drafted"].map((name) => ({
          companyId: company!.id,
          name,
          title: "CTO",
          email: `${name.split(" ")[0]!.toLowerCase()}@pipe.dev`,
          emailStatus: "found" as const,
          source: "manual",
        })),
      )
      .returning();
    const steps = [
      { channel: "email" as const, waitDays: 0, guidance: "" },
      { channel: "email" as const, waitDays: 3, guidance: "" },
    ];
    const [staged, live] = await db
      .insert(schema.campaigns)
      .values([
        { projectId: project!.id, name: "Staged", angle: "x", active: false, steps },
        { projectId: project!.id, name: "Live", angle: "x", active: true, steps },
      ])
      .returning();
    await engine.enroll([waiting!.id], staged!.id);
    await engine.enroll([drafted!.id], live!.id);
    const item = (data: Awaited<ReturnType<typeof queries.loadPipeline>>, id: string) => data.items.find((row) => row.person.id === id);

    const before = await queries.loadPipeline(project!.id);
    expect(before.items).toHaveLength(2);
    expect(item(before, waiting!.id)).toMatchObject({ state: "waiting", status: "Waits for launch", next: { channel: "email" } });
    expect(item(before, drafted!.id)).toMatchObject({ state: "needs-you", status: "Draft on Today", next: null });

    const [draft] = await draftsFor(drafted!.id);
    await engine.sendMessage(draft!.id);
    const after = await queries.loadPipeline(project!.id);
    expect(item(after, drafted!.id)).toMatchObject({ state: "in-sequence", status: "1 sent", sent: 1, last: { channel: "email" }, next: { channel: "email" } });
    expect(after.counts).toMatchObject({ "needs-you": 0, waiting: 1, "in-sequence": 1 });
    expect(after.byProject).toEqual([{ name: "Pipeline test", enrolled: 2, contacted: 1, replied: 0, meetings: 0 }]);
    // Another project's tracker doesn't list them; every project's does.
    expect((await queries.loadPipeline(await firstProjectId())).items.map((row) => row.person.id)).not.toContain(drafted!.id);
    expect((await queries.loadPipeline(null)).items.map((row) => row.person.id)).toContain(drafted!.id);
  });
});

describe("LinkedIn activity", () => {
  const DAY = 86_400_000;
  // A LinkedIn activity id carries its creation time above the low 22 bits.
  const activityId = (at: number) => (BigInt(at) * BigInt(4_194_304) + BigInt(12_345)).toString();
  let n = 0;

  async function setup(options: { active?: boolean } = {}) {
    n += 1;
    const domain = `posts${n}.dev`;
    const [company] = await db.insert(schema.companies).values({ name: `Posts Co ${n}`, domain, source: "manual" }).returning();
    const person = await addPerson(company!.id, domain);
    const [campaign] = await db
      .insert(schema.campaigns)
      .values({
        name: `Posts campaign ${n}`,
        angle: "x",
        active: options.active ?? false,
        steps: [
          { channel: "email", waitDays: 0, guidance: "" },
          { channel: "linkedin_invite", waitDays: 1, guidance: "" },
        ],
      })
      .returning();
    return { company: company!, person, campaign: campaign! };
  }

  async function addPerson(companyId: string, domain: string) {
    n += 1;
    const [person] = await db
      .insert(schema.people)
      .values({
        companyId,
        name: `Lia Li ${n}`,
        title: "CTO",
        email: `lia${n}@${domain}`,
        emailStatus: "found",
        linkedinUrl: `https://www.linkedin.com/in/lia-li-${n}`,
        source: "manual",
      })
      .returning();
    return person!;
  }

  const activityOf = async (personId: string) => {
    const [row] = await db.select().from(schema.people).where(eq(schema.people.id, personId));
    return row!.metadata.linkedinActivity as Record<string, unknown> | undefined;
  };

  beforeEach(() => {
    harness.activityOn = true;
  });
  afterEach(() => {
    harness.activityOn = false;
  });

  it("reads the posts of people staged into a LinkedIn campaign and files them as dated, linked signals", async () => {
    const { company, person, campaign } = await setup();
    await engine.enroll([person.id], campaign.id);
    expect(harness.activityStarts.at(-1)).toBe(person.linkedinUrl);
    const runId = (await activityOf(person.id))!.runId as string;
    expect(runId).toMatch(/^activity-/);

    const postedAt = Date.now() - 12 * DAY;
    harness.activityRuns[runId] = {
      status: "completed",
      data: {
        posts: [
          { urn: `urn:li:activity:${activityId(postedAt)}`, text: "Our iOS CI queue hit 40 minutes today", when: "1w", repost: false },
          { text: "Hiring an iOS engineer in Berlin", when: "3d", url: "https://evil.example/x" },
          { text: "Throwback to our launch", when: "5mo" },
          { text: "   ", when: "1d" },
        ],
      },
    };
    await engine.refresh();

    const posts = await db
      .select()
      .from(schema.signals)
      .where(and(eq(schema.signals.companyId, company.id), eq(schema.signals.kind, "linkedin")));
    // The five-month-old post is too old to mention; the blank one is nothing.
    expect(posts.map((post) => [post.title, post.strength]).sort()).toEqual([
      ["Hiring an iOS engineer in Berlin", 2],
      ["Our iOS CI queue hit 40 minutes today", 3],
    ]);
    const exact = posts.find((post) => post.strength === 3)!;
    expect(exact.url).toBe(`https://www.linkedin.com/feed/update/urn:li:activity:${activityId(postedAt)}/`);
    expect(exact.observedAt.getTime()).toBe(postedAt);
    expect(exact.detail).toBe(`${person.name} on LinkedIn`);
    // A link that isn't LinkedIn's own becomes their activity page.
    expect(posts.find((post) => post.strength === 2)!.url).toBe(`${person.linkedinUrl}/recent-activity/all/`);
    expect(await activityOf(person.id)).toMatchObject({ runId: null, posts: 2 });

    // Launch reuses the read (no second visit) and drafts from the posts at once.
    const starts = harness.activityStarts.length;
    expect(await engine.launchCampaign(campaign.id)).toEqual({ drafted: 1, heldBack: [], waiting: 0 });
    expect(harness.activityStarts.length).toBe(starts);
    expect(harness.draftInputs.at(-1)!.signals.some((signal) => signal.kind === "linkedin")).toBe(true);
    expect(await engine.queueActivityReads([person.id])).toBe(0);
  });

  it("holds the first draft while the read runs, then writes it without after 30 minutes", async () => {
    const { person, campaign } = await setup();
    await engine.enroll([person.id], campaign.id);
    expect(await engine.launchCampaign(campaign.id)).toEqual({ drafted: 0, heldBack: [], waiting: 1 });
    expect(await db.select().from(schema.messages).where(eq(schema.messages.personId, person.id))).toEqual([]);

    // Still running half an hour later: the draft goes ahead without the posts.
    const late = new Date(Date.now() - 31 * 60_000).toISOString();
    await db
      .update(schema.people)
      .set({ metadata: sql`jsonb_set(${schema.people.metadata}, '{linkedinActivity,queuedAt}', ${JSON.stringify(late)}::jsonb)` })
      .where(eq(schema.people.id, person.id));
    expect(await engine.draftDue({ personIds: [person.id] })).toMatchObject({ drafted: 1, waiting: 0 });
  });

  it("drafts at once when the worker can't take the read", async () => {
    harness.activityOn = false;
    const { person, campaign } = await setup({ active: true });
    expect(await engine.enroll([person.id], campaign.id)).toMatchObject({ enrolled: 1, drafted: 1, waiting: 0 });
    expect(await activityOf(person.id)).toBeUndefined();
  });

  it("keeps to the daily cap, and retries a failed read after a day", async () => {
    const settings = await loadSettings();
    const { company, person, campaign } = await setup();
    const colleague = await addPerson(company.id, `posts${n}.dev`);
    const [today] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(schema.people)
      .where(sql`(${schema.people.metadata}->'linkedinActivity'->>'queuedAt')::timestamptz > now() - interval '1 day'`);
    await saveSettings({ ...settings, dailyActivityReads: today!.count + 1 });
    try {
      const before = harness.activityStarts.length;
      await engine.enroll([person.id, colleague.id], campaign.id);
      expect(harness.activityStarts.length).toBe(before + 1);
    } finally {
      await saveSettings(settings);
    }

    const [read] = await db
      .select()
      .from(schema.people)
      .where(and(inArray(schema.people.id, [person.id, colleague.id]), sql`${schema.people.metadata}->'linkedinActivity'->>'runId' is not null`));
    const runId = (read!.metadata.linkedinActivity as { runId: string }).runId;
    harness.activityRuns[runId] = { status: "failed", code: "runFailed", message: "The browser run failed." };
    await engine.refresh();
    expect(await activityOf(read!.id)).toMatchObject({ runId: null, failedAt: expect.any(String) });
    expect(await engine.queueActivityReads([read!.id])).toBe(0);

    const dayAgo = new Date(Date.now() - DAY - 60_000).toISOString();
    await db
      .update(schema.people)
      .set({ metadata: sql`jsonb_set(${schema.people.metadata}, '{linkedinActivity,failedAt}', ${JSON.stringify(dayAgo)}::jsonb)` })
      .where(eq(schema.people.id, read!.id));
    expect(await engine.queueActivityReads([read!.id])).toBe(1);
  });
});

describe("Slack campaigns, follow-up detection, and logged replies", () => {
  it("runs a Slack sequence, flags overdue follow-ups on Pipeline, and stops open follow-ups when a reply is logged", async () => {
    const projectId = await firstProjectId();
    const [slackCampaign] = await db
      .insert(schema.campaigns)
      .values({
        projectId,
        name: "Customer savings cards",
        angle: "Follow up on AWS savings cards in customer Slack channels.",
        active: true,
        steps: [
          { channel: "slack", waitDays: 0, guidance: "Initial savings card" },
          { channel: "slack", waitDays: 3, guidance: "Check in on thread" },
        ],
      })
      .returning();
    const [co] = await db
      .insert(schema.companies)
      .values({ name: "Bild Test", domain: "bild-slack-test.ai", source: "manual" })
      .returning();
    await db.insert(schema.fits).values({ projectId, companyId: co!.id, status: "target", score: 92, researchedAt: new Date() });
    const [cto] = await db
      .insert(schema.people)
      .values({
        companyId: co!.id,
        name: "Roop SlackTest",
        title: "CTO",
        source: "manual",
        metadata: { slackUrl: "https://exlagroup.slack.com/archives/C0CE47D4RNF/p1796606056635749" },
      })
      .returning();

    const enrolled = await engine.enroll([cto!.id], slackCampaign!.id);
    expect(enrolled).toMatchObject({ enrolled: 1, drafted: 1 });
    const [step0] = await draftsFor(cto!.id);
    expect(step0).toMatchObject({ channel: "slack", status: "draft", step: 0 });

    const sent = await engine.sendMessage(step0!.id);
    expect(sent).toEqual({ status: "sent" });

    // Simulate 4 days passing since Step 0 with no Step 1 draft written yet -> surfaces in Follow up.
    const fourDaysAgo = new Date(Date.now() - 4 * 86_400_000);
    await db
      .update(schema.people)
      .set({ lastContactedAt: fourDaysAgo, nextStepAt: new Date(Date.now() - 3_600_000) })
      .where(eq(schema.people.id, cto!.id));

    const pipelineBefore = await queries.loadPipeline(projectId);
    const itemBefore = pipelineBefore.items.find((item) => item.person.id === cto!.id)!;
    expect(itemBefore.needsFollowUp).toBe(true);
    expect(itemBefore.followUpReason).toBe("No reply · 4d");
    expect(pipelineBefore.items.filter((item) => item.needsFollowUp).length).toBeGreaterThanOrEqual(1);

    // Draft Step 1 onto Today, then log an inbound Slack reply -> skips open Step 1 draft and sets stage = replied.
    expect(await engine.draftDue({ personIds: [cto!.id] })).toMatchObject({ drafted: 1 });
    await engine.logInboundReply(cto!.id, { channel: "slack", body: "Yes please turn off the stray notebook!" });

    const afterPerson = await person("Roop SlackTest");
    expect(afterPerson.stage).toBe("replied");
    const allMsgs = await draftsFor(cto!.id);
    expect(allMsgs.find((m) => m.step === 1)?.status).toBe("skipped");
    expect(allMsgs.some((m) => m.direction === "in" && m.channel === "slack" && m.status === "received")).toBe(true);
  });
});
