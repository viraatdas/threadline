import "server-only";

import { createHash } from "node:crypto";

import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import { z } from "zod";

import { classifyReply, draftReply, draftStep, findPeopleOnWeb, researchCompany, searchWeb, type DraftCrm } from "@/lib/ai";
import { getDatabase } from "@/lib/db/client";
import {
  campaigns,
  categories,
  companies,
  fits,
  messages,
  people,
  projects,
  signals,
  type Campaign,
  type Company,
  type Message,
  type Person,
} from "@/lib/db/schema";
import {
  CHANNEL_LABELS,
  describeFunding,
  describeInTouch,
  LINKEDIN_CHANNELS,
  readConversation,
  readInTouch,
  readReplyTarget,
  readSlackUrl,
  type Channel,
  type Conversation,
  type DraftSource,
  type ReplyTarget,
  type InTouch,
  type Product,
} from "@/lib/domain";
import { companiesShortOfPeople, fileCompanies, FIT_FOR_PEOPLE, fitView, loadFits, pickFit } from "@/lib/fits";
import { GmailClient } from "@/lib/gmail";
import { ingest, upsertPerson } from "@/lib/ingest";
import {
  activityUrl,
  conversationsFromInbox,
  LinkedinClient,
  LinkedinError,
  normalizeLinkedinUrl,
  parseLinkedinTime,
  peopleFromSearch,
  postsFromActivity,
  postStrength,
  repliesFromInbox,
  workerConfig,
} from "@/lib/linkedin";
import { apolloCompanyFacts, apolloFindPeople, apolloRevealEmail } from "@/lib/sources/apollo";
import { domainAcceptsMail, guessEmail } from "@/lib/sources/email-guess";
import { exaFindCompanies, exaFindPeople } from "@/lib/sources/exa";
import { checkOrgForMacCi } from "@/lib/sources/github";
import type { FoundPerson } from "@/lib/sources/types";
import { fetchWebsite } from "@/lib/sources/website";
import { fetchYcCompany, searchYcDirectory } from "@/lib/sources/yc";
import { rankInputFor, rankPerson, STAKEHOLDER_LABELS, stakeholderOf, unreachableOn } from "@/lib/rank";
import { loadProducts } from "@/lib/seed";
import {
  loadApiKey,
  loadRuntimeState,
  loadSettings,
  recordConnectionError,
  saveRuntimeState,
} from "@/lib/store";

const DAY = 24 * 60 * 60 * 1000;
// After the last step, wait this long for a reply before closing as no_reply.
const FINAL_GRACE_DAYS = 7;
const CLOSED_FOR_OUTREACH = ["replied", "meeting", "closed"] as const;

const isLinkedin = (channel: Channel) => (LINKEDIN_CHANNELS as readonly Channel[]).includes(channel);

async function mapLimit<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (cursor < items.length) {
        const index = cursor++;
        results[index] = await run(items[index]!);
      }
    }),
  );
  return results;
}

// ── Research ────────────────────────────────────────────────────────────────

// Research reads a company against each project it's filed in (or only the
// one asked for), so the same company can be a strong fit for one product and
// a poor one for another. What it fetches along the way (website, GitHub
// workflows) is shared.
export async function researchCompanyById(companyId: string, projectId?: string | null) {
  const database = getDatabase();
  const [company] = await database.select().from(companies).where(eq(companies.id, companyId)).limit(1);
  if (!company) throw new Error("Company not found.");

  const website = company.website ? await fetchWebsite(company.website).catch(() => null) : null;
  const githubLogin = company.githubLogin ?? githubLoginFrom(website?.links.github);
  const githubToken = githubLogin ? await loadApiKey("github") : null;
  if (githubLogin && githubToken) {
    const found = await checkOrgForMacCi({ token: githubToken, login: githubLogin }).catch(() => []);
    if (found.length) {
      await ingest({
        source: "github",
        warnings: [],
        companies: [{ name: company.name, githubLogin, ...(company.domain ? { domain: company.domain } : {}), signals: found, people: [] }],
      });
    }
  }
  if (website?.mentions.length) {
    await database
      .insert(signals)
      .values({
        companyId,
        kind: "website",
        title: `Website mentions ${website.mentions.slice(0, 5).join(", ")}`,
        url: website.url,
        strength: website.mentions.some((m) => /xcode|testflight|simulator|macos|ios/i.test(m)) ? 2 : 1,
        dedupeKey: `website:${companyId}:${website.mentions.sort().join(",")}`,
      })
      .onConflictDoNothing({ target: signals.dedupeKey });
  }

  const companySignals = await database
    .select()
    .from(signals)
    .where(eq(signals.companyId, companyId))
    .orderBy(desc(signals.strength), desc(signals.observedAt))
    .limit(12);
  let targets = projectId ? [projectId] : (((await loadFits([companyId])).get(companyId) ?? []).map((fit) => fit.projectId));
  if (!targets.length) {
    const [first] = await database.select({ id: projects.id }).from(projects).orderBy(asc(projects.createdAt)).limit(1);
    if (!first) throw new Error("Add a project first: research reads companies against a project's pitch.");
    targets = [first.id];
  }
  const productOf = await loadProducts();
  let research: Awaited<ReturnType<typeof researchCompany>> | undefined;
  for (const target of targets) {
    research = await researchCompany({ product: productOf(target), company, signals: companySignals, website });
    await fileCompanies([companyId], target);
    await database
      .update(fits)
      .set({
        score: research.score,
        fitSummary: research.fitSummary,
        hook: research.hook || null,
        targetTitles: research.targetTitles,
        researchedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(fits.companyId, companyId), eq(fits.projectId, target)));
  }
  await database
    .update(companies)
    .set({
      githubLogin: company.githubLogin ?? githubLogin ?? null,
      linkedinUrl: company.linkedinUrl ?? website?.links.linkedin ?? null,
      metadata: sql`${companies.metadata} || ${JSON.stringify({
        website: website
          ? { title: website.title ?? null, description: website.description ?? null, mentions: website.mentions, emails: website.emails }
          : null,
      })}::jsonb`,
      updatedAt: new Date(),
    })
    .where(eq(companies.id, companyId));
  return research;
}

function githubLoginFrom(url: string | undefined) {
  const match = url?.match(/github\.com\/([A-Za-z0-9-]+)/i);
  return match?.[1]?.toLowerCase();
}

// ── People ──────────────────────────────────────────────────────────────────

export async function findPeopleForCompany(companyId: string, options: { linkedin?: boolean } = {}) {
  const database = getDatabase();
  const [company] = await database.select().from(companies).where(eq(companies.id, companyId)).limit(1);
  if (!company) throw new Error("Company not found.");
  const found: FoundPerson[] = [];
  const notes: string[] = [];

  if (company.ycSlug) {
    const yc = await fetchYcCompany({ slug: company.ycSlug }).catch(() => null);
    if (yc) {
      found.push(...yc.people);
      await ingest({ source: "yc", warnings: [], companies: [{ ...yc, people: [] }] });
    }
  }
  // The key stakeholders for every project it's filed in: each persona's
  // titles first, then those research named.
  const companyFits = (await loadFits([company.id])).get(company.id) ?? [];
  const titles = [
    ...new Set([...companyFits.flatMap((fit) => fit.persona?.targetTitles ?? []), ...companyFits.flatMap((fit) => fit.targetTitles)]),
  ].slice(0, 12);
  const apolloKey = await loadApiKey("apollo");
  if (apolloKey && company.domain) {
    try {
      found.push(...(await apolloFindPeople({ apiKey: apolloKey, domain: company.domain, limit: 6, ...(titles.length ? { titles } : {}) })));
    } catch (error) {
      notes.push(error instanceof Error ? error.message : "Apollo search failed.");
    }
  }
  // Public profiles of people in those roles whose current job is here: full
  // names, titles and LinkedIn links, without the owner's LinkedIn account.
  const exaKey = await loadApiKey("exa");
  let exaPeople: FoundPerson[] | null = null;
  if (exaKey) {
    try {
      exaPeople = await exaFindPeople({ apiKey: exaKey, company, titles });
      found.push(...exaPeople);
    } catch (error) {
      notes.push(describeError(error));
    }
  }
  // The open web, mostly LinkedIn profiles, when Exa isn't set up or found no one.
  const webPeople = exaPeople?.length
    ? null
    : await findPeopleOnWeb({ company, titles }).catch((error: unknown) => {
        notes.push(`Web search for people: ${describeError(error)}`);
        return null;
      });
  for (const person of webPeople ?? []) {
    found.push({ name: person.name, ...(person.title ? { title: person.title } : {}), ...(person.linkedinUrl ? { linkedinUrl: person.linkedinUrl } : {}) });
  }
  const pendingSearch = typeof company.metadata.linkedinSearchRun === "string" ? company.metadata.linkedinSearchRun : null;
  if ((found.length < 2 || pendingSearch) && options.linkedin !== false) {
    const linkedin = await LinkedinClient.load();
    if (linkedin) {
      try {
        // A search takes a minute or two in the browser. If it isn't done in
        // time, its run id waits on the company for the next "Find people".
        const workflowId = pendingSearch ?? (await linkedin.startSearchPeople({ company: company.name, limit: 15 }));
        const state = await linkedin.waitFor(workflowId, 100_000);
        const stillRunning = state.status === "pending" || state.status === "running";
        await database
          .update(companies)
          .set({
            metadata: stillRunning
              ? { ...company.metadata, linkedinSearchRun: workflowId }
              : Object.fromEntries(Object.entries(company.metadata).filter(([key]) => key !== "linkedinSearchRun")),
            updatedAt: new Date(),
          })
          .where(eq(companies.id, company.id));
        if (state.status === "completed") found.push(...peopleFromSearch(state.data));
        else if (state.status === "failed") notes.push(`LinkedIn search: ${state.message}`);
        else notes.push("LinkedIn search is still running in the browser. Click Find people again in a minute to collect it.");
      } catch (error) {
        notes.push(error instanceof Error ? error.message : "LinkedIn search failed.");
      }
    }
  }
  if (!found.length && !notes.length) {
    notes.push("No people found. Connect LinkedIn or add an Apollo key in Settings, or add someone by hand.");
  }
  const searchedAt = new Date().toISOString();
  await database
    .update(companies)
    .set({
      metadata: sql`${companies.metadata} || ${JSON.stringify({
        peopleSearchedAt: searchedAt,
        ...(webPeople ? { webPeopleSearchedAt: searchedAt } : {}),
        ...(exaPeople ? { exaPeopleSearchedAt: searchedAt } : {}),
      })}::jsonb`,
    })
    .where(eq(companies.id, company.id));

  const everyone = dedupePeople(found);
  await completeFirstNames(company.id, everyone);
  const acceptsMail = company.domain ? await domainAcceptsMail(company.domain) : false;
  let added = 0;
  for (const person of everyone) {
    let email = person.email;
    let emailStatus = person.emailStatus;
    // Only a full name at a company known to be small is worth guessing
    // from: Apollo's search gives first names only (its lookup by id finds
    // the real address), LinkedIn shows some as "Jeff C.", and first@ at a
    // large company (or one whose size nobody knows) reaches the wrong person.
    const small = company.teamSize !== null && company.teamSize <= 50;
    if (!email && company.domain && acceptsMail && small && !person.apolloId && fullName(person.name)) {
      const guessed = guessEmail(person.name, company.domain);
      if (guessed) {
        email = guessed;
        emailStatus = "guessed";
      }
    }
    if (await upsertPerson(companyId, { ...person, ...(email ? { email, emailStatus } : {}) }, "find-people")) {
      added += 1;
    }
  }
  return { found: found.length, added, notes };
}

