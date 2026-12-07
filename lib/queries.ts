import "server-only";

import { and, asc, count, desc, eq, gte, ilike, inArray, isNotNull, isNull, lte, or, sql, type SQL } from "drizzle-orm";

import { getDatabase } from "@/lib/db/client";
import { campaigns, categories, companies, fits, messages, people, projects, signals, type Person } from "@/lib/db/schema";
import { CHANNEL_LABELS, companyPipeline, readConversation, readInTouch, readSlackUrl, REPLY_INTENT_LABELS, type Channel } from "@/lib/domain";
import { companiesShortOfPeople, fitView, loadFits, pickFit, type FitRow } from "@/lib/fits";
import { LinkedinClient, workerConfig } from "@/lib/linkedin";
import { learnLifts, rankInputFor, rankPerson, STAKEHOLDER_LABELS, stakeholderOf, type GroupStat, type Stakeholder } from "@/lib/rank";
import { ensureDefaults } from "@/lib/seed";
import { listConnections, loadApiKey, loadRuntimeState, loadSettings } from "@/lib/store";

const DAY = 24 * 60 * 60 * 1000;

// Drafts waiting on Today, for the sidebar's count.
export async function countTodayDrafts() {
  const [row] = await getDatabase()
    .select({ count: sql<number>`count(*)::int` })
    .from(messages)
    .where(and(eq(messages.direction, "out"), eq(messages.status, "draft"), or(isNull(messages.dueAt), lte(messages.dueAt, new Date()))));
  return row?.count ?? 0;
}

export async function loadToday() {
  const database = getDatabase();
  const now = new Date();
  const todayRows = () => database
    .select({
      message: messages,
      person: {
        id: people.id,
        name: people.name,
        title: people.title,
        email: people.email,
        emailStatus: people.emailStatus,
        linkedinUrl: people.linkedinUrl,
        twitterUrl: people.twitterUrl,
        metadata: people.metadata,
      },
      company: { id: companies.id, name: companies.name, domain: companies.domain },
      campaign: { id: campaigns.id, name: campaigns.name, steps: campaigns.steps },
      project: { id: projects.id, name: projects.name },
    })
    .from(messages)
    .innerJoin(people, eq(people.id, messages.personId))
    .leftJoin(companies, eq(companies.id, people.companyId))
    .leftJoin(campaigns, eq(campaigns.id, messages.campaignId))
    .leftJoin(projects, eq(projects.id, campaigns.projectId));
  const queue = await todayRows()
    .where(
      and(
        eq(messages.direction, "out"),
        or(
          and(eq(messages.status, "draft"), or(isNull(messages.dueAt), lte(messages.dueAt, now))),
          inArray(messages.status, ["failed", "sending"]),
        ),
      ),
    )
    .orderBy(asc(messages.dueAt), asc(messages.createdAt))
    .limit(100);

  const recent = await todayRows()
    .where(and(eq(messages.direction, "out"), inArray(messages.status, ["sent", "skipped"]), gte(messages.updatedAt, new Date(now.getTime() - 7 * DAY))))
    .orderBy(desc(messages.updatedAt))
    .limit(100);

  // People whose last word is theirs, latest message each: the owner owes an
  // answer. Once the owner replies from the conversation they drop off.
  const inbound = await database
    .select({
      person: { id: people.id, name: people.name, title: people.title, stage: people.stage, repliedAt: people.repliedAt },
      company: { id: companies.id, name: companies.name },
      message: { body: messages.body, channel: messages.channel, sentAt: messages.sentAt, metadata: messages.metadata },
    })
    .from(messages)
    .innerJoin(people, eq(people.id, messages.personId))
    .leftJoin(companies, eq(companies.id, people.companyId))
    .where(
      and(
        eq(messages.direction, "in"),
        inArray(people.stage, ["replied", "meeting"]),
        sql`coalesce(${people.metadata}->'conversation'->>'lastFrom', 'them') = 'them'`,
      ),
    )
    .orderBy(desc(messages.sentAt))
    .limit(90);
  const replies = inbound.filter((row, index) => inbound.findIndex((other) => other.person.id === row.person.id) === index).slice(0, 30);

  // Raw sql params bypass column encoders, so timestamps go in as ISO text.
  const weekAgo = new Date(now.getTime() - 7 * DAY).toISOString();
  const [stats] = await database
    .select({
      sentWeek: sql<number>`count(*) filter (where ${messages.direction} = 'out' and ${messages.status} = 'sent' and ${messages.sentAt} >= ${weekAgo}::timestamptz)::int`,
      repliesWeek: sql<number>`count(*) filter (where ${messages.direction} = 'in' and ${messages.sentAt} >= ${weekAgo}::timestamptz)::int`,
    })
    .from(messages);
  const [active] = await database.select({ value: count() }).from(people).where(eq(people.stage, "active"));
  const [nextDue] = await database
    .select({ at: people.nextStepAt })
    .from(people)
    .where(and(eq(people.stage, "active"), gte(people.nextStepAt, now)))
    .orderBy(asc(people.nextStepAt))
    .limit(1);

  // The hourly job (Fly machine threadline-hourly-sync) records what it found
  // broken in runtime.health; if it stops running, that's a problem too.
  const runtime = await loadRuntimeState();
  const stale = !runtime.lastRefreshAt || now.getTime() - Date.parse(runtime.lastRefreshAt) > 3 * 60 * 60 * 1000;

  // With more than one project, each draft says which product it sells.
  const [projectCount] = await database.select({ value: count() }).from(projects);
  return {
    queue: queue.map((row) => ({ ...row, project: (projectCount?.value ?? 0) > 1 && row.project?.id ? row.project : null })),
    recent: recent.map((row) => ({ ...row, project: (projectCount?.value ?? 0) > 1 && row.project?.id ? row.project : null })),
    replies,
    stats: {
      sentWeek: stats?.sentWeek ?? 0,
      repliesWeek: stats?.repliesWeek ?? 0,
      active: active?.value ?? 0,
      nextDueAt: nextDue?.at ?? null,
    },
    runtime,
    attention: [
      ...(runtime.health?.problems ?? []),
      ...(stale ? ["Background checks haven't run in over 3 hours, so replies and problems aren't being picked up."] : []),
    ],
  };
}

export type TodayData = Awaited<ReturnType<typeof loadToday>>;

