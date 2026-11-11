// Optional Apollo.io lookups. Errors use our own messages — never the
// response body or the API key.
import { z } from "zod";

import { normalizeDomain } from "./domain";
import type { FetchLike, FoundPerson } from "./types";
import { clip, describeFetchError, httpUrl, isUrlOnHost, isValidEmail } from "./util";

const BASE = "https://api.apollo.io/api/v1";
const TIMEOUT_MS = 12_000;

export const DEFAULT_APOLLO_TITLES = [
  "founder",
  "cto",
  "ceo",
  "head of engineering",
  "vp engineering",
  "ios",
  "mobile",
  "platform",
  "devops",
  "infrastructure",
];

const apolloPersonSchema = z.object({
  id: z.string().nullish(),
  has_email: z.boolean().nullish(),
  name: z.string().nullish(),
  first_name: z.string().nullish(),
  last_name: z.string().nullish(),
  title: z.string().nullish(),
  linkedin_url: z.string().nullish(),
  twitter_url: z.string().nullish(),
});
const searchSchema = z.object({ people: z.array(z.unknown()).nullish() });
const matchSchema = z.object({
  person: z
    .object({
      email: z.string().nullish(),
      email_status: z.string().nullish(),
      name: z.string().nullish(),
      first_name: z.string().nullish(),
      last_name: z.string().nullish(),
      linkedin_url: z.string().nullish(),
    })
    .nullish(),
});

async function post(path: string, apiKey: string, body: unknown, fetchImpl: FetchLike, label: string): Promise<unknown> {
  return request(`${BASE}${path}`, { method: "POST", body: JSON.stringify(body) }, apiKey, fetchImpl, label);
}

async function request(url: string, init: { method: "GET" | "POST"; body?: string }, apiKey: string, fetchImpl: FetchLike, label: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      ...init,
      headers: { "x-api-key": apiKey, "Content-Type": "application/json", Accept: "application/json", "Cache-Control": "no-cache" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw new Error(`Apollo ${label} ${describeFetchError(error)}`);
  }
  if (!res.ok) {
    if (res.status === 422) {
      const parsed = z.object({ error: z.string() }).safeParse(await res.json().catch(() => null));
      if (parsed.success && /insufficient credits/i.test(parsed.data.error)) {
        throw new Error("Apollo credits are exhausted. Add credits in Apollo to resume email and company lookups.");
      }
    }
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`Apollo ${label} failed (HTTP ${res.status})`);
  }
  return res.json().catch(() => {
    throw new Error(`Apollo ${label} returned invalid JSON`);
  });
}

export async function apolloFindPeople(options: {
  apiKey: string;
  domain: string;
  titles?: string[];
  limit?: number;
  fetch?: FetchLike;
}): Promise<FoundPerson[]> {
  const domain = normalizeDomain(options.domain);
  if (!domain) return [];
  const perPage = Math.max(1, Math.min(options.limit ?? 5, 25));
  const data = await post(
    "/mixed_people/api_search",
    options.apiKey,
    { q_organization_domains_list: [domain], person_titles: options.titles ?? DEFAULT_APOLLO_TITLES, per_page: perPage },
    options.fetch ?? fetch,
    "people search",
  );
  const parsed = searchSchema.safeParse(data);
  if (!parsed.success) return [];

  const people: FoundPerson[] = [];
  for (const raw of parsed.data.people ?? []) {
    const person = apolloPersonSchema.safeParse(raw);
    if (!person.success) continue;
    const p = person.data;
    const name = clip(p.name ?? [p.first_name, p.last_name].filter(Boolean).join(" "), 120);
    if (!name) continue;
    const title = clip(p.title, 120);
    const linkedinUrl = httpUrl(p.linkedin_url);
    const twitterUrl = httpUrl(p.twitter_url);
    const apolloId = p.id && /^[a-f0-9]{16,40}$/i.test(p.id) ? p.id : undefined;
    people.push({
      name,
      ...(title ? { title } : {}),
      ...(apolloId ? { apolloId } : {}),
      ...(typeof p.has_email === "boolean" ? { apolloHasEmail: p.has_email } : {}),
      ...(linkedinUrl && isUrlOnHost(linkedinUrl, "linkedin.com") ? { linkedinUrl } : {}),
      ...(twitterUrl && isUrlOnHost(twitterUrl, "twitter.com", "x.com") ? { twitterUrl } : {}),
    });
    if (people.length >= perPage) break;
  }
  return people;
}

// Looks a person up (one Apollo credit when it returns an email). By Apollo id
// when we have one, which is the only reliable way for people from its search:
// those come with first names only.
export async function apolloRevealEmail(options: {
  apiKey: string;
  name: string;
  apolloId?: string | undefined;
  domain?: string | undefined;
  linkedinUrl?: string | undefined;
  fetch?: FetchLike;
}): Promise<{ email?: string; name?: string; linkedinUrl?: string } | undefined> {
  const name = clip(options.name, 120);
  if (!name && !options.apolloId) return undefined;
  const domain = normalizeDomain(options.domain);
  const linkedinUrl = httpUrl(options.linkedinUrl);
  // Enrichment takes query parameters, unlike the search endpoint's JSON body.
  const params = new URLSearchParams({
    ...(options.apolloId
      ? { id: options.apolloId }
      : { ...(name ? { name } : {}), ...(domain ? { domain } : {}), ...(linkedinUrl ? { linkedin_url: linkedinUrl } : {}) }),
    reveal_personal_emails: "false",
  });
  const data = await request(
    `${BASE}/people/match?${params}`,
    { method: "POST" },
    options.apiKey,
    options.fetch ?? fetch,
    "people match",
  );
  const parsed = matchSchema.safeParse(data);
  if (!parsed.success || !parsed.data.person) return undefined;
  const person = parsed.data.person;
  const fullName = clip(person.name ?? [person.first_name, person.last_name].filter(Boolean).join(" "), 120);
  const profile = httpUrl(person.linkedin_url);
  const email = person.email?.trim().toLowerCase();
  // Apollo returns a placeholder address for emails the plan hasn't unlocked.
  const usable = isValidEmail(email) && !email.startsWith("email_not_unlocked@") && person.email_status !== "unavailable";
  return {
    ...(usable ? { email } : {}),
    ...(fullName ? { name: fullName } : {}),
    ...(profile && isUrlOnHost(profile, "linkedin.com") ? { linkedinUrl: profile } : {}),
  };
}