// A first and last name, not "Jeff" or "Jeff C.".
const fullName = (name: string) => {
  const parts = name.trim().split(/\s+/);
  return parts.length >= 2 && parts.at(-1)!.replace(/\./g, "").length >= 2;
};

function dedupePeople(found: FoundPerson[]) {
  const seen = new Map<string, FoundPerson>();
  for (const person of found) {
    const key = person.linkedinUrl ? normalizeLinkedinUrl(person.linkedinUrl) : person.name.toLowerCase();
    seen.set(key, { ...seen.get(key), ...person });
  }
  // Apollo's search hides last names: its "Jane" is the "Jane Doe" another
  // source found in the same kind of role, when she is the only one.
  const people = [...seen.values()];
  const firstNameOnly = people.filter((person) => !/\s/.test(person.name.trim()));
  const merged = new Set<FoundPerson>();
  for (const short of firstNameOnly) {
    const full = fullNameFor(short, people);
    if (!full) continue;
    Object.assign(full, { ...short, ...full, title: full.title ?? short.title });
    merged.add(short);
  }
  return people.filter((person) => !merged.has(person));
}

function fullNameFor<T extends { name: string; title?: string | null | undefined }>(short: { name: string; title?: string | null | undefined }, candidates: T[]) {
  const first = short.name.trim().toLowerCase();
  const role = stakeholderOf(short.title);
  const matches = candidates.filter(
    (person) =>
      /\s/.test(person.name.trim()) &&
      person.name.trim().toLowerCase().split(/\s+/)[0] === first &&
      (!short.title || !person.title || (role !== "other" && role !== "unknown" && stakeholderOf(person.title) === role)),
  );
  return matches.length === 1 ? matches[0] : undefined;
}

// Someone on file by first name only (an Apollo search result) becomes the
// full name a search just found for them, and Apollo's "Jane" is the "Jane
// Doe" already on file, so each stays one person.
async function completeFirstNames(companyId: string, found: FoundPerson[]) {
  const database = getDatabase();
  const onFile = await database.select({ id: people.id, name: people.name, title: people.title }).from(people).where(eq(people.companyId, companyId));
  for (const short of found.filter((person) => !/\s/.test(person.name.trim()))) {
    const full = fullNameFor(short, onFile);
    if (full) short.name = full.name;
  }
  const names = new Set(onFile.map((person) => person.name.trim().toLowerCase()));
  for (const short of onFile.filter((person) => !/\s/.test(person.name.trim()))) {
    const full = fullNameFor(short, found);
    if (!full || names.has(full.name.trim().toLowerCase())) continue;
    names.add(full.name.trim().toLowerCase());
    await database.update(people).set({ name: full.name, updatedAt: new Date() }).where(eq(people.id, short.id));
  }
}

// A campaign's "Find people": the good-fit companies its candidates come
// from (its personas', or its whole project's) with nobody its first step can
// reach who decides or champions, best fit first, searched a few at a time
// until the deadline. For an email-first campaign it then looks up verified
// emails (Apollo, a credit each) for the deciders and champions at good fits
// still short of someone to email. Only adds people to the CRM: never enrolls
// or contacts anyone.
const CAMPAIGN_SEARCH_MAX = 12;
const CAMPAIGN_EMAIL_LOOKUPS = 5;

export async function findPeopleForCampaign(campaignId: string, deadline: number) {
  const database = getDatabase();
  const [campaign] = await database.select().from(campaigns).where(eq(campaigns.id, campaignId)).limit(1);
  if (!campaign) throw new Error("Campaign not found.");
  const sourcing = await database.select({ id: categories.id }).from(categories).where(eq(categories.campaignId, campaignId));
  const channel = campaign.steps[0]?.channel;
  const scope = { projectId: campaign.projectId, categoryIds: sourcing.map((category) => category.id), channel };
  const start = await companiesShortOfPeople(scope);
  const queue = start.searchable.slice(0, CAMPAIGN_SEARCH_MAX);
  const reachable = async () => {
    if (!start.short.length || !channel) return 0;
    const staff = await database.select().from(people).where(and(inArray(people.companyId, start.short), ne(people.stage, "closed")));
    return staff.filter((person) => !unreachableOn(person, channel)).length;
  };
  const before = await reachable();
  const problems: string[] = [];
  let searched = 0;
  let added = 0;
  // Three at a time: each is a YC page, an Apollo search and a web search.
  for (let at = 0; at < queue.length && Date.now() < deadline; at += 3) {
    const results = await Promise.all(
      queue.slice(at, at + 3).map((id) => findPeopleForCompany(id, { linkedin: false }).catch((error: unknown) => ({ added: 0, notes: [describeError(error)] }))),
    );
    for (const result of results) {
      searched += 1;
      added += result.added;
      problems.push(...result.notes.filter((note) => !note.startsWith("No people found")));
    }
  }

  // Every good fit still short of someone to email, searched now or before.
  const after = await companiesShortOfPeople(scope);
  let emails = 0;
  if (channel === "email" && (await loadApiKey("apollo"))) {
    const short = after.short;
    const lacking = short.length
      ? await database
          .select()
          .from(people)
          .where(
            and(
              inArray(people.companyId, short),
              eq(people.stage, "new"),
              or(isNull(people.email), eq(people.emailStatus, "guessed")),
              sql`${people.metadata}->>'apolloCheckedAt' is null`,
              sql`coalesce(${people.metadata}->>'apolloHasEmail', 'true') <> 'false'`,
            ),
          )
      : [];
    const fitOrder = (companyId: string | null) => short.indexOf(companyId ?? "");
    const worth = lacking
      .filter((person) => ["decider", "champion"].includes(stakeholderOf(person.title)))
      .sort((a, b) => fitOrder(a.companyId) - fitOrder(b.companyId));
    for (const person of worth.slice(0, CAMPAIGN_EMAIL_LOOKUPS)) {
      if (Date.now() >= deadline) break;
      try {
        if (await revealEmail(person.id)) emails += 1;
      } catch (error) {
        problems.push(`Apollo email lookup: ${describeError(error)}`);
        break;
      }
    }
  }
  return { searched, added, reachable: (await reachable()) - before, emails, left: after.searchable.length, problems: [...new Set(problems)].slice(0, 3) };
}

export async function revealEmail(personId: string) {
  const database = getDatabase();
  const [row] = await database
    .select({ person: people, domain: companies.domain })
    .from(people)
    .leftJoin(companies, eq(companies.id, people.companyId))
    .where(eq(people.id, personId))
    .limit(1);
  if (!row) throw new Error("Person not found.");
  const apiKey = await loadApiKey("apollo");
  if (!apiKey) throw new Error("Add an Apollo API key in Settings to look up verified emails.");
  const { person, domain } = row;
  let apolloId = typeof person.metadata.apolloId === "string" ? person.metadata.apolloId : undefined;
  // Someone on file by first name only (an Apollo search result from before ids
  // were kept): find their id at the company, since a name lookup can't match.
  if (!apolloId && domain && !/\s/.test(person.name.trim())) {
    const candidates = await apolloFindPeople({ apiKey, domain, limit: 25 });
    const same = candidates.filter((found) => found.name.toLowerCase() === person.name.trim().toLowerCase());
    apolloId = (same.find((found) => found.title === person.title) ?? (same.length === 1 ? same[0] : undefined))?.apolloId;
  }
  const found = await apolloRevealEmail({
    apiKey,
    name: person.name,
    apolloId,
    ...(domain ? { domain } : {}),
    ...(person.linkedinUrl ? { linkedinUrl: person.linkedinUrl } : {}),
  });
  // Another record already holding the address or profile is the same person
  // twice; leave it there rather than collide.
  const free = async (column: typeof people.email | typeof people.linkedinUrl, value: string | undefined) => {
    if (!value) return false;
    const [taken] = await database.select({ id: people.id }).from(people).where(and(eq(column, value), ne(people.id, personId))).limit(1);
    return !taken;
  };
  const email = found?.email && (await free(people.email, found.email)) ? found.email : null;
  const linkedinUrl = !person.linkedinUrl && found?.linkedinUrl && (await free(people.linkedinUrl, found.linkedinUrl)) ? found.linkedinUrl : null;
  // Apollo's search hid the last name; the lookup has it.
  const fullName = found?.name && !/\s/.test(person.name.trim()) && found.name.toLowerCase().startsWith(person.name.trim().toLowerCase()) ? found.name : null;
  await database
    .update(people)
    .set({
      // Remembered either way, so the hourly fill doesn't pay to ask twice.
      metadata: sql`${people.metadata} || ${JSON.stringify({ apolloCheckedAt: new Date().toISOString(), ...(apolloId ? { apolloId } : {}) })}::jsonb`,
      ...(email ? { email, emailStatus: "found" as const } : {}),
      ...(linkedinUrl ? { linkedinUrl } : {}),
      ...(fullName ? { name: fullName } : {}),
      updatedAt: new Date(),
    })
    .where(eq(people.id, personId));
  return email;
}

// Size and funding from Apollo (one credit). The lookup is the fresher source
// for headcount, so it replaces a YC team size; location and LinkedIn only
// fill gaps. A company Apollo doesn't know is stamped so it isn't paid for twice.
export async function enrichCompany(companyId: string) {
  const database = getDatabase();
  const [company] = await database.select().from(companies).where(eq(companies.id, companyId)).limit(1);
  if (!company) throw new Error("Company not found.");
  if (!company.domain) throw new Error(`${company.name} has no website to look up.`);
  const apiKey = await loadApiKey("apollo");
  if (!apiKey) throw new Error("Add an Apollo API key in Settings to look up company size and funding.");
  const facts = await apolloCompanyFacts({ apiKey, domain: company.domain });
  const now = new Date();
  await database
    .update(companies)
    .set({
      enrichedAt: now,
      updatedAt: now,
      ...(facts
        ? {
            teamSize: facts.employees ?? company.teamSize,
            engineers: facts.engineers ?? null,
            fundingStage: facts.fundingStage ?? null,
            fundingDate: facts.fundingDate ? new Date(facts.fundingDate) : null,
            totalFunding: facts.totalFunding ?? null,
            foundedYear: facts.foundedYear ?? company.foundedYear,
            industry: facts.industry ?? company.industry,
            location: company.location ?? facts.location ?? null,
            linkedinUrl: company.linkedinUrl ?? facts.linkedinUrl ?? null,
          }
        : {}),
      metadata: sql`(${companies.metadata} - 'fundingEvents' - 'revenue' - 'headcountGrowth12m' - 'apolloUnknown') || ${JSON.stringify(
        facts
          ? {
              fundingEvents: facts.fundingEvents,
              ...(facts.revenue ? { revenue: facts.revenue } : {}),
              ...(facts.headcountGrowth12m !== undefined ? { headcountGrowth12m: facts.headcountGrowth12m } : {}),
            }
          : { apolloUnknown: true },
      )}::jsonb`,
    })
    .where(eq(companies.id, companyId));
  return { found: Boolean(facts) };
}

// ── Sequences ───────────────────────────────────────────────────────────────