const ROLE_ORDER: Record<Stakeholder, number> = { decider: 0, champion: 1, user: 2, other: 3, unknown: 4 };
const reachOf = (person: Pick<Person, "email" | "emailStatus" | "linkedinUrl" | "twitterUrl" | "metadata">) =>
  person.email && person.emailStatus !== "bounced"
    ? person.emailStatus === "guessed"
      ? ("guessed" as const)
      : ("email" as const)
    : readSlackUrl(person.metadata)
      ? ("slack" as const)
      : person.linkedinUrl
        ? ("linkedin" as const)
        : person.twitterUrl
          ? ("x" as const)
          : ("none" as const);

// A company's fits as the cross-project chips rows show.
const fitChips = (rows: FitRow[] | undefined) =>
  (rows ?? []).map((fit) => ({ projectId: fit.projectId, project: fit.project.name, score: fit.score, status: fit.status, persona: fit.persona?.name ?? null }));

// Correlated subqueries over a company's fits, limited to the project in view
// (all projects when null). Drizzle renders column refs inside raw sql
// unqualified, so the outer company is spelled out.
function fitScope(projectId: string | null, companyRef: SQL = sql.raw(`"companies"."id"`)) {
  const inProject = projectId ? sql` and f.project_id = ${projectId}` : sql``;
  return {
    where: (extra: SQL = sql``) => sql`exists (select 1 from fits f where f.company_id = ${companyRef}${inProject}${extra})`,
    bestScore: sql<number | null>`(select max(f.score) from fits f where f.company_id = ${companyRef}${inProject} and f.status <> 'archived')`,
  };
}

// Companies as accounts: firmographics, where they stand, and their key
// stakeholders (deciders first, then champions, best-ranked within each).
// Each row shows its fit for the project in view, and which other projects
// it's in.
export async function loadProspects(filters: {
  projectId: string | null;
  q?: string | undefined;
  view?: string | undefined;
  categoryId?: string | undefined;
  sort?: string | undefined;
}) {
  const database = getDatabase();
  const q = filters.q?.trim().replace(/[%_\\]/g, "");
  const view = filters.view ?? "all";
  const scope = fitScope(filters.projectId);
  const open = scope.where(sql` and f.status <> 'archived'`);
  const topStrength = sql<number | null>`(select max(s.strength)::int from signals s where s.company_id = "companies"."id")`;
  const staffWhere = (stages: string) => sql.raw(`exists (select 1 from people p where p.company_id = "companies"."id"${stages})`);
  const stageCount = (stage: string) => sql<number>`(select count(*)::int from people p where p.company_id = "companies"."id" and p.stage = ${stage})`;
  const byFit = sql`${scope.bestScore} desc nulls last`;
  const order = {
    fit: [byFit, sql`${topStrength} desc nulls last`, desc(companies.createdAt)],
    size: [sql`${companies.teamSize} desc nulls last`, byFit],
    funding: [sql`${companies.fundingDate} desc nulls last`, sql`${companies.totalFunding} desc nulls last`, byFit],
    added: [desc(companies.createdAt)],
  }[filters.sort ?? "fit"] ?? [byFit, desc(companies.createdAt)];
  const rows = await database
    .select({
      id: companies.id,
      name: companies.name,
      domain: companies.domain,
      website: companies.website,
      linkedinUrl: companies.linkedinUrl,
      location: companies.location,
      teamSize: companies.teamSize,
      engineers: companies.engineers,
      fundingStage: companies.fundingStage,
      fundingDate: companies.fundingDate,
      totalFunding: companies.totalFunding,
      industry: companies.industry,
      ycBatch: companies.ycBatch,
      source: companies.source,
      enrichedAt: companies.enrichedAt,
      createdAt: companies.createdAt,
      signalCount: sql<number>`(select count(*)::int from signals s where s.company_id = "companies"."id")`,
      topSignal: sql<string | null>`(select s.title from signals s where s.company_id = "companies"."id" order by s.strength desc, s.observed_at desc limit 1)`,
      topStrength,
      peopleCount: sql<number>`(select count(*)::int from people p where p.company_id = "companies"."id")`,
      active: stageCount("active"),
      replied: stageCount("replied"),
      meeting: stageCount("meeting"),
      closed: stageCount("closed"),
    })
    .from(companies)
    .where(
      and(
        view === "archived" ? and(scope.where(sql` and f.status = 'archived'`), sql`not ${open}`) : open,
        view === "unresearched" ? scope.where(sql` and f.researched_at is null`) : undefined,
        view === "hot" ? scope.where(sql` and f.score >= 70`) : undefined,
        view === "ready" ? and(staffWhere(""), sql`not ${staffWhere(" and p.stage <> 'new'")}`) : undefined,
        view === "in_sequence" ? staffWhere(" and p.stage = 'active'") : undefined,
        view === "replied" ? staffWhere(" and p.stage in ('replied', 'meeting')") : undefined,
        filters.categoryId === "none"
          ? scope.where(sql` and f.category_id is null`)
          : filters.categoryId
            ? scope.where(sql` and f.category_id = ${filters.categoryId}`)
            : undefined,
        q
          ? or(
              ilike(companies.name, `%${q}%`),
              ilike(companies.domain, `%${q}%`),
              ilike(companies.description, `%${q}%`),
              ilike(companies.industry, `%${q}%`),
            )
          : undefined,
      ),
    )
    .orderBy(...order)
    .limit(300);

  const ids = rows.map((row) => row.id);
  const [staff, fitsByCompany, { lifts }, evidence] = await Promise.all([
    ids.length
      ? database
          .select({
            id: people.id,
            companyId: people.companyId,
            name: people.name,
            title: people.title,
            email: people.email,
            emailStatus: people.emailStatus,
            linkedinUrl: people.linkedinUrl,
            twitterUrl: people.twitterUrl,
            stage: people.stage,
            metadata: people.metadata,
          })
          .from(people)
          .where(inArray(people.companyId, ids))
      : [],
    loadFits(ids),
    loadLearning(),
    // What surfaced them: the problems they've posted about, strongest first.
    ids.length
      ? database
          .select({ companyId: signals.companyId, kind: signals.kind, title: signals.title, url: signals.url, strength: signals.strength, observedAt: signals.observedAt })
          .from(signals)
          .where(and(inArray(signals.companyId, ids), gte(signals.strength, 2)))
          .orderBy(desc(signals.strength), desc(signals.observedAt))
      : [],
  ]);
  const painsOf = new Map<string, typeof evidence>();
  for (const signal of evidence) {
    const list = painsOf.get(signal.companyId) ?? [];
    if (list.length < 2) painsOf.set(signal.companyId, [...list, signal]);
  }
  const byCompany = new Map<string, typeof staff>();
  for (const person of staff) {
    if (person.companyId) byCompany.set(person.companyId, [...(byCompany.get(person.companyId) ?? []), person]);
  }

  return rows.map(({ active, replied, meeting, closed, ...row }) => {
    const fit = pickFit(fitsByCompany.get(row.id), filters.projectId);
    const stakeholders = (byCompany.get(row.id) ?? [])
      .map((person) => ({
        id: person.id,
        name: person.name,
        title: person.title,
        stage: person.stage,
        reach: reachOf(person),
        email: person.email && person.emailStatus !== "bounced" ? person.email : null,
        emailStatus: person.emailStatus,
        linkedinUrl: person.linkedinUrl,
        twitterUrl: person.twitterUrl,
        slackUrl: readSlackUrl(person.metadata),
        ...rankPerson(rankInputFor(person, row, fitView(fit)), lifts),
      }))
      .sort((a, b) => ROLE_ORDER[a.stakeholder] - ROLE_ORDER[b.stakeholder] || b.score - a.score);
    return {
      ...row,
      status: fit?.status ?? "new",
      score: fit?.score ?? null,
      fitSummary: fit?.fitSummary ?? null,
      researchedAt: fit?.researchedAt ?? null,
      category: fit?.persona ? { id: fit.persona.id, name: fit.persona.name } : null,
      fits: fitChips(fitsByCompany.get(row.id)),
      pipeline: companyPipeline({ people: row.peopleCount, active, replied, meeting, closed }),
      contacted: active + replied + meeting + closed,
      pains: (painsOf.get(row.id) ?? []).map(({ kind, title, url, strength, observedAt }) => ({ kind, title, url, strength, observedAt })),
      stakeholders: stakeholders.slice(0, 3).map((person) => ({
        id: person.id,
        name: person.name,
        title: person.title,
        stage: person.stage,
        reach: person.reach,
        email: person.email,
        emailStatus: person.emailStatus,
        linkedinUrl: person.linkedinUrl,
        twitterUrl: person.twitterUrl,
        slackUrl: person.slackUrl,
        stakeholder: person.stakeholder,
        score: person.score,
      })),
      missing: (["decider", "champion"] as const).filter((role) => !stakeholders.some((person) => person.stakeholder === role)),
    };
  });
}