// ── Company facts ────────────────────────────────────────────────────────────
// Size and funding for one company (one Apollo credit per lookup).

export interface CompanyFacts {
  employees?: number;
  engineers?: number;
  headcountGrowth12m?: number;
  fundingStage?: string;
  fundingDate?: string;
  totalFunding?: number;
  revenue?: string;
  foundedYear?: number;
  industry?: string;
  location?: string;
  linkedinUrl?: string;
  fundingEvents: { date?: string; type?: string; amount?: number; investors?: string }[];
}

const count = z.number().int().nonnegative().max(10_000_000).nullish().catch(undefined);
const money = z.number().nonnegative().max(1e13).nullish().catch(undefined);
const organizationSchema = z.object({
  organization: z
    .object({
      estimated_num_employees: count,
      departmental_head_count: z.record(z.string(), z.unknown()).nullish().catch(undefined),
      organization_headcount_twelve_month_growth: z.number().nullish().catch(undefined),
      latest_funding_stage: z.string().nullish().catch(undefined),
      latest_funding_round_date: z.string().nullish().catch(undefined),
      total_funding: money,
      annual_revenue_printed: z.string().nullish().catch(undefined),
      founded_year: z.number().int().min(1800).max(2100).nullish().catch(undefined),
      industry: z.string().nullish().catch(undefined),
      city: z.string().nullish().catch(undefined),
      state: z.string().nullish().catch(undefined),
      country: z.string().nullish().catch(undefined),
      linkedin_url: z.string().nullish().catch(undefined),
      funding_events: z.array(z.unknown()).nullish().catch(undefined),
    })
    .nullish(),
});
const fundingEventSchema = z.object({
  date: z.string().nullish().catch(undefined),
  type: z.string().nullish().catch(undefined),
  amount: money,
  investors: z.string().nullish().catch(undefined),
});

const isoDate = (value: string | null | undefined) => {
  const time = value ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined;
};

export async function apolloCompanyFacts(options: { apiKey: string; domain: string; fetch?: FetchLike }): Promise<CompanyFacts | undefined> {
  const domain = normalizeDomain(options.domain);
  if (!domain) return undefined;
  const data = await request(
    `${BASE}/organizations/enrich?${new URLSearchParams({ domain })}`,
    { method: "GET" },
    options.apiKey,
    options.fetch ?? fetch,
    "company lookup",
  );
  const parsed = organizationSchema.safeParse(data);
  const org = parsed.success ? parsed.data.organization : undefined;
  if (!org) return undefined;
  const engineers = count.parse(org.departmental_head_count?.engineering);
  const growth = org.organization_headcount_twelve_month_growth;
  const location = clip([org.city, org.state, org.country].filter(Boolean).join(", "), 200);
  const linkedinUrl = httpUrl(org.linkedin_url);
  const events = (org.funding_events ?? [])
    .map((raw) => fundingEventSchema.safeParse(raw))
    .filter((event) => event.success)
    .map(({ data: event }) => {
      const date = isoDate(event.date);
      const type = clip(event.type, 60);
      const investors = clip(event.investors, 200);
      return { ...(date ? { date } : {}), ...(type ? { type } : {}), ...(event.amount ? { amount: event.amount } : {}), ...(investors ? { investors } : {}) };
    })
    .filter((event) => event.date || event.type)
    .sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""))
    .slice(0, 6);
  const fundingStage = clip(org.latest_funding_stage, 60);
  const fundingDate = isoDate(org.latest_funding_round_date);
  const revenue = clip(org.annual_revenue_printed, 20);
  const industry = clip(org.industry, 80);
  return {
    ...(org.estimated_num_employees ? { employees: org.estimated_num_employees } : {}),
    ...(engineers ? { engineers } : {}),
    // Apollo gives growth as a fraction (0.25 = +25%).
    ...(typeof growth === "number" && Number.isFinite(growth) ? { headcountGrowth12m: Math.round(growth * 1000) / 10 } : {}),
    ...(fundingStage ? { fundingStage } : {}),
    ...(fundingDate ? { fundingDate } : {}),
    ...(org.total_funding ? { totalFunding: Math.round(org.total_funding) } : {}),
    ...(revenue ? { revenue } : {}),
    ...(org.founded_year ? { foundedYear: org.founded_year } : {}),
    ...(industry ? { industry } : {}),
    ...(location ? { location } : {}),
    ...(linkedinUrl && isUrlOnHost(linkedinUrl, "linkedin.com") ? { linkedinUrl } : {}),
    fundingEvents: events,
  };
}