export async function enroll(personIds: string[], campaignId: string) {
  const database = getDatabase();
  const [campaign] = await database.select().from(campaigns).where(eq(campaigns.id, campaignId)).limit(1);
  if (!campaign) throw new Error("Campaign not found.");
  const eligible = and(
    inArray(people.id, personIds),
    or(inArray(people.stage, ["new", "active"]), and(eq(people.stage, "closed"), eq(people.closedReason, "no_reply"))),
    // Re-enrolling in the same campaign would collide with its own drafts.
    ne(sql`coalesce(${people.campaignId}::text, '')`, campaignId),
  );
  const candidates = await database.select().from(people).where(eligible);
  const { clear, otherProject } = await sortByProject(candidates, campaign.projectId);
  const { ready, heldBack } = await sortByTouch(clear);
  const enrolled = ready.length
    ? await database
        .update(people)
        .set({ campaignId, stage: "active", nextStep: 0, nextStepAt: new Date(), closedReason: null, updatedAt: new Date() })
        .where(and(eligible, inArray(people.id, ready)))
        .returning({ id: people.id })
    : [];
  for (const { id } of enrolled) await skipOpenDrafts(id, "Moved to another campaign");
  // Whoever a project's campaign reaches is that project's prospect too.
  if (campaign.projectId) {
    const companyIds = candidates.flatMap((person) => (person.companyId && ready.includes(person.id) ? [person.companyId] : []));
    await fileCompanies(companyIds, campaign.projectId);
  }
  // Staged people are read too, so their posts are on file by launch.
  if (campaign.steps.some((step) => isLinkedin(step.channel))) await queueActivityReads(enrolled.map((p) => p.id)).catch(() => 0);
  const drafted = await draftDue({ personIds: enrolled.map((p) => p.id) });
  return {
    enrolled: enrolled.length,
    skipped: personIds.length - enrolled.length - heldBack.length - otherProject.length,
    heldBack,
    otherProject,
    ...drafted,
  };
}

const PROJECT_COOLDOWN_DAYS = 30;

// One relationship per person, whichever product is being sold: someone in
// another project's sequence stays there (stop it first), and someone written
// to for another project in the last 30 days waits, unless the owner chose
// "Include anyway" for them.
async function sortByProject(candidates: Person[], projectId: string | null) {
  const campaignIds = [...new Set(candidates.flatMap((person) => (person.campaignId ? [person.campaignId] : [])))];
  const owners = campaignIds.length
    ? await getDatabase()
        .select({ id: campaigns.id, projectId: campaigns.projectId, project: projects.name })
        .from(campaigns)
        .leftJoin(projects, eq(projects.id, campaigns.projectId))
        .where(inArray(campaigns.id, campaignIds))
    : [];
  const clear: Person[] = [];
  const otherProject: string[] = [];
  for (const person of candidates) {
    const owner = owners.find((row) => row.id === person.campaignId);
    const elsewhere = owner?.projectId && projectId && owner.projectId !== projectId;
    const recent = person.lastContactedAt && Date.now() - person.lastContactedAt.getTime() < PROJECT_COOLDOWN_DAYS * DAY;
    if (elsewhere && person.stage === "active") otherProject.push(`${person.name} (in ${owner.project}'s sequence)`);
    else if (elsewhere && recent && person.metadata.inTouchOverride !== true) {
      otherProject.push(`${person.name} (written to for ${owner.project} ${Math.max(1, Math.round((Date.now() - person.lastContactedAt!.getTime()) / DAY))}d ago)`);
    } else clear.push(person);
  }
  return { clear, otherProject };
}

// Launching a campaign that held people without drafting: the "already in
// touch" check runs again first (staging can be days before launch, or done
// where Gmail isn't reachable), anyone now in touch goes back to the pool,
// and the rest get their first drafts on Today.
export async function launchCampaign(campaignId: string) {
  const database = getDatabase();
  const [campaign] = await database.update(campaigns).set({ active: true, updatedAt: new Date() }).where(eq(campaigns.id, campaignId)).returning();
  if (!campaign) throw new Error("Campaign not found.");
  const staged = await database
    .select()
    .from(people)
    .where(and(eq(people.campaignId, campaignId), eq(people.stage, "active"), isNull(people.lastContactedAt)));
  const { ready, heldBack } = await sortByTouch(staged);
  const held = staged.filter((person) => !ready.includes(person.id)).map((person) => person.id);
  if (held.length) {
    await database
      .update(people)
      .set({ stage: "new", campaignId: null, nextStep: 0, nextStepAt: null, updatedAt: new Date() })
      .where(inArray(people.id, held));
  }
  if (campaign.steps.some((step) => isLinkedin(step.channel))) await queueActivityReads(ready).catch(() => 0);
  const drafted = await draftDue({ personIds: ready });
  return { drafted: drafted.drafted, heldBack, waiting: drafted.waiting };
}

// Someone the owner already talks to stays out of a cold sequence unless the
// owner chose "Include anyway". If the check fails, what an earlier check
// found stands; the same check runs again before every send.
async function sortByTouch(candidates: Person[]) {
  const database = getDatabase();
  const gmail = await GmailClient.load().then((client) => ({ client }), () => null);
  const ready: string[] = [];
  const heldBack: string[] = [];
  await mapLimit(candidates, 4, async (candidate) => {
    let touch: InTouch | null;
    try {
      if (!gmail) throw new Error("Gmail didn't load.");
      touch = await inTouchWith(candidate, gmail.client);
      await database.update(people).set({ metadata: storeInTouch(touch) }).where(eq(people.id, candidate.id));
    } catch {
      touch = readInTouch(candidate.metadata);
    }
    if (touch && candidate.metadata.inTouchOverride !== true) heldBack.push(candidate.name);
    else ready.push(candidate.id);
  });
  return { ready, heldBack };
}

// ── Already in touch ─────────────────────────────────────────────────────────
// Contact the owner has had outside Threadline: a Gmail thread Threadline
// didn't start, or a LinkedIn conversation in the latest inbox read. Such
// people are held out of cold sequences, and a send stops if the owner has
// emailed them separately since Threadline first wrote, unless the owner chose
// to include them anyway (metadata.inTouchOverride).
async function inTouchWith(person: Person, gmail: GmailClient | null, since?: Date): Promise<InTouch | null> {
  const found: InTouch = { checkedAt: new Date().toISOString() };
  if (gmail && person.email) {
    const ours = await getDatabase()
      .select({ threadId: messages.threadId })
      .from(messages)
      .where(and(eq(messages.personId, person.id), eq(messages.channel, "email"), isNotNull(messages.threadId)));
    const other = await gmail.otherThreadsWith(
      person.email,
      ours.flatMap((row) => (row.threadId ? [row.threadId] : [])),
      since,
    );
    if (other.threads) found.gmail = { threads: other.threads, lastAt: other.lastAt?.toISOString() ?? null };
  }
  // A LinkedIn conversation may be Threadline's own once it has written to
  // them there: after a sequence starts, or for someone being re-enrolled.
  if (!since && !(await sentOnLinkedin(person.id))) {
    const { linkedinConversations = [] } = await loadRuntimeState();
    const match = linkedinConversations.find((conversation) => nameKey(conversation.name) === nameKey(person.name));
    if (match) found.linkedin = { when: match.when ?? null };
  }
  // The same person under another record (a duplicate company, or found once
  // by email and once on LinkedIn) whom Threadline has already written to.
  const contacted = await getDatabase()
    .select({ name: people.name, company: companies.name, lastAt: people.lastContactedAt })
    .from(people)
    .leftJoin(companies, eq(companies.id, people.companyId))
    .where(and(ne(people.id, person.id), isNotNull(people.lastContactedAt)));
  const twin = contacted.find((other) => nameKey(other.name) === nameKey(person.name));
  if (twin) found.threadline = { company: twin.company, lastAt: twin.lastAt?.toISOString() ?? null };
  return found.gmail || found.linkedin || found.threadline ? found : null;
}

// Replaces any earlier finding; drafts read it so someone the owner includes
// anyway doesn't get a cold introduction.
const storeInTouch = (touch: InTouch | null) =>
  sql`(${people.metadata} - 'inTouch') || ${JSON.stringify(touch ? { inTouch: touch } : {})}::jsonb`;

async function sentOnLinkedin(personId: string) {
  const [row] = await getDatabase()
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.personId, personId), inArray(messages.channel, LINKEDIN_CHANNELS), eq(messages.status, "sent")))
    .limit(1);
  return Boolean(row);
}

async function firstSentAt(personId: string): Promise<Date | null> {
  const [row] = await getDatabase()
    .select({ at: sql<string | Date | null>`min(${messages.sentAt})` })
    .from(messages)
    .where(and(eq(messages.personId, personId), eq(messages.direction, "out"), eq(messages.status, "sent")));
  return row?.at ? new Date(row.at) : null;
}

export async function stopSequence(personId: string, reason: string) {
  const database = getDatabase();
  await database
    .update(people)
    .set({ stage: "closed", closedReason: reason, nextStepAt: null, updatedAt: new Date() })
    .where(eq(people.id, personId));
  await skipOpenDrafts(personId, "Sequence stopped");
}

async function skipOpenDrafts(personId: string, why: string) {
  await getDatabase()
    .update(messages)
    .set({ status: "skipped", error: why, updatedAt: new Date() })
    .where(and(eq(messages.personId, personId), inArray(messages.status, ["draft", "failed"])));
}

async function advance(person: Pick<Person, "id">, campaign: Campaign, sentStep: number, from: Date) {
  const next = campaign.steps[sentStep + 1];
  await getDatabase()
    .update(people)
    .set({
      nextStep: sentStep + 1,
      nextStepAt: new Date(from.getTime() + (next ? next.waitDays : FINAL_GRACE_DAYS) * DAY),
      updatedAt: new Date(),
    })
    .where(eq(people.id, person.id));
}

// Writes drafts for every active person whose next step is due. Steps the
// person can't receive (no email, no LinkedIn URL, bounced) are skipped so the
// sequence keeps moving instead of stalling silently.
export async function draftDue(options: { personIds?: string[]; limit?: number } = {}) {
  if (options.personIds && options.personIds.length === 0) return { drafted: 0, closed: 0, errors: [] as string[], waiting: 0 };
  const database = getDatabase();
  const now = new Date();
  const due = await database
    .select({ person: people, campaign: campaigns })
    .from(people)
    .innerJoin(campaigns, eq(campaigns.id, people.campaignId))
    .where(
      and(
        eq(people.stage, "active"),
        eq(campaigns.active, true),
        lte(people.nextStepAt, now),
        options.personIds ? inArray(people.id, options.personIds) : undefined,
      ),
    )
    .orderBy(asc(people.nextStepAt))
    .limit(options.limit ?? 25);

  const settings = await loadSettings();
  const productOf = await loadProducts();
  let drafted = 0;
  let closed = 0;
  let waiting = 0;
  const errors: string[] = [];
  await mapLimit(due, 4, async ({ person, campaign }) => {
    let current = person;
    // Bounded: a person can skip through at most every step in one pass.
    for (let guard = 0; guard <= campaign.steps.length; guard += 1) {
      const step = campaign.steps[current.nextStep];
      if (!step) {
        await database
          .update(people)
          .set({ stage: "closed", closedReason: "no_reply", nextStepAt: null, updatedAt: new Date() })
          .where(eq(people.id, current.id));
        closed += 1;
        return;
      }
      const unreachable = unreachableOn(current, step.channel);
      const [existing] = await database
        .select({ id: messages.id })
        .from(messages)
        .where(and(eq(messages.personId, current.id), eq(messages.campaignId, campaign.id), eq(messages.step, current.nextStep)))
        .limit(1);
      if (existing) return;
      if (unreachable) {
        await database.insert(messages).values({
          personId: current.id,
          campaignId: campaign.id,
          step: current.nextStep,
          channel: step.channel,
          status: "skipped",
          body: "",
          error: unreachable,
        });
        const [updated] = await database
          .update(people)
          .set({ nextStep: current.nextStep + 1, nextStepAt: new Date(), updatedAt: new Date() })
          .where(eq(people.id, current.id))
          .returning();
        current = updated!;
        continue;
      }
      // Their recent LinkedIn posts are being read: the message waits for them,
      // briefly (ACTIVITY_HOLD_MS), so it can mention one.
      if ((isLinkedin(step.channel) || step.channel === "email") && awaitingActivity(current, now.getTime())) {
        waiting += 1;
        return;
      }
      try {
        const product = productOf(campaign.projectId);
        const context = await draftingContext(current, campaign.projectId, product);
        const draft = await draftStep({
          settings,
          product,
          campaign,
          stepIndex: current.nextStep,
          person: current,
          company: context.company,
          signals: context.signals,
          history: context.history,
          inTouch: context.inTouch,
          crm: context.crm,
        });
        await database
          .insert(messages)
          .values({
            personId: current.id,
            campaignId: campaign.id,
            step: current.nextStep,
            channel: step.channel,
            subject: draft.subject,
            body: draft.body,
            dueAt: current.nextStepAt ?? now,
            metadata: { sources: draft.sources },
          })
          .onConflictDoNothing();
        drafted += 1;
      } catch (error) {
        errors.push(`${current.name}: ${describeError(error)}`);
      }
      return;
    }
  });
  return { drafted, closed, errors, waiting };
}