export type ProspectRow = Awaited<ReturnType<typeof loadProspects>>[number];

// A company with its fit for the project in view (the best one across
// projects when all are in view) and its fits everywhere else.
export async function loadCompany(id: string, projectId: string | null) {
  const database = getDatabase();
  const [company] = await database.select().from(companies).where(eq(companies.id, id)).limit(1);
  if (!company) return null;
  const [companySignals, companyPeople, fitsByCompany, { lifts }] = await Promise.all([
    database
      .select()
      .from(signals)
      .where(eq(signals.companyId, id))
      .orderBy(desc(signals.strength), desc(signals.observedAt)),
    database.select().from(people).where(eq(people.companyId, id)).orderBy(asc(people.createdAt)),
    loadFits([id]),
    loadLearning(),
  ]);
  const personMessages = companyPeople.length
    ? await database
        .select()
        .from(messages)
        .where(inArray(messages.personId, companyPeople.map((p) => p.id)))
        .orderBy(asc(messages.createdAt))
    : [];
  const all = fitsByCompany.get(id) ?? [];
  const fit = pickFit(all, projectId);
  const ranked = companyPeople
    .map((person) => ({ ...person, rank: rankPerson(rankInputFor(person, company, fitView(fit ?? pickFit(all, null))), lifts) }))
    .sort((a, b) => ROLE_ORDER[a.rank.stakeholder] - ROLE_ORDER[b.rank.stakeholder] || b.rank.score - a.rank.score);
  return { company, fit, fits: all, signals: companySignals, people: ranked, messages: personMessages, categoryCampaignId: fit?.persona?.campaignId ?? null };
}

export type CompanyData = NonNullable<Awaited<ReturnType<typeof loadCompany>>>;

// ── People (the CRM) ─────────────────────────────────────────────────────────
// Everyone on file, ranked by rankPerson. "best" is who to contact next: not
// yet in a sequence, not held back as already in touch.

export const PEOPLE_VIEWS = ["best", "active", "replied", "held", "shared", "closed", "all"] as const;
export type PeopleView = (typeof PEOPLE_VIEWS)[number];

export async function loadPeople(filters: {
  // The project in view: people at companies filed in it, or in one of its
  // campaigns. null = everyone.
  projectId: string | null;
  view?: string | undefined;
  q?: string | undefined;
  campaignId?: string | undefined;
  // Only people at companies filed under these personas.
  categoryIds?: string[] | undefined;
  // Rank reach as a campaign starting on this channel would.
  opensWith?: Channel | undefined;
  // At most this many from one company, best first.
  perCompany?: number;
  limit?: number;
}) {
  const database = getDatabase();
  const view: PeopleView = (PEOPLE_VIEWS as readonly string[]).includes(filters.view ?? "") ? (filters.view as PeopleView) : "best";
  const q = filters.q?.trim().replace(/[%_\\]/g, "");
  const held = sql`(${people.metadata}->'inTouch' is not null and coalesce(${people.metadata}->>'inTouchOverride', '') <> 'true')`;
  const scope = fitScope(filters.projectId, sql.raw(`"people"."company_id"`));
  const anywhere = fitScope(null, sql.raw(`"people"."company_id"`));
  const rows = await database
    .select({
      person: people,
      company: { id: companies.id, name: companies.name, domain: companies.domain },
      campaign: { id: campaigns.id, name: campaigns.name, steps: campaigns.steps, projectId: campaigns.projectId },
      campaignProject: projects.name,
    })
    .from(people)
    .leftJoin(companies, eq(companies.id, people.companyId))
    .leftJoin(campaigns, eq(campaigns.id, people.campaignId))
    .leftJoin(projects, eq(projects.id, campaigns.projectId))
    .where(
      and(
        filters.projectId ? or(scope.where(), eq(campaigns.projectId, filters.projectId)) : undefined,
        view === "best" ? and(eq(people.stage, "new"), sql`not ${held}`, scope.where(sql` and f.status <> 'archived'`)) : undefined,
        view === "active" ? eq(people.stage, "active") : undefined,
        view === "replied" ? inArray(people.stage, ["replied", "meeting"]) : undefined,
        view === "held" ? and(inArray(people.stage, ["new", "active"]), held) : undefined,
        view === "shared" ? sql`(select count(*) from fits f where f.company_id = "people"."company_id") > 1` : undefined,
        view === "closed" ? eq(people.stage, "closed") : undefined,
        filters.campaignId ? eq(people.campaignId, filters.campaignId) : undefined,
        filters.categoryIds?.length
          ? anywhere.where(sql` and f.category_id in (${sql.join(filters.categoryIds.map((id) => sql`${id}`), sql`, `)})`)
          : undefined,
        q ? or(ilike(people.name, `%${q}%`), ilike(people.title, `%${q}%`), ilike(companies.name, `%${q}%`)) : undefined,
      ),
    )
    .orderBy(desc(people.updatedAt))
    .limit(1000);
  const [learning, fitsByCompany] = await Promise.all([
    loadLearning(),
    loadFits(rows.flatMap(({ company }) => (company?.id ? [company.id] : []))),
  ]);
  const ranked = rows.map(({ person, company, campaign, campaignProject }) => {
    const companyFits = company?.id ? fitsByCompany.get(company.id) : undefined;
    const fit = pickFit(companyFits, filters.projectId);
    return {
      id: person.id,
      name: person.name,
      title: person.title,
      email: person.email,
      emailStatus: person.emailStatus,
      linkedinUrl: person.linkedinUrl,
      twitterUrl: person.twitterUrl,
      slackUrl: readSlackUrl(person.metadata),
      stage: person.stage,
      closedReason: person.closedReason,
      nextStep: person.nextStep,
      nextStepAt: person.nextStepAt,
      lastContactedAt: person.lastContactedAt,
      repliedAt: person.repliedAt,
      inTouch: readInTouch(person.metadata),
      included: person.metadata.inTouchOverride === true,
      company: company?.id ? { id: company.id, name: company.name, score: fit?.score ?? null, domain: company.domain } : null,
      persona: fit?.persona ? { id: fit.persona.id, name: fit.persona.name } : null,
      campaign: campaign?.id
        ? { id: campaign.id, name: campaign.name, steps: campaign.steps.length, projectId: campaign.projectId, project: campaignProject }
        : null,
      // Every project this person's company is filed in, so the same person
      // shows as one record wherever they turn up.
      projects: fitChips(companyFits),
      rank: rankPerson(rankInputFor(person, company?.id ? company : null, fitView(fit)), learning.lifts, filters.opensWith),
    };
  });
  const time = (value: Date | null) => value?.getTime() ?? 0;
  ranked.sort(
    view === "active"
      ? (a, b) => (time(a.nextStepAt) || Infinity) - (time(b.nextStepAt) || Infinity)
      : view === "replied"
        ? (a, b) => time(b.repliedAt) - time(a.repliedAt)
        : view === "closed"
          ? () => 0
          : (a, b) => b.rank.score - a.rank.score,
  );
  const perCompany = filters.perCompany;
  const counts = new Map<string, number>();
  const kept = perCompany
    ? ranked.filter((row) => {
        if (!row.company) return true;
        const seen = counts.get(row.company.id) ?? 0;
        counts.set(row.company.id, seen + 1);
        return seen < perCompany;
      })
    : ranked;
  return { view, rows: kept.slice(0, filters.limit ?? 300), total: ranked.length, learning };
}

export type PeopleData = Awaited<ReturnType<typeof loadPeople>>;
export type PersonRow = PeopleData["rows"][number];

// Reply rates among everyone Threadline has written to, by role, by the
// channel of the first message, and by campaign. The role lifts feed ranking.
async function loadLearning() {
  const contacted = await getDatabase()
    .select({
      title: people.title,
      stage: people.stage,
      repliedAt: people.repliedAt,
      campaign: campaigns.name,
      firstChannel: sql<Channel | null>`(select m.channel from messages m where m.person_id = "people"."id" and m.direction = 'out' and m.status = 'sent' order by m.sent_at asc limit 1)`,
    })
    .from(people)
    .leftJoin(campaigns, eq(campaigns.id, people.campaignId))
    .where(isNotNull(people.lastContactedAt));
  const group = (keyOf: (row: (typeof contacted)[number]) => string) => {
    const groups = new Map<string, GroupStat>();
    for (const row of contacted) {
      const key = keyOf(row);
      const stat = groups.get(key) ?? { key, contacted: 0, replied: 0 };
      stat.contacted += 1;
      if (row.repliedAt || row.stage === "replied" || row.stage === "meeting") stat.replied += 1;
      groups.set(key, stat);
    }
    return [...groups.values()].sort((a, b) => b.contacted - a.contacted);
  };
  const byRole = group((row) => stakeholderOf(row.title));
  return {
    contacted: contacted.length,
    replied: byRole.reduce((sum, stat) => sum + stat.replied, 0),
    byRole: byRole.map((stat) => ({ ...stat, label: STAKEHOLDER_LABELS[stat.key as keyof typeof STAKEHOLDER_LABELS] ?? stat.key })),
    byChannel: group((row) => row.firstChannel ?? "none").map((stat) => ({
      ...stat,
      label: stat.key === "none" ? "Unknown" : CHANNEL_LABELS[stat.key as Channel],
    })),
    byCampaign: group((row) => row.campaign ?? "No campaign").map((stat) => ({ ...stat, label: stat.key })),
    lifts: learnLifts(byRole),
  };
}

export async function loadCampaign(id: string) {
  await ensureDefaults();
  const [campaign] = await getDatabase().select().from(campaigns).where(eq(campaigns.id, id)).limit(1);
  if (!campaign) return null;
  const sourcing = await getDatabase()
    .select({ id: categories.id, name: categories.name })
    .from(categories)
    .where(eq(categories.campaignId, id))
    .orderBy(asc(categories.createdAt));
  // Candidates come from the personas that enroll here (the whole project,
  // when none do), ranked by how well this campaign's first step reaches them.
  const [members, suggestions, short] = await Promise.all([
    loadPeople({ projectId: campaign.projectId, view: "all", campaignId: id }),
    loadPeople({
      projectId: campaign.projectId,
      view: "best",
      limit: 15,
      // Two VPs from one company is plenty to start; the rest are on People.
      perCompany: 2,
      categoryIds: sourcing.map((category) => category.id),
      opensWith: campaign.steps[0]?.channel,
    }),
    // Good fits where nobody its first step reaches decides or champions.
    companiesShortOfPeople({ projectId: campaign.projectId, categoryIds: sourcing.map((category) => category.id), channel: campaign.steps[0]?.channel }),
  ]);
  return {
    campaign,
    members: members.rows,
    suggestions: suggestions.rows,
    categories: sourcing,
    shortOfPeople: { companies: short.short.length, searchable: short.searchable.length },
  };
}