// Everything a draft is written from: the company and its dated signals
// (refreshed from the open web at most every two weeks), the sequence so far,
// and what the CRM knows.
async function draftingContext(person: Person, projectId: string | null, product: Product) {
  const database = getDatabase();
  const [company] = person.companyId
    ? await database.select().from(companies).where(eq(companies.id, person.companyId)).limit(1)
    : [];
  // Research's verdict and the persona for the product this campaign sells.
  const fit = company ? pickFit((await loadFits([company.id])).get(company.id), projectId) : null;
  // A failed web search costs the draft nothing but freshness.
  if (company) await refreshWebSignals(company, product, person).catch(() => undefined);
  const companySignals = person.companyId
    ? await database
        .select()
        .from(signals)
        .where(eq(signals.companyId, person.companyId))
        .orderBy(desc(signals.strength), desc(signals.observedAt))
        .limit(8)
    : [];
  const history = await database
    .select()
    .from(messages)
    .where(and(eq(messages.personId, person.id), inArray(messages.status, ["sent", "received"])))
    .orderBy(asc(messages.createdAt))
    .limit(12);
  const inTouch = readInTouch(person.metadata);
  return {
    company: company ? { ...company, fitSummary: fit?.fitSummary ?? null, hook: fit?.hook ?? null } : null,
    signals: companySignals,
    history,
    inTouch: inTouch ? describeInTouch(inTouch) : undefined,
    crm: await crmContext(person, company ?? null, fit?.persona ?? null),
  };
}

async function crmContext(person: Person, company: Company | null, persona: { name: string; description: string | null } | null): Promise<DraftCrm> {
  const database = getDatabase();
  const colleagues = company
    ? await database
        .select({ name: people.name, title: people.title, lastContactedAt: people.lastContactedAt })
        .from(people)
        .where(and(eq(people.companyId, company.id), ne(people.id, person.id), isNotNull(people.lastContactedAt)))
        .limit(5)
    : [];
  const funding = company ? describeFunding(company) : null;
  const stakeholder = stakeholderOf(person.title);
  return {
    persona: persona ? { name: persona.name, description: persona.description } : null,
    facts: company
      ? [
          company.teamSize ? `Team: ${company.teamSize} people${company.engineers ? `, ${company.engineers} in engineering` : ""}` : null,
          funding ? `Funding: ${funding}` : null,
          company.industry ? `Industry: ${company.industry}` : null,
          company.location ? `Based in: ${company.location}` : null,
          company.foundedYear ? `Founded: ${company.foundedYear}` : null,
        ].filter((fact): fact is string => Boolean(fact))
      : [],
    role: stakeholder === "unknown" ? null : STAKEHOLDER_LABELS[stakeholder],
    colleagues: colleagues.map(
      (colleague) => `${colleague.name}${colleague.title ? ` (${colleague.title})` : ""} on ${colleague.lastContactedAt!.toISOString().slice(0, 10)}`,
    ),
    notes: person.notes,
  };
}

// Dated, cited facts from the open web, stored as `web` signals so the CRM
// shows them with their sources. At most once per company every 14 days.
const WEB_EVERY = 14 * DAY;
async function refreshWebSignals(company: Company, product: Product, person: Pick<Person, "name" | "title">) {
  const last = typeof company.metadata.webCheckedAt === "string" ? Date.parse(company.metadata.webCheckedAt) : 0;
  if (Date.now() - last < WEB_EVERY) return 0;
  const database = getDatabase();
  await database
    .update(companies)
    .set({ metadata: sql`${companies.metadata} || ${JSON.stringify({ webCheckedAt: new Date().toISOString() })}::jsonb` })
    .where(eq(companies.id, company.id));
  const findings = await searchWeb({ product, company, people: [person] });
  if (!findings.length) return 0;
  await database
    .insert(signals)
    .values(
      findings.map((finding) => ({
        companyId: company.id,
        kind: "web",
        title: finding.fact,
        detail: new URL(finding.url).hostname.replace(/^www\./, ""),
        url: finding.url,
        strength: 3,
        observedAt: new Date(finding.date),
        dedupeKey: `web:${company.id}:${finding.url}`,
      })),
    )
    .onConflictDoNothing({ target: signals.dedupeKey });
  return findings.length;
}

// Why a step can't reach this person, or null when it can.
// ── LinkedIn activity ────────────────────────────────────────────────────────
// Before someone in a sequence with LinkedIn steps is written to, the browser
// worker reads their recent posts (read-only: their Posts activity page), which
// become dated `linkedin` signals a draft can cite and Today can link. Reads
// are queued at enroll and launch and collected by refresh, at most once a
// month per person and settings.dailyActivityReads a day. Their first LinkedIn
// or email draft waits up to ACTIVITY_HOLD_MS for the read, then goes without.
const ACTIVITY_EVERY = 30 * DAY;
const ACTIVITY_RETRY = DAY;
const ACTIVITY_HOLD_MS = 30 * 60 * 1000;
// A run this old is lost (worker redeployed, home offline for hours).
const ACTIVITY_LOST_MS = 6 * 60 * 60 * 1000;

const activityStateSchema = z.object({
  runId: z.string().nullish(),
  queuedAt: z.string().nullish(),
  checkedAt: z.string().nullish(),
  failedAt: z.string().nullish(),
  posts: z.number().nullish(),
});
type ActivityState = z.infer<typeof activityStateSchema>;

const readActivity = (metadata: Record<string, unknown>): ActivityState => activityStateSchema.safeParse(metadata.linkedinActivity).data ?? {};
const storeActivity = (state: ActivityState) =>
  sql`(${people.metadata} - 'linkedinActivity') || ${JSON.stringify({ linkedinActivity: state })}::jsonb`;
const ageOf = (iso: string | null | undefined, now: number) => (iso ? now - Date.parse(iso) : Infinity);

function awaitingActivity(person: Pick<Person, "metadata">, now: number) {
  const state = readActivity(person.metadata);
  return Boolean(state.runId) && ageOf(state.queuedAt, now) < ACTIVITY_HOLD_MS;
}

export async function queueActivityReads(personIds: string[]): Promise<number> {
  if (!personIds.length) return 0;
  const settings = await loadSettings();
  if (settings.dailyActivityReads <= 0) return 0;
  const database = getDatabase();
  const now = Date.now();
  const due = (
    await database
      .select()
      .from(people)
      .where(and(inArray(people.id, personIds), isNotNull(people.linkedinUrl), isNotNull(people.companyId)))
  ).filter((person) => {
    const state = readActivity(person.metadata);
    if (state.runId && ageOf(state.queuedAt, now) < ACTIVITY_LOST_MS) return false;
    return ageOf(state.checkedAt, now) >= ACTIVITY_EVERY && ageOf(state.failedAt, now) >= ACTIVITY_RETRY;
  });
  if (!due.length) return 0;
  const [today] = await database
    .select({ count: sql<number>`count(*)::int` })
    .from(people)
    .where(sql`(${people.metadata}->'linkedinActivity'->>'queuedAt')::timestamptz > ${new Date(now - DAY).toISOString()}::timestamptz`);
  const room = settings.dailyActivityReads - (today?.count ?? 0);
  if (room <= 0) return 0;
  const client = await LinkedinClient.load();
  if (!client) return 0;
  let queued = 0;
  for (const person of due.slice(0, room)) {
    const state = readActivity(person.metadata);
    let runId: string;
    try {
      runId = await client.startActivityRead(person.linkedinUrl!);
    } catch (error) {
      if (error instanceof LinkedinError && error.code === "badProfile") {
        await database.update(people).set({ metadata: storeActivity({ ...state, failedAt: new Date().toISOString() }) }).where(eq(people.id, person.id));
        continue;
      }
      // The worker is down or refusing: drafts go ahead without the posts.
      break;
    }
    await database
      .update(people)
      .set({ metadata: storeActivity({ ...state, runId, queuedAt: new Date().toISOString() }) })
      .where(eq(people.id, person.id));
    queued += 1;
  }
  return queued;
}

async function collectActivityReads(): Promise<number> {
  const database = getDatabase();
  const waiting = await database
    .select()
    .from(people)
    .where(sql`${people.metadata}->'linkedinActivity'->>'runId' is not null`)
    .limit(30);
  if (!waiting.length) return 0;
  const client = await LinkedinClient.load();
  if (!client) return 0;
  const now = new Date();
  const settle = (person: Person, state: ActivityState) =>
    database.update(people).set({ metadata: storeActivity(state) }).where(eq(people.id, person.id));
  let read = 0;
  for (const person of waiting) {
    const state = readActivity(person.metadata);
    const run = await client.workflow(state.runId!).catch(() => null);
    if (!run) continue;
    if (run.status === "pending" || run.status === "running") {
      if (ageOf(state.queuedAt, now.getTime()) > ACTIVITY_LOST_MS) await settle(person, { ...state, runId: null, failedAt: now.toISOString() });
      continue;
    }
    if (run.status === "failed") {
      await settle(person, { ...state, runId: null, failedAt: now.toISOString() });
      continue;
    }
    const posts = person.companyId ? postsFromActivity(run.data, now) : [];
    if (posts.length) {
      await database
        .insert(signals)
        .values(
          posts.map((post) => ({
            companyId: person.companyId!,
            kind: "linkedin",
            title: post.text,
            // Signals belong to the company, so drafts for colleagues see who posted.
            detail: `${person.name} on LinkedIn${post.repost ? " (repost)" : ""}`,
            url: post.url ?? activityUrl(person.linkedinUrl!),
            strength: postStrength(post.text),
            observedAt: post.at,
            dedupeKey: post.id
              ? `linkedin:${post.id}`
              : `linkedin:${person.id}:${createHash("sha256").update(post.text).digest("hex").slice(0, 16)}`,
          })),
        )
        .onConflictDoNothing();
    }
    await settle(person, { ...state, runId: null, checkedAt: now.toISOString(), posts: posts.length });
    read += 1;
  }
  return read;
}