export type CampaignData = NonNullable<Awaited<ReturnType<typeof loadCampaign>>>;

// ── Pipeline ───────────────────────────────────────────────────────────────────
// One tracker for everyone enrolled or written to, in every project (or the
// one in view): where each person stands, what was sent last, and what's next.

export const PIPELINE_STATES = ["needs-you", "waiting", "in-sequence", "replied", "closed"] as const;
export type PipelineState = (typeof PIPELINE_STATES)[number];

export async function loadPipeline(projectId: string | null) {
  const database = getDatabase();
  const now = new Date();
  const scope = fitScope(projectId, sql.raw(`"people"."company_id"`));
  const rows = await database
    .select({
      person: {
        id: people.id,
        name: people.name,
        title: people.title,
        stage: people.stage,
        closedReason: people.closedReason,
        nextStep: people.nextStep,
        nextStepAt: people.nextStepAt,
        lastContactedAt: people.lastContactedAt,
        repliedAt: people.repliedAt,
        updatedAt: people.updatedAt,
        metadata: people.metadata,
      },
      company: { id: companies.id, name: companies.name },
      campaign: { id: campaigns.id, name: campaigns.name, steps: campaigns.steps, active: campaigns.active },
      project: { id: projects.id, name: projects.name },
    })
    .from(people)
    .leftJoin(companies, eq(companies.id, people.companyId))
    .leftJoin(campaigns, eq(campaigns.id, people.campaignId))
    .leftJoin(projects, eq(projects.id, campaigns.projectId))
    .where(
      and(
        or(isNotNull(people.campaignId), sql`${people.stage} <> 'new'`, isNotNull(people.lastContactedAt)),
        projectId ? or(eq(campaigns.projectId, projectId), and(isNull(people.campaignId), scope.where())) : undefined,
      ),
    )
    .orderBy(desc(sql`coalesce(${people.repliedAt}, ${people.lastContactedAt}, ${people.updatedAt})`))
    .limit(500);

  const ids = rows.map((row) => row.person.id);
  const history = ids.length
    ? await database
        .select({
          personId: messages.personId,
          channel: messages.channel,
          direction: messages.direction,
          status: messages.status,
          step: messages.step,
          dueAt: messages.dueAt,
          sentAt: messages.sentAt,
        })
        .from(messages)
        .where(and(inArray(messages.personId, ids), sql`${messages.status} <> 'skipped'`))
        .orderBy(asc(messages.createdAt))
    : [];
  const byPerson = new Map<string, typeof history>();
  for (const message of history) byPerson.set(message.personId, [...(byPerson.get(message.personId) ?? []), message]);

  const items = rows.map(({ person, company, campaign, project }) => {
    const own = byPerson.get(person.id) ?? [];
    const sent = own.filter((message) => message.direction === "out" && message.status === "sent");
    const last = sent.at(-1) ?? null;
    const onToday = own.find(
      (message) => message.direction === "out" && (message.status === "failed" || (message.status === "draft" && (!message.dueAt || message.dueAt <= now))),
    );
    const sending = own.some((message) => message.direction === "out" && message.status === "sending");
    const steps = campaign?.id ? campaign.steps : [];
    const next = person.stage === "active" ? steps[person.nextStep] : undefined;
    const conversation = readConversation(person.metadata);
    const owesAnswer = (person.stage === "replied" || person.stage === "meeting") && (conversation?.lastFrom ?? "them") === "them";
    const lastAt = person.lastContactedAt ?? last?.sentAt ?? null;
    const daysSinceLast = lastAt ? Math.floor((now.getTime() - lastAt.getTime()) / DAY) : null;
    const dueFollowUpDraft = Boolean(onToday && (onToday.step ?? 0) >= 1);
    const quietActive =
      person.stage === "active" && daysSinceLast !== null && daysSinceLast >= 3 && (!next || !person.nextStepAt || person.nextStepAt <= now);
    const quietWaitingReply = person.stage === "replied" && !owesAnswer && daysSinceLast !== null && daysSinceLast >= 3;
    const needsFollowUp = dueFollowUpDraft || quietActive || quietWaitingReply;
    const followUpReason = dueFollowUpDraft
      ? "Follow-up draft ready"
      : quietActive
        ? `No reply · ${daysSinceLast}d`
        : quietWaitingReply
          ? `Waiting on them · ${daysSinceLast}d`
          : null;
    const state: PipelineState =
      person.stage === "replied" || person.stage === "meeting"
        ? (person.stage === "replied" && owesAnswer) || onToday
          ? "needs-you"
          : "replied"
        : person.stage === "closed" || person.stage === "new"
          ? "closed"
          : onToday
            ? "needs-you"
            : !sent.length && !sending
              ? "waiting"
              : "in-sequence";
    // What the row says, in the owner's words.
    const intent = conversation?.intent && conversation.intent !== "other" ? REPLY_INTENT_LABELS[conversation.intent] : null;
    const status =
      person.stage === "replied"
        ? owesAnswer
          ? `Needs your reply${intent ? ` · ${intent}` : ""}`
          : "Waiting on them"
        : person.stage === "meeting"
          ? "Meeting"
          : person.stage === "closed"
            ? person.closedReason === "no_reply"
              ? "No reply"
              : person.closedReason === "owner"
                ? "Stopped"
                : person.closedReason === "unsubscribed"
                  ? "Unsubscribed"
                  : "Closed"
            : person.stage === "new"
              ? "Stopped"
              : onToday
                ? onToday.status === "failed"
                  ? "Send failed: retry on Today"
                  : "Draft on Today"
                : sending
                  ? "Sending on LinkedIn"
                  : !sent.length && campaign?.id && !campaign.active
                    ? "Waits for launch"
                    : sent.length
                      ? `${sent.length} sent`
                      : "Being drafted";
    return {
      person,
      slackUrl: readSlackUrl(person.metadata),
      company: company?.id ? company : null,
      campaign: campaign?.id ? { id: campaign.id, name: campaign.name, steps: campaign.steps.length, active: campaign.active } : null,
      project: project?.id ? project : null,
      state,
      status,
      needsFollowUp,
      followUpReason,
      hasDraftOnToday: Boolean(onToday),
      sent: sent.length,
      last: last ? { channel: last.channel, at: last.sentAt } : null,
      next: next && person.stage === "active" && state !== "needs-you" ? { channel: next.channel, at: person.nextStepAt } : null,
    };
  });

  const counts = Object.fromEntries(PIPELINE_STATES.map((state) => [state, items.filter((item) => item.state === state).length])) as Record<
    PipelineState,
    number
  >;
  // Per project: how far its outreach has got.
  const projectNames = [...new Set(items.map((item) => item.project?.name ?? "No campaign"))];
  const byProject = projectNames.map((name) => {
    const mine = items.filter((item) => (item.project?.name ?? "No campaign") === name);
    return {
      name,
      enrolled: mine.length,
      contacted: mine.filter((item) => item.sent > 0).length,
      replied: mine.filter((item) => item.person.stage === "replied" || item.person.stage === "meeting" || item.person.repliedAt).length,
      meetings: mine.filter((item) => item.person.stage === "meeting").length,
    };
  });
  return { items, counts, byProject };
}

export type PipelineData = Awaited<ReturnType<typeof loadPipeline>>;

export async function loadCampaigns(projectId: string | null = null) {
  await ensureDefaults();
  const database = getDatabase();
  const rows = await database
    .select({ campaign: campaigns, project: projects.name })
    .from(campaigns)
    .leftJoin(projects, eq(projects.id, campaigns.projectId))
    .where(projectId ? eq(campaigns.projectId, projectId) : undefined)
    .orderBy(desc(campaigns.active), asc(campaigns.createdAt));
  const stats = await database
    .select({
      campaignId: people.campaignId,
      enrolled: sql<number>`count(*)::int`,
      active: sql<number>`count(*) filter (where ${people.stage} = 'active')::int`,
      replied: sql<number>`count(*) filter (where ${people.stage} in ('replied', 'meeting'))::int`,
    })
    .from(people)
    .groupBy(people.campaignId);
  const sent = await database
    .select({ campaignId: messages.campaignId, sent: sql<number>`count(*)::int` })
    .from(messages)
    .where(and(eq(messages.direction, "out"), eq(messages.status, "sent")))
    .groupBy(messages.campaignId);
  return rows.map(({ campaign, project }) => {
    const stat = stats.find((s) => s.campaignId === campaign.id);
    return {
      ...campaign,
      project,
      enrolled: stat?.enrolled ?? 0,
      inSequence: stat?.active ?? 0,
      replied: stat?.replied ?? 0,
      sent: sent.find((s) => s.campaignId === campaign.id)?.sent ?? 0,
    };
  });
}

export type CampaignRow = Awaited<ReturnType<typeof loadCampaigns>>[number];

// Every campaign Enroll can pick. One that isn't launched holds who is
// enrolled without drafting anything, so it is listed (and labelled) too.
// With every project in view, each is labelled with its project.
export async function loadCampaignOptions(projectId: string | null = null) {
  await ensureDefaults();
  const rows = await getDatabase()
    .select({ id: campaigns.id, name: campaigns.name, active: campaigns.active, project: projects.name })
    .from(campaigns)
    .leftJoin(projects, eq(projects.id, campaigns.projectId))
    .where(projectId ? eq(campaigns.projectId, projectId) : undefined)
    .orderBy(desc(campaigns.active), asc(campaigns.createdAt));
  const label = (row: (typeof rows)[number]) => `${!projectId && row.project ? `${row.project} · ` : ""}${row.name}`;
  return rows.map((row) => ({ id: row.id, name: row.active ? label(row) : `${label(row)} (not launched)` }));
}

// ── Categories ─────────────────────────────────────────────────────────────────

// Per project and persona (null = no persona): companies filed there and how
// far along they are.
async function categoryStats() {
  const staff = (stages: string) => sql.raw(`exists (select 1 from people p where p.company_id = "fits"."company_id"${stages})`);
  const rows = await getDatabase()
    .select({
      projectId: fits.projectId,
      categoryId: fits.categoryId,
      companies: sql<number>`count(*)::int`,
      researched: sql<number>`count(${fits.researchedAt})::int`,
      goodFit: sql<number>`(count(*) filter (where ${fits.score} >= 60))::int`,
      withPeople: sql<number>`(count(*) filter (where ${staff("")}))::int`,
      contacted: sql<number>`(count(*) filter (where ${staff(" and p.stage <> 'new'")}))::int`,
      replied: sql<number>`(count(*) filter (where ${staff(" and p.stage in ('replied', 'meeting')")}))::int`,
    })
    .from(fits)
    .where(sql`${fits.status} <> 'archived'`)
    .groupBy(fits.projectId, fits.categoryId);
  const empty = { companies: 0, researched: 0, goodFit: 0, withPeople: 0, contacted: 0, replied: 0 };
  return {
    of: (projectId: string | null, categoryId: string | null) => {
      const row = rows.find((stat) => stat.projectId === projectId && stat.categoryId === categoryId);
      return row
        ? { companies: row.companies, researched: row.researched, goodFit: row.goodFit, withPeople: row.withPeople, contacted: row.contacted, replied: row.replied }
        : empty;
    },
  };
}

// A project's categories with their counts and when each was last sourced.
async function loadCategories(projectId: string) {
  const rows = await getDatabase()
    .select({ category: categories, campaign: { id: campaigns.id, name: campaigns.name } })
    .from(categories)
    .leftJoin(campaigns, eq(campaigns.id, categories.campaignId))
    .where(eq(categories.projectId, projectId))
    .orderBy(desc(categories.active), asc(categories.createdAt));
  const [stats, runtime] = await Promise.all([categoryStats(), loadRuntimeState()]);
  return {
    rows: rows.map(({ category, campaign }) => ({
      ...category,
      campaign: campaign?.id ? campaign : null,
      sourcedAt: runtime.sourcedAt?.[category.id] ?? null,
      stats: stats.of(projectId, category.id),
    })),
    unassigned: stats.of(projectId, null),
  };
}

export type CategoryRow = Awaited<ReturnType<typeof loadCategories>>["rows"][number];

const sumStats = (rows: { stats: ReturnType<Awaited<ReturnType<typeof categoryStats>>["of"]> }[]) =>
  rows.reduce(
    (sum, { stats }) => ({
      companies: sum.companies + stats.companies,
      researched: sum.researched + stats.researched,
      goodFit: sum.goodFit + stats.goodFit,
      withPeople: sum.withPeople + stats.withPeople,
      contacted: sum.contacted + stats.contacted,
      replied: sum.replied + stats.replied,
    }),
    { companies: 0, researched: 0, goodFit: 0, withPeople: 0, contacted: 0, replied: 0 },
  );

// ── Projects ─────────────────────────────────────────────────────────────────
// A project is a product being sold; it holds categories of prospects and
// campaigns.