// ── Conversations ──────────────────────────────────────────────────────────
// Everything between the owner and one person, oldest first: the Gmail
// threads Threadline started or they replied in (read live, so it includes
// anything sent from Gmail itself), plus LinkedIn and X messages on file.

export interface ConversationEntry {
  key: string;
  channel: Channel;
  from: "us" | "them";
  at: Date | null;
  subject: string | null;
  text: string;
  // draft, sending, sent, failed or received; Gmail messages are "sent"/"received".
  status: string;
  intent: string | null;
}

export async function loadConversation(personId: string) {
  const database = getDatabase();
  const [row] = await database
    .select({ person: people, company: companies, campaign: campaigns, project: projects.name })
    .from(people)
    .leftJoin(companies, eq(companies.id, people.companyId))
    .leftJoin(campaigns, eq(campaigns.id, people.campaignId))
    .leftJoin(projects, eq(projects.id, campaigns.projectId))
    .where(eq(people.id, personId))
    .limit(1);
  if (!row) return null;
  const stored = await database
    .select()
    .from(messages)
    .where(and(eq(messages.personId, personId), sql`${messages.status} <> 'skipped'`))
    .orderBy(asc(messages.createdAt));
  const threadIds = [...new Set(stored.filter((message) => message.channel === "email" && message.threadId).map((message) => message.threadId!))];
  let gmailMessages: Awaited<ReturnType<GmailClient["readThread"]>> = [];
  let gmailError: string | null = null;
  if (threadIds.length) {
    try {
      const gmail = await GmailClient.load();
      if (gmail) gmailMessages = (await Promise.all(threadIds.slice(0, 5).map((id) => gmail.readThread(id)))).flat();
    } catch (error) {
      gmailError = describeError(error);
    }
  }
  const fromGmail = new Set(gmailMessages.map((message) => message.threadId));
  const intents = stored.filter((message) => message.direction === "in" && typeof message.metadata.intent === "string");
  const entries: ConversationEntry[] = [
    ...gmailMessages.map((message) => ({
      key: `gmail-${message.id}`,
      channel: "email" as const,
      from: message.fromUs ? ("us" as const) : ("them" as const),
      at: message.at,
      subject: message.subject || null,
      text: message.text,
      status: message.fromUs ? "sent" : "received",
      // The label read when this reply arrived, matched by its time.
      intent: message.fromUs
        ? null
        : ((intents.find((stored) => stored.sentAt && Math.abs(stored.sentAt.getTime() - message.at.getTime()) < 120_000)?.metadata.intent as string | undefined) ?? null),
    })),
    // Everything Gmail didn't show: LinkedIn, X, drafts, and email when Gmail couldn't be read.
    ...stored
      .filter((message) => !(message.channel === "email" && (message.status === "sent" || message.direction === "in") && message.threadId && fromGmail.has(message.threadId)))
      .filter((message) => !(message.channel === "email" && message.direction === "in" && gmailMessages.length))
      .map((message) => ({
        key: message.id,
        channel: message.channel,
        from: message.direction === "in" ? ("them" as const) : ("us" as const),
        at: message.sentAt ?? message.dueAt,
        subject: message.subject,
        text: message.body,
        status: message.direction === "in" ? "received" : message.status,
        intent: typeof message.metadata.intent === "string" ? message.metadata.intent : null,
      })),
  ].sort((a, b) => (a.at?.getTime() ?? Infinity) - (b.at?.getTime() ?? Infinity));

  // Where a reply would go: the email thread they last wrote in, else LinkedIn, else X.
  const person = row.person;
  const lastTheirs = [...gmailMessages].reverse().find((message) => !message.fromUs);
  const lastEmail = gmailMessages.at(-1);
  // Answer their last email; with none, follow up in the last thread.
  const channels: Channel[] = [
    ...(person.email && person.emailStatus !== "bounced" ? (["email"] as const) : []),
    ...(person.linkedinUrl ? (["linkedin_message"] as const) : []),
    ...(person.twitterUrl ? (["x_dm"] as const) : []),
    ...(readSlackUrl(person.metadata) || stored.some((message) => message.channel === "slack") ? (["slack"] as const) : []),
  ];
  const lastIn = [...stored].reverse().find((message) => message.direction === "in");
  const lastOut = [...stored].reverse().find((message) => message.direction === "out" && message.status === "sent");
  const rawChannel = lastIn?.channel ?? lastOut?.channel ?? null;
  const preferredChannel = rawChannel ? (rawChannel === "linkedin_invite" ? "linkedin_message" : rawChannel) : null;
  const target = lastTheirs ?? lastEmail;
  return {
    person,
    company: row.company,
    campaign: row.campaign,
    project: row.project,
    conversation: readConversation(person.metadata),
    entries,
    gmailError,
    channels,
    // The channel they last wrote on (or we last sent on), when we can answer there.
    replyChannel: preferredChannel && channels.includes(preferredChannel) ? preferredChannel : (channels[0] ?? null),
    emailTarget: target
      ? { threadId: target.threadId, ...(target.messageId ? { inReplyTo: target.messageId } : {}), subject: target.subject.slice(0, 300) }
      : null,
  };
}

export type ConversationData = NonNullable<Awaited<ReturnType<typeof loadConversation>>>;

// A suggested answer to the conversation so far. Nothing is saved or sent.
export async function suggestReply(personId: string, channel: Channel) {
  const data = await loadConversation(personId);
  if (!data) throw new Error("Person not found.");
  const thread = data.entries.filter((entry) => entry.status === "sent" || entry.status === "received").map((entry) => ({ from: entry.from, at: entry.at ?? new Date(), text: entry.text }));
  if (!thread.length) throw new Error(`Nothing to reply to yet with ${data.person.name}.`);
  return draftReply({
    settings: await loadSettings(),
    product: await campaignProduct(data.person.campaignId),
    person: data.person,
    company: data.company,
    channel,
    thread,
  });
}

  // The owner's answer from a conversation: a message row like any other, sent
  // by sendMessage (the only send path), into their email thread when it's
  // email. It never moves a sequence.
export async function logInboundReply(personId: string, input: { channel: Channel; body: string }) {
  const [person] = await getDatabase().select().from(people).where(eq(people.id, personId)).limit(1);
  if (!person) throw new Error("Person not found.");
  await markReplied(person, { at: new Date(), body: input.body.trim(), channel: input.channel });
}

export async function sendReply(personId: string, input: { channel: Channel; body: string }) {
  const data = await loadConversation(personId);
  if (!data) throw new Error("Person not found.");
  if (!data.channels.includes(input.channel)) throw new Error(`No way to reach ${data.person.name} by ${CHANNEL_LABELS[input.channel]}.`);
  const reply: ReplyTarget = input.channel === "email" ? (data.emailTarget ?? {}) : {};
  const [message] = await getDatabase()
    .insert(messages)
    .values({
      personId,
      campaignId: null,
      step: null,
      channel: input.channel,
      direction: "out",
      status: "draft",
      body: input.body.trim(),
      dueAt: new Date(),
      metadata: { reply },
    })
    .returning();
  return { messageId: message!.id, outcome: await sendMessage(message!.id) };
}

// What a campaign would send this person, step by step, assuming no reply.
// Nothing is saved: it is for reading a campaign before launching it.
export async function previewSequence(campaignId: string, personId: string) {
  const database = getDatabase();
  const [campaign] = await database.select().from(campaigns).where(eq(campaigns.id, campaignId)).limit(1);
  const [person] = await database.select().from(people).where(eq(people.id, personId)).limit(1);
  if (!campaign || !person) throw new Error("Campaign or person not found.");
  const settings = await loadSettings();
  const product = (await loadProducts())(campaign.projectId);
  const context = await draftingContext(person, campaign.projectId, product);
  const history: Pick<Message, "channel" | "direction" | "subject" | "body" | "sentAt">[] = [...context.history];
  const steps: { channel: Channel; waitDays: number; subject: string | null; body: string; sources: DraftSource[]; skipped: string | null }[] = [];
  let at = Date.now();
  for (const [index, step] of campaign.steps.entries()) {
    at += (index === 0 ? 0 : step.waitDays) * DAY;
    const skipped = unreachableOn(person, step.channel);
    if (skipped) {
      steps.push({ channel: step.channel, waitDays: step.waitDays, subject: null, body: "", sources: [], skipped });
      continue;
    }
    const draft = await draftStep({
      settings,
      product,
      campaign,
      stepIndex: index,
      person,
      company: context.company,
      signals: context.signals,
      history,
      inTouch: context.inTouch,
      crm: context.crm,
    });
    steps.push({ channel: step.channel, waitDays: step.waitDays, subject: draft.subject, body: draft.body, sources: draft.sources, skipped: null });
    // Later steps read the earlier ones as sent, so follow-ups read as follow-ups.
    history.push({ channel: step.channel, direction: "out", subject: draft.subject, body: draft.body, sentAt: new Date(at) });
  }
  return {
    person: { name: person.name, title: person.title },
    company: context.company ? { name: context.company.name } : null,
    web: context.signals.filter((signal) => signal.kind === "web").map((signal) => ({ fact: signal.title, url: signal.url, date: signal.observedAt.toISOString().slice(0, 10) })),
    steps,
  };
}

export async function redraft(messageId: string) {
  const database = getDatabase();
  const [row] = await database
    .select({ message: messages, person: people, campaign: campaigns })
    .from(messages)
    .innerJoin(people, eq(people.id, messages.personId))
    .innerJoin(campaigns, eq(campaigns.id, messages.campaignId))
    .where(eq(messages.id, messageId))
    .limit(1);
  if (!row || row.message.step === null) throw new Error("Draft not found.");
  if (!["draft", "failed"].includes(row.message.status)) throw new Error("Only unsent drafts can be rewritten.");
  const product = (await loadProducts())(row.campaign.projectId);
  const context = await draftingContext(row.person, row.campaign.projectId, product);
  const draft = await draftStep({
    settings: await loadSettings(),
    product,
    campaign: row.campaign,
    stepIndex: row.message.step,
    person: row.person,
    company: context.company,
    signals: context.signals,
    history: context.history,
    inTouch: context.inTouch,
    crm: context.crm,
  });
  await database
    .update(messages)
    .set({ subject: draft.subject, body: draft.body, status: "draft", error: null, metadata: { ...row.message.metadata, sources: draft.sources }, updatedAt: new Date() })
    .where(eq(messages.id, messageId));
  return draft;
}

export async function skipMessage(messageId: string) {
  const database = getDatabase();
  const [message] = await database
    .update(messages)
    .set({ status: "skipped", updatedAt: new Date() })
    .where(and(eq(messages.id, messageId), inArray(messages.status, ["draft", "failed"])))
    .returning();
  if (!message || message.step === null) return;
  await database
    .update(people)
    .set({ nextStep: message.step + 1, nextStepAt: new Date(), updatedAt: new Date() })
    .where(and(eq(people.id, message.personId), eq(people.nextStep, message.step)));
}

async function sentInLastDay(linkedin: boolean) {
  const [row] = await getDatabase()
    .select({ count: sql<number>`count(*)::int` })
    .from(messages)
    .where(
      and(
        eq(messages.direction, "out"),
        inArray(messages.status, ["sent", "sending"]),
        gte(messages.sentAt, new Date(Date.now() - DAY)),
        linkedin ? inArray(messages.channel, LINKEDIN_CHANNELS) : eq(messages.channel, "email"),
      ),
    );
  return row?.count ?? 0;
}