export async function loadProjects() {
  await ensureDefaults();
  const rows = await getDatabase().select().from(projects).orderBy(asc(projects.createdAt));
  return Promise.all(
    rows.map(async (project) => {
      const { rows: projectCategories } = await loadCategories(project.id);
      return { ...project, categories: projectCategories.length, stats: sumStats(projectCategories) };
    }),
  );
}

export type ProjectRow = Awaited<ReturnType<typeof loadProjects>>[number];

export interface PulseEvent {
  id: string;
  kind: "reply" | "draft" | "sent" | "failed";
  projectId: string | null;
  projectName: string;
  personId: string;
  personName: string;
  companyName: string | null;
  channel: Channel;
  subject: string | null;
  preview: string;
  at: Date;
}

export async function loadProjectsPulse() {
  await ensureDefaults();
  const database = getDatabase();
  const now = new Date();
  const oneDayAgo = new Date(now.getTime() - DAY);
  const sevenDaysAgo = new Date(now.getTime() - 7 * DAY);

  const [projectRows, allCampaigns, allPeople, recentMsgs] = await Promise.all([
    loadProjects(),
    database.select().from(campaigns),
    database
      .select({
        id: people.id,
        name: people.name,
        stage: people.stage,
        campaignId: people.campaignId,
        nextStepAt: people.nextStepAt,
        lastContactedAt: people.lastContactedAt,
        repliedAt: people.repliedAt,
        companyName: companies.name,
      })
      .from(people)
      .leftJoin(companies, eq(companies.id, people.companyId)),
    database
      .select({
        id: messages.id,
        personId: messages.personId,
        campaignId: messages.campaignId,
        step: messages.step,
        channel: messages.channel,
        direction: messages.direction,
        status: messages.status,
        subject: messages.subject,
        body: messages.body,
        dueAt: messages.dueAt,
        sentAt: messages.sentAt,
        createdAt: messages.createdAt,
        personName: people.name,
        companyName: companies.name,
      })
      .from(messages)
      .innerJoin(people, eq(people.id, messages.personId))
      .leftJoin(companies, eq(companies.id, people.companyId))
      .orderBy(desc(sql`coalesce(${messages.sentAt}, ${messages.createdAt})`))
      .limit(500),
  ]);

  const projectNameById = new Map(projectRows.map((p) => [p.id, p.name]));
  const campaignProject = new Map(allCampaigns.map((c) => [c.id, c.projectId]));

  // Track latest message direction per person to identify unanswered replies.
  const latestDirectionByPerson = new Map<string, "in" | "out">();
  for (const m of recentMsgs) {
    if (m.status === "draft" || m.status === "skipped") continue;
    if (!latestDirectionByPerson.has(m.personId)) {
      latestDirectionByPerson.set(m.personId, m.direction);
    }
  }

  const perProject = projectRows.map((project) => {
    const projCampaignIds = new Set(allCampaigns.filter((c) => c.projectId === project.id).map((c) => c.id));
    const activeCampaigns = allCampaigns.filter((c) => c.projectId === project.id && c.active).length;
    const totalCampaigns = projCampaignIds.size;

    const projPeople = allPeople.filter((p) => p.campaignId !== null && projCampaignIds.has(p.campaignId));
    const enrolled = projPeople.filter((p) => p.stage === "active").length;
    const repliedPeople = projPeople.filter((p) => p.stage === "replied");
    const unansweredReplies = repliedPeople.filter((p) => latestDirectionByPerson.get(p.id) !== "out").length;
    const replied7d = repliedPeople.filter((p) => p.repliedAt !== null && p.repliedAt >= sevenDaysAgo).length;
    let drafts = 0;
    let failed = 0;
    let sent24h = 0;
    let sent7d = 0;
    let lastActivityAt: Date | null = null;
    const draftPersonIds = new Set<string>();
    const followUpDraftPersonIds = new Set<string>();
    const latest = (current: Date | null, next: Date | null): Date | null =>
      next === null ? current : current === null || next > current ? next : current;

    for (const p of projPeople) {
      lastActivityAt = latest(lastActivityAt, p.lastContactedAt);
      lastActivityAt = latest(lastActivityAt, p.repliedAt);
    }

    for (const m of recentMsgs) {
      if (m.campaignId === null || !projCampaignIds.has(m.campaignId)) continue;
      if (m.direction === "out" && m.status === "draft" && (m.dueAt === null || m.dueAt <= now)) {
        drafts += 1;
        draftPersonIds.add(m.personId);
        if ((m.step ?? 0) >= 1) followUpDraftPersonIds.add(m.personId);
        lastActivityAt = latest(lastActivityAt, m.createdAt);
      } else if (m.direction === "out" && m.status === "failed") {
        failed += 1;
        draftPersonIds.add(m.personId);
        lastActivityAt = latest(lastActivityAt, m.createdAt);
      } else if (m.direction === "out" && m.status === "sent") {
        const at = m.sentAt ?? m.createdAt;
        if (at >= oneDayAgo) sent24h += 1;
        if (at >= sevenDaysAgo) sent7d += 1;
        lastActivityAt = latest(lastActivityAt, at);
      } else if (m.direction === "in") {
        lastActivityAt = latest(lastActivityAt, m.sentAt ?? m.createdAt);
      }
    }

    let followUps = 0;
    let undraftedFollowUps = 0;
    for (const p of projPeople) {
      const hasFollowUpDraft = followUpDraftPersonIds.has(p.id);
      const quiet3d = Boolean(p.lastContactedAt && now.getTime() - p.lastContactedAt.getTime() >= 3 * DAY);
      const quietActive = quiet3d && p.stage === "active" && (!p.nextStepAt || p.nextStepAt <= now);
      const quietWaiting = quiet3d && p.stage === "replied" && latestDirectionByPerson.get(p.id) === "out";
      if (hasFollowUpDraft || quietActive || quietWaiting) {
        followUps += 1;
        if (!draftPersonIds.has(p.id)) undraftedFollowUps += 1;
      }
    }

    const needsYou = drafts + unansweredReplies + failed + undraftedFollowUps;
    const status: "needs_you" | "active" | "quiet" =
      needsYou > 0 ? "needs_you" : lastActivityAt !== null && lastActivityAt >= sevenDaysAgo ? "active" : "quiet";

    return {
      ...project,
      pulse: {
        activeCampaigns,
        totalCampaigns,
        enrolled,
        drafts,
        unansweredReplies,
        followUps,
        failed,
        needsYou,
        sent24h,
        sent7d,
        replied7d,
        replyRate: project.stats.contacted > 0 ? Math.round((project.stats.replied / project.stats.contacted) * 100) : null,
        lastActivityAt,
        status,
      },
    };
  });

  const recentEvents: PulseEvent[] = [];
  for (const m of recentMsgs) {
    if (recentEvents.length >= 18) break;
    if (m.status === "skipped" || m.status === "sending") continue;
    const kind: PulseEvent["kind"] | null =
      m.direction === "in"
        ? "reply"
        : m.status === "draft" && (m.dueAt === null || m.dueAt <= now)
          ? "draft"
          : m.status === "failed"
            ? "failed"
            : m.status === "sent"
              ? "sent"
              : null;
    if (kind === null) continue;
    const projectId = m.campaignId ? (campaignProject.get(m.campaignId) ?? null) : null;
    recentEvents.push({
      id: m.id,
      kind,
      projectId,
      projectName: projectId ? (projectNameById.get(projectId) ?? "Project") : "General",
      personId: m.personId,
      personName: m.personName,
      companyName: m.companyName,
      channel: m.channel,
      subject: m.subject,
      preview: m.body.replace(/\s+/g, " ").trim().slice(0, 140),
      at: m.sentAt ?? m.createdAt,
    });
  }

  const summary = {
    projects: perProject.length,
    needsYou: perProject.reduce((s, p) => s + p.pulse.needsYou, 0),
    drafts: perProject.reduce((s, p) => s + p.pulse.drafts, 0),
    unansweredReplies: perProject.reduce((s, p) => s + p.pulse.unansweredReplies, 0),
    followUps: perProject.reduce((s, p) => s + p.pulse.followUps, 0),
    sent7d: perProject.reduce((s, p) => s + p.pulse.sent7d, 0),
    replied7d: perProject.reduce((s, p) => s + p.pulse.replied7d, 0),
    activeCampaigns: perProject.reduce((s, p) => s + p.pulse.activeCampaigns, 0),
    companies: perProject.reduce((s, p) => s + p.stats.companies, 0),
  };

  return { projects: perProject, recentEvents, summary };
}

export type PulseData = Awaited<ReturnType<typeof loadProjectsPulse>>;
export type PulseProjectRow = PulseData["projects"][number];

export async function loadProject(id: string) {
  await ensureDefaults();
  const [project] = await getDatabase().select().from(projects).where(eq(projects.id, id)).limit(1);
  if (!project) return null;
  const [projectCategories, projectCampaigns] = await Promise.all([loadCategories(id), loadCampaigns()]);
  return {
    project,
    categories: projectCategories.rows,
    stats: sumStats(projectCategories.rows),
    unassigned: projectCategories.unassigned,
    campaigns: projectCampaigns.filter((campaign) => campaign.projectId === id),
  };
}

export type ProjectData = NonNullable<Awaited<ReturnType<typeof loadProject>>>;

export async function loadCategory(id: string) {
  const [row] = await getDatabase()
    .select({ category: categories, campaign: { id: campaigns.id, name: campaigns.name }, project: { id: projects.id, name: projects.name } })
    .from(categories)
    .leftJoin(campaigns, eq(campaigns.id, categories.campaignId))
    .leftJoin(projects, eq(projects.id, categories.projectId))
    .where(eq(categories.id, id))
    .limit(1);
  if (!row) return null;
  const [stats, runtime] = await Promise.all([categoryStats(), loadRuntimeState()]);
  return {
    ...row.category,
    campaign: row.campaign?.id ? row.campaign : null,
    project: row.project?.id ? row.project : null,
    sourcedAt: runtime.sourcedAt?.[id] ?? null,
    stats: stats.of(row.category.projectId, id),
  };
}

export type CategoryData = NonNullable<Awaited<ReturnType<typeof loadCategory>>>;

// Personas to file companies under: the project in view's, or every
// project's (labelled with the project) when all are in view.
export async function loadCategoryOptions(projectId: string | null = null) {
  await ensureDefaults();
  const rows = await getDatabase()
    .select({ id: categories.id, name: categories.name, projectId: categories.projectId, project: projects.name })
    .from(categories)
    .leftJoin(projects, eq(projects.id, categories.projectId))
    .where(projectId ? eq(categories.projectId, projectId) : undefined)
    .orderBy(asc(projects.createdAt), desc(categories.active), asc(categories.createdAt));
  return rows.map((row) => ({ ...row, label: !projectId && row.project ? `${row.project} · ${row.name}` : row.name }));
}

export async function loadSettingsData() {
  const [settings, connections, runtime, github, apollo, exa, linkedin] = await Promise.all([
    loadSettings(),
    listConnections(),
    loadRuntimeState(),
    loadApiKey("github"),
    loadApiKey("apollo"),
    loadApiKey("exa"),
    linkedinWorkerState(),
  ]);
  return {
    settings,
    runtime,
    gmail: connections.gmail ? { label: connections.gmail.label, lastError: connections.gmail.lastError } : null,
    linkedin,
    keys: {
      github: github ? (connections.github ? "stored" : "env") : null,
      apollo: apollo ? (connections.apollo ? "stored" : "env") : null,
      exa: exa ? (connections.exa ? "stored" : "env") : null,
    },
  } as const;
}

export type SettingsData = Awaited<ReturnType<typeof loadSettingsData>>;

export async function sourceAvailability() {
  const [connections, github, apollo, linkedin] = await Promise.all([
    listConnections(),
    loadApiKey("github"),
    loadApiKey("apollo"),
    linkedinWorkerState(),
  ]);
  return {
    github: Boolean(github),
    apollo: Boolean(apollo),
    linkedin: linkedin.state === "signed_in",
    gmail: Boolean(connections.gmail),
  };
}

// The worker is the source of truth for LinkedIn: it holds the session.
async function linkedinWorkerState(): Promise<
  | { state: "unconfigured" }
  | { state: "unreachable"; error: string }
  | {
      state: "signed_in" | "signed_out";
      expiresAt: string | null;
      verifiedAt: string | null;
      lastCheck: string | null;
      busy: boolean;
      home: { online: boolean; detail: string } | null;
    }
> {
  const config = workerConfig();
  if (!config) return { state: "unconfigured" };
  try {
    const status = await new LinkedinClient(config).status();
    return {
      state: status.linkedin.signedIn ? "signed_in" : "signed_out",
      expiresAt: status.linkedin.expiresAt ?? null,
      verifiedAt: status.linkedin.verifiedAt ?? null,
      lastCheck: status.linkedin.lastCheck ?? null,
      busy: Boolean(status.busy),
      home: status.home ?? null,
    };
  } catch (error) {
    return { state: "unreachable", error: error instanceof Error ? error.message : "unreachable" };
  }
}