export type SendOutcome =
  | { status: "sent" }
  | { status: "pending"; detail: string }
  | { status: "skipped"; detail: string }
  | { status: "failed"; detail: string };

async function emailDetails(
  message: Pick<Message, "personId" | "campaignId" | "subject" | "body" | "metadata">,
  person: Pick<Person, "name" | "email">,
  settings: Awaited<ReturnType<typeof loadSettings>>,
) {
  const reply = readReplyTarget(message.metadata);
  const thread = reply ? [] : await previousEmails(message.personId, message.campaignId);
  const first = thread[0];
  const last = thread.at(-1);
  const re = (value: string) => (value.toLowerCase().startsWith("re:") ? value : `Re: ${value}`);
  const subject = reply
    ? re(reply.subject?.trim() || (await campaignProduct(message.campaignId)).name)
    : first?.subject
      ? re(first.subject)
      : message.subject?.trim() || `${(await campaignProduct(message.campaignId)).name} for ${person.name.split(/\s+/)[0]}`;
  return {
    fromName: settings.senderName,
    to: person.email!,
    toName: person.name,
    subject,
    body: settings.signature.trim() ? `${message.body.trim()}\n\n${settings.signature.trim()}` : message.body.trim(),
    threadId: reply ? reply.threadId : (last?.threadId ?? undefined),
    inReplyTo: reply ? reply.inReplyTo : typeof last?.metadata.rfcMessageId === "string" ? last.metadata.rfcMessageId : undefined,
  };
}

// Previewing is read-only: no message is claimed or created until confirmation.
export async function previewEmail(input: { messageId: string; body: string; subject?: string | null | undefined } | { personId: string; body: string }) {
  const settings = await loadSettings();
  let details;
  if ("messageId" in input) {
    const [row] = await getDatabase().select({ message: messages, person: people }).from(messages)
      .innerJoin(people, eq(people.id, messages.personId)).where(eq(messages.id, input.messageId)).limit(1);
    if (!row || row.message.channel !== "email" || row.message.direction !== "out" || !["draft", "failed"].includes(row.message.status)) {
      throw new Error("Unsent email not found.");
    }
    if (!row.person.email || row.person.emailStatus === "bounced") throw new Error("No usable email address.");
    details = await emailDetails({ ...row.message, body: input.body, ...(input.subject !== undefined ? { subject: input.subject } : {}) }, row.person, settings);
  } else {
    const data = await loadConversation(input.personId);
    if (!data || data.person.stage === "closed" || !data.channels.includes("email")) throw new Error("No email conversation to reply to.");
    details = await emailDetails({ personId: input.personId, campaignId: null, subject: null, body: input.body, metadata: { reply: data.emailTarget ?? {} } }, data.person, settings);
  }
  return { to: details.to, name: details.toName, senderName: details.fromName, subject: details.subject, body: details.body };
}

export type EmailPreview = Awaited<ReturnType<typeof previewEmail>>;

// The only path that talks to the outside world, and only ever for one draft
// the owner explicitly approved.
export async function sendMessage(
  messageId: string,
  edits?: { subject?: string | null | undefined; body?: string | undefined },
): Promise<SendOutcome> {
  const database = getDatabase();
  const settings = await loadSettings();
  // Claiming the row first makes a double click (or two tabs) send once.
  const [message] = await database
    .update(messages)
    .set({
      status: "sending",
      error: null,
      sentAt: new Date(),
      ...(edits?.body !== undefined ? { body: edits.body } : {}),
      ...(edits?.subject !== undefined ? { subject: edits.subject } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(messages.id, messageId), eq(messages.direction, "out"), inArray(messages.status, ["draft", "failed"])))
    .returning();
  if (!message) return { status: "skipped", detail: "Already sent or no longer a draft." };

  const fail = async (detail: string, status: "failed" | "skipped" = "failed") => {
    await database
      .update(messages)
      .set({ status, error: detail.slice(0, 300), sentAt: null, updatedAt: new Date() })
      .where(eq(messages.id, message.id));
    return { status, detail } as const;
  };

  const [person] = await database.select().from(people).where(eq(people.id, message.personId)).limit(1);
  if (!person) return fail("Person no longer exists.");
  // The owner answering someone from their conversation, not a cold step:
  // it goes to people who replied, and skips the cold-outreach checks below.
  const reply = readReplyTarget(message.metadata);
  if (reply ? person.stage === "closed" : (CLOSED_FOR_OUTREACH as readonly string[]).includes(person.stage)) {
    return fail(`Not sent: ${person.name} is ${person.stage}${reply ? "; reopen the conversation first" : ""}.`, "skipped");
  }
  const linkedin = isLinkedin(message.channel);
  const limit = linkedin ? settings.dailyLinkedinLimit : settings.dailyEmailLimit;
  // The claimed row already counts itself. X DMs and Slack messages are sent by hand.
  if (message.channel !== "x_dm" && message.channel !== "slack" && (await sentInLastDay(linkedin)) > limit) {
    return fail(`Daily ${linkedin ? "LinkedIn" : "email"} limit (${limit}) reached. Try again tomorrow.`);
  }
  if (person.lastContactedAt && !reply) {
    const replied = await checkReplies([person]).catch(() => 0);
    if (replied) return fail(`Not sent: ${person.name} already replied.`, "skipped");
  }
  // Checked again here because days pass between enrolling and sending. After
  // Threadline's first message, only email outside this sequence counts. If
  // the check itself fails, nothing is sent.
  if (person.metadata.inTouchOverride !== true && !reply) {
    const since = await firstSentAt(person.id);
    let touch: InTouch | null;
    try {
      touch = await inTouchWith(person, await GmailClient.load(), since ?? undefined);
    } catch (error) {
      return fail(`Couldn't check for earlier conversations with ${person.name} (${describeError(error)}). Try again.`);
    }
    if (touch) {
      await database
        .update(people)
        .set({ metadata: storeInTouch(touch) })
        .where(eq(people.id, person.id));
      return fail(
        `Not sent: ${since ? `you've been in touch with ${person.name} outside this sequence since it started` : `you're already in touch with ${person.name}`} (${describeInTouch(touch)}). Choose "Include anyway" to send it.`,
      );
    }
  }
  const [campaign] = message.campaignId
    ? await database.select().from(campaigns).where(eq(campaigns.id, message.campaignId)).limit(1)
    : [];

  try {
    if (message.channel === "email") {
      if (!person.email || person.emailStatus === "bounced") return fail("No usable email address.");
      const gmail = await GmailClient.load();
      if (!gmail) return fail("Connect Gmail in Settings first.");
      const details = await emailDetails(message, person, settings);
      const sent = await gmail.send(details);
      await markSent(message, person, campaign, {
        externalId: sent.id,
        threadId: sent.threadId,
        subject: details.subject,
        metadata: sent.rfcMessageId ? { rfcMessageId: sent.rfcMessageId } : {},
      });
      return { status: "sent" };
    }

    if (message.channel === "x_dm") {
      // Today opened X with this text prefilled; the owner presses send there.
      // There is no X API call here and no way to confirm it beyond their click.
      if (!person.twitterUrl) return fail("No X profile.");
      await markSent(message, person, campaign, {});
      return { status: "sent" };
    }

    if (message.channel === "slack") {
      // Today opened the shared Slack channel/thread and copied the text; the
      // owner posts it in Slack and marks the touchpoint sent here.
      if (!readSlackUrl(person.metadata) && !readSlackUrl(message.metadata)) return fail("No Slack channel link.");
      await markSent(message, person, campaign, {});
      return { status: "sent" };
    }

    if (!person.linkedinUrl) return fail("No LinkedIn profile URL.");
    const client = await LinkedinClient.load();
    if (!client) return fail("LinkedIn isn't signed in on the browser worker. Sign in to LinkedIn in Settings.");
    const workflowId =
      message.channel === "linkedin_invite"
        ? await client.startConnectionRequest(person.linkedinUrl, message.body.slice(0, settings.inviteNoteLimit))
        : await client.startMessage(person.linkedinUrl, message.body);
    await database.update(messages).set({ externalId: workflowId }).where(eq(messages.id, message.id));
    // Browser runs take ~30s–2min; most finish inside this wait.
    return await resolveLinkedinSend({ ...message, externalId: workflowId }, client, 75_000);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Send failed.";
    if (message.channel === "email") await recordConnectionError("gmail", detail);
    return fail(detail);
  }
}

async function previousEmails(personId: string, campaignId: string | null) {
  return getDatabase()
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.personId, personId),
        eq(messages.channel, "email"),
        eq(messages.status, "sent"),
        campaignId ? eq(messages.campaignId, campaignId) : undefined,
      ),
    )
    .orderBy(asc(messages.sentAt));
}

async function markSent(
  message: Message,
  person: Person,
  campaign: Campaign | undefined,
  patch: { externalId?: string; threadId?: string; subject?: string; metadata?: Record<string, unknown> },
) {
  const database = getDatabase();
  const sentAt = message.sentAt ?? new Date();
  await database
    .update(messages)
    .set({
      status: "sent",
      sentAt,
      error: null,
      ...(patch.externalId ? { externalId: patch.externalId } : {}),
      ...(patch.threadId ? { threadId: patch.threadId } : {}),
      ...(patch.subject ? { subject: patch.subject } : {}),
      ...(patch.metadata ? { metadata: sql`${messages.metadata} || ${JSON.stringify(patch.metadata)}::jsonb` } : {}),
      updatedAt: new Date(),
    })
    .where(eq(messages.id, message.id));
  // An answer in a conversation leaves it waiting on them; a cold step moves
  // the sequence on.
  const answered = readReplyTarget(message.metadata);
  const conversation = readConversation(person.metadata);
  await database
    .update(people)
    .set({
      lastContactedAt: sentAt,
      stage: person.stage === "new" && !answered ? "active" : person.stage,
      ...(answered
        ? { metadata: sql`${people.metadata} || ${JSON.stringify({ conversation: { ...conversation, lastFrom: "us", lastAt: sentAt.toISOString() } })}::jsonb` }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(people.id, person.id));
  if (campaign && message.step !== null) await advance(person, campaign, message.step, sentAt);
}

// LinkedIn outcomes that mean "this step is moot": its goal is already met, or
// (for a message) they haven't accepted the invite, so the step is passed over.
const LINKEDIN_ALREADY = ["alreadyConnected", "alreadyPending", "notConnected"];

async function resolveLinkedinSend(message: Message, client: LinkedinClient, budgetMs: number): Promise<SendOutcome> {
  const database = getDatabase();
  if (!message.externalId) return { status: "failed", detail: "Missing workflow id." };
  const state = await client.waitFor(message.externalId, budgetMs);
  if (state.status === "pending" || state.status === "running") {
    return { status: "pending", detail: "Queued on LinkedIn; it will be confirmed on the next refresh." };
  }
  const [person] = await database.select().from(people).where(eq(people.id, message.personId)).limit(1);
  const [campaign] = message.campaignId
    ? await database.select().from(campaigns).where(eq(campaigns.id, message.campaignId)).limit(1)
    : [];
  if (!person) return { status: "failed", detail: "Person no longer exists." };
  if (state.status === "completed") {
    await markSent(message, person, campaign, state.detail ? { metadata: { note: state.detail } } : {});
    return { status: "sent" };
  }
  if (LINKEDIN_ALREADY.includes(state.code)) {
    await database
      .update(messages)
      .set({ status: "skipped", error: state.message.slice(0, 300), updatedAt: new Date() })
      .where(eq(messages.id, message.id));
    if (campaign && message.step !== null) await advance(person, campaign, message.step, new Date());
    return { status: "skipped", detail: state.message };
  }
  await database
    .update(messages)
    .set({ status: "failed", error: state.message.slice(0, 300), sentAt: null, updatedAt: new Date() })
    .where(eq(messages.id, message.id));
  return { status: "failed", detail: state.message };
}

// ── Replies ─────────────────────────────────────────────────────────────────

async function markReplied(person: Person, reply: { at: Date; body: string; channel: Channel; threadId?: string | undefined }) {
  const database = getDatabase();
  await database
    .update(people)
    .set({ stage: "replied", repliedAt: reply.at, nextStepAt: null, updatedAt: new Date() })
    .where(eq(people.id, person.id));
  await skipOpenDrafts(person.id, "They replied");
  await recordInbound(person, reply);
}

// Files what they wrote, reads what it means, and marks the conversation as
// waiting on the owner. An unsubscribe request closes them, so nothing more
// is drafted or sent; every other kind of reply is a label for the owner.
async function recordInbound(person: Person, reply: { at: Date; body: string; channel: Channel; threadId?: string | undefined }) {
  const database = getDatabase();
  const intent = await classifyReply(reply.body).catch(() => undefined);
  await database.insert(messages).values({
    personId: person.id,
    campaignId: person.campaignId,
    channel: reply.channel,
    direction: "in",
    status: "received",
    body: reply.body.slice(0, 2000),
    sentAt: reply.at,
    ...(reply.threadId ? { threadId: reply.threadId } : {}),
    metadata: intent ? { intent } : {},
  });
  const conversation: Conversation = { lastFrom: "them", lastAt: reply.at.toISOString(), ...(intent ? { intent } : {}) };
  await database
    .update(people)
    .set({
      metadata: sql`${people.metadata} || ${JSON.stringify({ conversation })}::jsonb`,
      ...(intent === "unsubscribe" ? { stage: "closed" as const, closedReason: "unsubscribed", nextStepAt: null } : {}),
      updatedAt: new Date(),
    })
    .where(eq(people.id, person.id));
}

// Once someone has replied, the conversation goes on in Gmail. Each refresh
// looks for anything new from the people the owner is talking to by email
// since the last message either way, so "needs your reply" stays true.
async function checkConversations(): Promise<number> {
  const gmail = await GmailClient.load();
  if (!gmail) return 0;
  const database = getDatabase();
  const talking = await database
    .select()
    .from(people)
    .where(and(inArray(people.stage, ["replied", "meeting"]), isNotNull(people.email), sql`${people.metadata}->'conversation' is not null`))
    .orderBy(desc(people.repliedAt))
    .limit(40);
  if (!talking.length) return 0;
  const threads = await database
    .select({ personId: messages.personId, threadId: messages.threadId })
    .from(messages)
    .where(and(inArray(messages.personId, talking.map((person) => person.id)), eq(messages.channel, "email"), isNotNull(messages.threadId)));
  let found = 0;
  await mapLimit(talking, 4, async (person) => {
    const conversation = readConversation(person.metadata);
    if (!conversation) return;
    const threadIds = [...new Set(threads.filter((row) => row.personId === person.id).map((row) => row.threadId!))];
    const since = new Date(Date.parse(conversation.lastAt) + 1000);
    const reply = await gmail.findReply({ email: person.email, threadIds, since });
    if (!reply || reply.bounced || reply.at <= new Date(conversation.lastAt)) return;
    await recordInbound(person, { at: reply.at, body: reply.snippet, channel: "email", threadId: reply.threadId });
    found += 1;
  });
  return found;
}

async function checkReplies(candidates: Person[]): Promise<number> {
  const gmail = await GmailClient.load();
  if (!gmail || candidates.length === 0) return 0;
  const database = getDatabase();
  const sent = await database
    .select({ personId: messages.personId, threadId: messages.threadId, sentAt: messages.sentAt })
    .from(messages)
    .where(
      and(
        inArray(messages.personId, candidates.map((p) => p.id)),
        eq(messages.channel, "email"),
        eq(messages.status, "sent"),
        isNotNull(messages.sentAt),
      ),
    );
  let replied = 0;
  await mapLimit(candidates, 4, async (person) => {
    const mine = sent.filter((m) => m.personId === person.id);
    if (!mine.length) return;
    const since = new Date(Math.min(...mine.map((m) => m.sentAt!.getTime())));
    const threadIds = [...new Set(mine.map((m) => m.threadId).filter((id): id is string => Boolean(id)))];
    const reply = await gmail.findReply({ email: person.email, threadIds, since });
    if (!reply) return;
    if (reply.bounced) {
      await database
        .update(people)
        .set({ emailStatus: "bounced", updatedAt: new Date() })
        .where(eq(people.id, person.id));
      await database
        .update(messages)
        .set({ status: "skipped", error: "Email bounced", updatedAt: new Date() })
        .where(and(eq(messages.personId, person.id), eq(messages.channel, "email"), inArray(messages.status, ["draft", "failed"])));
      return;
    }
    await markReplied(person, { at: reply.at, body: reply.snippet, channel: "email", threadId: reply.threadId });
    replied += 1;
  });
  return replied;
}

// Reading the LinkedIn inbox is a browser run that takes a minute or two. The
// cron waits for it; otherwise a later refresh (the next "Check replies")
// collects it. Replies are checked at most every few hours while someone we
// reached on LinkedIn is in a sequence; the conversation list, which feeds the
// "already in touch" check, is read daily regardless.
const INBOX_EVERY_MS = 4 * 60 * 60 * 1000;
const CONVERSATIONS_EVERY_MS = 20 * 60 * 60 * 1000;

async function checkLinkedinReplies(waitMs: number): Promise<number> {
  const client = await LinkedinClient.load();
  if (!client) return 0;
  const database = getDatabase();
  const state = await loadRuntimeState();
  const now = new Date();
  const age = (iso: string | undefined) => (iso && Number.isFinite(Date.parse(iso)) ? now.getTime() - Date.parse(iso) : Infinity);

  let runId = state.linkedinInboxRun;
  if (!runId) {
    let due = age(state.linkedinConversationsAt) > CONVERSATIONS_EVERY_MS;
    if (!due && age(state.linkedinInboxCheckedAt) > INBOX_EVERY_MS) {
      const [anyone] = await database
        .select({ id: people.id })
        .from(people)
        .innerJoin(messages, eq(messages.personId, people.id))
        .where(and(eq(people.stage, "active"), inArray(messages.channel, LINKEDIN_CHANNELS), eq(messages.status, "sent")))
        .limit(1);
      due = Boolean(anyone);
    }
    if (!due) return 0;
    runId = await client.startInboxCheck();
    await saveRuntimeState({ linkedinInboxRun: runId, linkedinInboxCheckedAt: now.toISOString() });
    if (!waitMs) return 0;
  }

  const run = waitMs ? await client.waitFor(runId, waitMs) : await client.workflow(runId);
  if (run.status === "pending" || run.status === "running") return 0;
  const conversations = run.status === "completed" ? conversationsFromInbox(run.data) : [];
  // Each read adds to the list rather than replacing it: a read only sees the
  // most recent conversations, and anyone the owner has talked to still counts.
  // An empty read (the page didn't load) changes nothing.
  const fresh = new Set(conversations.map((conversation) => nameKey(conversation.name)));
  const known = (state.linkedinConversations ?? []).filter((conversation) => !fresh.has(nameKey(conversation.name)));
  await saveRuntimeState({
    linkedinInboxRun: null,
    ...(conversations.length
      ? { linkedinConversations: [...conversations, ...known].slice(0, 500), linkedinConversationsAt: new Date().toISOString() }
      : {}),
  });
  if (run.status === "failed") {
    throw new Error(run.message);
  }
  if (!conversations.length) {
    throw new Error("LinkedIn inbox read returned no usable conversations. Check the browser's sign-in and Messaging view in Settings.");
  }

  const contacted = await database
    .select({ person: people, firstSentAt: sql<string>`min(${messages.sentAt})` })
    .from(people)
    .innerJoin(messages, eq(messages.personId, people.id))
    .where(and(eq(people.stage, "active"), inArray(messages.channel, LINKEDIN_CHANNELS), eq(messages.status, "sent")))
    .groupBy(people.id);
  // The inbox list shows names, not profile URLs.
  const byName = new Map(contacted.map((row) => [nameKey(row.person.name), row]));
  let replied = 0;
  for (const reply of repliesFromInbox(run.data)) {
    const match = byName.get(nameKey(reply.name));
    if (!match) continue;
    byName.delete(nameKey(reply.name));
    // An older thread where they spoke last isn't a reply to us. When the time
    // can't be read, stop anyway: a missed reply is worse than a paused sequence.
    const at = parseLinkedinTime(reply.when, now);
    if (at && match.firstSentAt && at.getTime() < Date.parse(match.firstSentAt) - DAY) continue;
    await markReplied(match.person, { at: at ?? now, body: reply.preview, channel: "linkedin_message" });
    replied += 1;
  }
  return replied;
}

const nameKey = (name: string) => name.toLowerCase().normalize("NFKD").replace(/[^a-z]/g, "");

// Daily cron + the owner's Refresh button: confirm queued LinkedIn sends,
// detect replies and bounces, then draft whatever follow-ups came due. The
// cron passes inboxWaitMs so a LinkedIn inbox read finishes in the same run.
export async function refresh(options: { inboxWaitMs?: number; fill?: boolean } = {}) {
  const started = Date.now();
  const database = getDatabase();
  const problems: string[] = [];

  const pendingLinkedin = await database
    .select()
    .from(messages)
    .where(and(eq(messages.status, "sending"), inArray(messages.channel, LINKEDIN_CHANNELS), isNotNull(messages.externalId)))
    .limit(20);
  if (pendingLinkedin.length) {
    const client = await LinkedinClient.load();
    if (client) {
      for (const message of pendingLinkedin) {
        await resolveLinkedinSend(message, client, 0).catch(() => undefined);
      }
    }
  }

  const active = await database
    .select()
    .from(people)
    .where(and(eq(people.stage, "active"), isNotNull(people.lastContactedAt)));
  const emailReplies = await checkReplies(active).catch((error: unknown) => {
    problems.push(`Gmail: ${error instanceof Error ? error.message : "reply check failed"}`);
    return 0;
  });
  const conversationReplies = await checkConversations().catch((error: unknown) => {
    problems.push(`Gmail conversations: ${describeError(error)}`);
    return 0;
  });
  const linkedinReplies = await checkLinkedinReplies(options.inboxWaitMs ?? 0).catch((error: unknown) => {
    problems.push(`LinkedIn: ${error instanceof Error ? error.message : "inbox check failed"}`);
    return 0;
  });
  // Posts read since the last check go on file before the drafts they were held for.
  await collectActivityReads().catch((error: unknown) => {
    problems.push(`LinkedIn activity: ${describeError(error)}`);
    return 0;
  });
  const drafts = await draftDue({ limit: 30 });
  // The cron leaves room under its 300s limit for the checks that follow.
  const filled = options.fill
    ? await fillPipeline(started + 230_000).catch((error: unknown) => ({
        sourced: 0,
        researched: 0,
        enriched: 0,
        peopleFound: 0,
        emails: 0,
        problems: [`Hourly fill: ${describeError(error)}`],
      }))
    : null;
  const health = await checkHealth().catch(() => ["Health check failed to run."]);
  const found = [...new Set([...health, ...problems, ...drafts.errors, ...(filled?.problems ?? [])])];
  const now = new Date().toISOString();
  await saveRuntimeState({ lastRefreshAt: now, health: { checkedAt: now, problems: found.slice(0, 10) } });
  return {
    replies: emailReplies + conversationReplies + linkedinReplies,
    drafted: drafts.drafted,
    closed: drafts.closed,
    filled: filled && { sourced: filled.sourced, researched: filled.researched, enriched: filled.enriched, peopleFound: filled.peopleFound, emails: filled.emails },
    problems: found,
  };
}

// ── Keeping the CRM full ─────────────────────────────────────────────────────
// Between visits the hourly job sources companies into each category from its
// audience, researches them, looks up size and funding for good fits, finds
// people at those with nobody to write to (YC founder pages, Apollo search and
// a web search; LinkedIn searches stay on the owner's click) and looks up
// verified emails for the best-ranked deciders and champions
// (settings.dailyApolloLookups a day). Bounded per run and per day. It never
// enrolls or contacts anyone.
const RESEARCH_PER_RUN = 8;
const EXA_COMPANIES_PER_DAY = 25;
const PEOPLE_PER_RUN = 4;
const APOLLO_COMPANIES_PER_DAY = 10;

export async function fillPipeline(deadline: number) {
  const database = getDatabase();
  const done = { sourced: 0, researched: 0, enriched: 0, peopleFound: 0, emails: 0 };
  const problems: string[] = [];
  const inTime = () => Date.now() < deadline;
  const stamp = (key: string) => sql`${companies.metadata} || ${JSON.stringify({ [key]: new Date().toISOString() })}::jsonb`;
  const state = await loadRuntimeState();

  // A little under a day, so an hourly job lands on each audience daily.
  const sourcedAt = { ...state.sourcedAt };
  const audiences = await database
    .select({ id: categories.id, name: categories.name, description: categories.description, audience: categories.audience })
    .from(categories)
    .where(and(eq(categories.active, true), isNotNull(categories.audience)));
  const exaKey = await loadApiKey("exa");
  // Exa leaves out every domain on file, so each day's search brings new companies.
  const known = exaKey
    ? (await database.select({ domain: companies.domain }).from(companies).where(isNotNull(companies.domain)).orderBy(desc(companies.createdAt)).limit(1200))
        .map((row) => row.domain!)
    : [];
  for (const category of audiences) {
    const query = category.audience?.trim();
    const last = sourcedAt[category.id];
    if (!inTime() || !query || (last && Date.now() - Date.parse(last) < DAY - 60 * 60 * 1000)) continue;
    const found = await searchYcDirectory({ query, limit: 40 });
    if (!found.companies.length && found.warnings[0]) problems.push(`Sourcing for ${category.name}: ${found.warnings[0]}`);
    else done.sourced += (await ingest(found, { categoryId: category.id })).newCompanies;
    if (exaKey) {
      try {
        const fromExa = await exaFindCompanies({
          apiKey: exaKey,
          // The audience's product phrases, not the persona's pain: "running Mac
          // CI" finds Mac CI vendors, "whose own product is ios, macos…" app makers.
          query: `Startups and small companies (under 200 people) whose own product is ${query}`,
          limit: EXA_COMPANIES_PER_DAY,
          excludeDomains: known,
        });
        done.sourced += (await ingest(fromExa, { categoryId: category.id })).newCompanies;
        known.unshift(...fromExa.companies.flatMap((company) => (company.domain ? [company.domain] : [])));
      } catch (error) {
        problems.push(`Exa sourcing for ${category.name}: ${describeError(error)}`);
      }
    }
    sourcedAt[category.id] = new Date().toISOString();
    await saveRuntimeState({ sourcedAt });
  }

  // Strongest signals first; a fit whose research failed waits a day. Each
  // fit is researched against its own project's pitch.
  const unresearched = await database
    .select({ companyId: fits.companyId, projectId: fits.projectId, metadata: fits.metadata })
    .from(fits)
    .where(
      and(
        isNull(fits.researchedAt),
        ne(fits.status, "archived"),
        sql`coalesce((${fits.metadata}->>'researchTriedAt')::timestamptz, 'epoch') < now() - interval '1 day'`,
      ),
    )
    .orderBy(sql`(select max(s.strength) from signals s where s.company_id = "fits"."company_id") desc nulls last`, desc(fits.createdAt))
    .limit(RESEARCH_PER_RUN);
  for (const { companyId, projectId } of unresearched) {
    if (!inTime()) break;
    await database
      .update(fits)
      .set({ metadata: sql`${fits.metadata} || ${JSON.stringify({ researchTriedAt: new Date().toISOString() })}::jsonb` })
      .where(and(eq(fits.companyId, companyId), eq(fits.projectId, projectId)));
    try {
      await researchCompanyById(companyId, projectId);
      done.researched += 1;
    } catch (error) {
      problems.push(`Research: ${describeError(error)}`);
    }
  }

  // Enrichment and people search serve every project a company fits.
  const goodFit = sql`exists (select 1 from fits f where f.company_id = "companies"."id" and f.score >= ${FIT_FOR_PEOPLE} and f.status <> 'archived')`;
  const bestFit = sql`(select max(f.score) from fits f where f.company_id = "companies"."id" and f.status <> 'archived') desc nulls last`;
  const today = new Date().toISOString().slice(0, 10);
  const apolloKey = await loadApiKey("apollo");
  let companyLookups = state.apolloCompanyLookups?.day === today ? state.apolloCompanyLookups.count : 0;
  if (apolloKey && companyLookups < APOLLO_COMPANIES_PER_DAY && inTime()) {
    const unenriched = await database
      .select({ id: companies.id })
      .from(companies)
      .where(and(goodFit, isNotNull(companies.domain), isNull(companies.enrichedAt)))
      .orderBy(bestFit)
      .limit(APOLLO_COMPANIES_PER_DAY - companyLookups);
    for (const { id } of unenriched) {
      if (!inTime()) break;
      companyLookups += 1;
      await saveRuntimeState({ apolloCompanyLookups: { day: today, count: companyLookups } });
      try {
        await enrichCompany(id);
        done.enriched += 1;
      } catch (error) {
        problems.push(`Apollo company lookup: ${describeError(error)}`);
        break;
      }
    }
  }

  // Good fits with no decider or champion to write to by email or LinkedIn.
  const { searchable: needPeople } = await companiesShortOfPeople({});
  for (const id of needPeople.slice(0, PEOPLE_PER_RUN)) {
    if (!inTime()) break;
    try {
      const result = await findPeopleForCompany(id, { linkedin: false });
      done.peopleFound += result.added;
      problems.push(...result.notes.filter((note) => note.startsWith("Apollo") || note.startsWith("Exa")));
    } catch (error) {
      await database.update(companies).set({ metadata: stamp("peopleSearchedAt") }).where(eq(companies.id, id));
      problems.push(`Finding people: ${describeError(error)}`);
    }
  }

  const lookupsPerDay = (await loadSettings()).dailyApolloLookups;
  let lookups = state.apolloLookups?.day === today ? state.apolloLookups.count : 0;
  if (lookups < lookupsPerDay && inTime() && apolloKey) {
    const candidates = await database
      .select({ person: people, company: companies })
      .from(people)
      .innerJoin(companies, eq(companies.id, people.companyId))
      .where(
        and(
          eq(people.stage, "new"),
          isNotNull(companies.domain),
          goodFit,
          or(isNull(people.emailStatus), eq(people.emailStatus, "guessed")),
          sql`${people.metadata}->>'apolloCheckedAt' is null`,
          sql`coalesce(${people.metadata}->>'apolloHasEmail', 'true') <> 'false'`,
          // Held back as already in touch: not a cold prospect, no lookup needed.
          sql`(${people.metadata}->'inTouch' is null or ${people.metadata}->>'inTouchOverride' = 'true')`,
        ),
      )
      .limit(300);
    const candidateFits = await loadFits(candidates.map((row) => row.company.id));
    const best = candidates
      .map((row) => ({ id: row.person.id, rank: rankPerson(rankInputFor(row.person, row.company, fitView(pickFit(candidateFits.get(row.company.id), null)))) }))
      .filter((row) => row.rank.stakeholder === "decider" || row.rank.stakeholder === "champion")
      .sort((a, b) => b.rank.score - a.rank.score);
    for (const { id } of best) {
      if (lookups >= lookupsPerDay || !inTime()) break;
      lookups += 1;
      await saveRuntimeState({ apolloLookups: { day: today, count: lookups } });
      try {
        if (await revealEmail(id)) done.emails += 1;
      } catch (error) {
        problems.push(`Apollo email lookup: ${describeError(error)}`);
        break;
      }
    }
  }

  await saveRuntimeState({ lastFill: { at: new Date().toISOString(), ...done } });
  return { ...done, problems: [...new Set(problems)] };
}

// Everything sending and reply detection depend on, checked on every refresh
// (hourly) so a broken piece shows on Today instead of surfacing at send time.
async function checkHealth(): Promise<string[]> {
  const problems: string[] = [];
  try {
    const gmail = await GmailClient.load();
    if (!gmail) problems.push("Gmail isn't connected, so emails can't send and replies aren't seen. Connect it in Settings.");
    else await gmail.verify();
  } catch (error) {
    problems.push(`Gmail stopped working (${describeError(error)}). Reconnect it in Settings.`);
  }
  const config = workerConfig();
  if (config) {
    try {
      const status = await new LinkedinClient(config).status();
      if (!status.linkedin.signedIn) problems.push("LinkedIn is signed out. Sign in again in Settings.");
      if (status.home && !status.home.online) {
        problems.push("The home connection (Jetson) is offline, so LinkedIn actions are waiting.");
      }
    } catch (error) {
      problems.push(`The LinkedIn browser worker isn't answering (${describeError(error)}).`);
    }
  }
  const database = getDatabase();
  const [stuck] = await database
    .select({ value: sql<number>`count(*)::int` })
    .from(messages)
    .where(
      and(
        eq(messages.status, "sending"),
        inArray(messages.channel, LINKEDIN_CHANNELS),
        lte(messages.sentAt, new Date(Date.now() - 3 * 60 * 60 * 1000)),
      ),
    );
  if (stuck?.value) {
    problems.push(`${stuck.value} LinkedIn ${stuck.value === 1 ? "action has" : "actions have"} been queued for over 3 hours.`);
  }
  const { linkedinConversationsAt } = await loadRuntimeState();
  if (config && (!linkedinConversationsAt || !Number.isFinite(Date.parse(linkedinConversationsAt)))) {
    problems.push("The LinkedIn inbox hasn't been read successfully yet, so LinkedIn replies and conversations may be missed.");
  } else if (config && linkedinConversationsAt && Date.now() - Date.parse(linkedinConversationsAt) > 2 * DAY) {
    problems.push("The LinkedIn inbox hasn't been read in over 2 days, so LinkedIn replies and conversations may be missed.");
  }
  return problems;
}

// Drizzle wraps driver errors as "Failed query: <sql>"; the cause is the part
// worth showing.
async function campaignProduct(campaignId: string | null) {
  const [campaign] = campaignId ? await getDatabase().select({ projectId: campaigns.projectId }).from(campaigns).where(eq(campaigns.id, campaignId)).limit(1) : [];
  return (await loadProducts())(campaign?.projectId);
}

function describeError(error: unknown): string {
  if (!(error instanceof Error)) return "drafting failed";
  const cause = error.cause instanceof Error ? error.cause.message : null;
  return (cause ?? error.message).slice(0, 200);
}
