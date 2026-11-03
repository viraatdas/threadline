// Exa's search API (exa.ai): companies that match a description, and the
// public profiles of people in given roles at one company. Errors carry the
// HTTP status only — never the response body or the API key.
import { z } from "zod";

import { normalizeDomain } from "./domain";
import type { FetchLike, FindResult, FoundCompany, FoundPerson } from "./types";
import { clip, describeFetchError, httpUrl, isUrlOnHost } from "./util";

const ENDPOINT = "https://api.exa.ai/search";
const TIMEOUT_MS = 25_000;
// Exa accepts up to 1,200 domains to leave out.
const MAX_EXCLUDED = 1200;

const text = z.string().nullish().catch(undefined);
const resultSchema = z.object({
  url: z.string(),
  title: text,
  highlights: z.array(z.string()).nullish().catch(undefined),
  entities: z.array(z.unknown()).nullish().catch(undefined),
});
const searchSchema = z.object({ results: z.array(z.unknown()).nullish() });
const companyEntitySchema = z.object({
  type: z.literal("company"),
  properties: z.object({
    name: text,
    description: text,
    workforce: z.object({ total: z.number().int().nonnegative().max(10_000_000).nullish().catch(undefined) }).nullish().catch(undefined),
    headquarters: z.object({ city: text, country: text }).nullish().catch(undefined),
  }),
});
const personEntitySchema = z.object({
  type: z.literal("person"),
  properties: z.object({
    name: text,
    location: text,
    workHistory: z
      .array(
        z.object({
          title: text,
          dates: z.object({ to: text }).nullish().catch(undefined),
          company: z.object({ name: text }).nullish().catch(undefined),
        }),
      )
      .nullish()
      .catch(undefined),
  }),
});

async function search(apiKey: string, body: Record<string, unknown>, fetchImpl: FetchLike, label: string) {
  let res: Response;
  try {
    res = await fetchImpl(ENDPOINT, {
      method: "POST",
      headers: { "x-api-key": apiKey, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw new Error(`Exa ${label} ${describeFetchError(error)}`);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`Exa ${label} failed (HTTP ${res.status})`);
  }
  const data: unknown = await res.json().catch(() => {
    throw new Error(`Exa ${label} returned invalid JSON`);
  });
  const parsed = searchSchema.safeParse(data);
  if (!parsed.success) return [];
  return (parsed.data.results ?? []).flatMap((raw) => {
    const result = resultSchema.safeParse(raw);
    return result.success ? [result.data] : [];
  });
}

function entityOf<T extends z.ZodTypeAny>(entities: unknown[] | null | undefined, schema: T): z.infer<T> | undefined {
  for (const entity of entities ?? []) {
    const parsed = schema.safeParse(entity);
    if (parsed.success) return parsed.data;
  }
  return undefined;
}

// "Acme — CI for iOS teams" or "Acme | Home" → "Acme".
const siteName = (title: string | null | undefined) => clip(title?.split(/\s+[|–—:-]\s+/)[0], 120);

/**
 * Companies matching a plain-language description, leaving out the domains
 * already on file so each run brings new ones. One search request.
 */
export async function exaFindCompanies(options: {
  apiKey: string;
  query: string;
  limit?: number;
  excludeDomains?: string[];
  fetch?: FetchLike;
}): Promise<FindResult> {
  const query = clip(options.query, 500);
  if (!query) return { source: "exa", companies: [], warnings: [] };
  const excluded = [...new Set((options.excludeDomains ?? []).map((domain) => normalizeDomain(domain)).filter((d): d is string => Boolean(d)))];
  const results = await search(
    options.apiKey,
    {
      query,
      type: "auto",
      category: "company",
      numResults: Math.max(1, Math.min(options.limit ?? 25, 100)),
      ...(excluded.length ? { excludeDomains: excluded.slice(0, MAX_EXCLUDED) } : {}),
      contents: { highlights: { maxCharacters: 400 } },
    },
    options.fetch ?? fetch,
    "company search",
  );

  const companies: FoundCompany[] = [];
  const seen = new Set(excluded);
  for (const result of results) {
    const website = httpUrl(result.url);
    const domain = normalizeDomain(website);
    if (!website || !domain || seen.has(domain)) continue;
    seen.add(domain);
    const entity = entityOf(result.entities, companyEntitySchema)?.properties;
    const name = clip(entity?.name, 120) ?? siteName(result.title);
    if (!name) continue;
    const description = clip(entity?.description ?? result.highlights?.[0], 600);
    const location = clip([entity?.headquarters?.city, entity?.headquarters?.country].filter(Boolean).join(", "), 120);
    const teamSize = entity?.workforce?.total ?? undefined;
    companies.push({
      name,
      domain,
      website: `https://${domain}`,
      ...(description ? { description } : {}),
      ...(location ? { location } : {}),
      ...(teamSize ? { teamSize } : {}),
      signals: [
        {
          kind: "website",
          title: `Matches "${clip(query, 80)}"`,
          ...(description ? { detail: clip(description, 300) } : {}),
          url: website,
          strength: 1,
          dedupeKey: `exa:${domain}`,
        },
      ],
      people: [],
    });
  }
  return { source: "exa", companies, warnings: [] };
}

// The name without legal suffixes or asides: "Acme Labs, Inc. (YC S24)" → "acme".
// Not a prefix match: "Neural" isn't "Neural Magic".
const SUFFIXES = new Set(
  "inc llc ltd limited gmbh co corp corporation company labs lab technologies technology software hq io ai app apps group international sa ag bv oy ab plc pty srl sas".split(" "),
);
const coreName = (value: string) => {
  const words = value.toLowerCase().replace(/\([^)]*\)/g, " ").split(/[^a-z0-9]+/).filter(Boolean);
  while (words.length > 1 && SUFFIXES.has(words.at(-1)!)) words.pop();
  return words.join("");
};
const sameCompany = (a: string, b: string) => {
  const name = coreName(a);
  return name.length >= 2 && name === coreName(b);
};
const fullName = (name: string) => name.trim().split(/\s+/).length >= 2;

/**
 * People at one company in the given roles, from public profiles. Only
 * someone whose current job is at this company is kept, with that job's
 * title. One search request.
 */
export async function exaFindPeople(options: {
  apiKey: string;
  company: { name: string; domain?: string | null; teamSize?: number | null };
  titles: string[];
  limit?: number;
  fetch?: FetchLike;
}): Promise<FoundPerson[]> {
  const company = clip(options.company.name, 120);
  if (!company) return [];
  const titles = options.titles.length ? options.titles.slice(0, 6) : ["founder", "CTO", "head of engineering"];
  const domain = normalizeDomain(options.company.domain);
  const results = await search(
    options.apiKey,
    {
      query: `${titles.join(", ")} at ${company}${domain ? ` (${domain})` : ""}`,
      type: "auto",
      category: "people",
      numResults: Math.max(1, Math.min(options.limit ?? 10, 25)),
    },
    options.fetch ?? fetch,
    "people search",
  );

  const people: FoundPerson[] = [];
  const seen = new Set<string>();
  for (const result of results) {
    const profile = httpUrl(result.url);
    if (!profile || !isUrlOnHost(profile, "linkedin.com") || !/\/in\/[^/?#]+/.test(profile)) continue;
    const entity = entityOf(result.entities, personEntitySchema)?.properties;
    let name = clip(entity?.name, 120);
    let title: string | undefined;
    if (entity) {
      const current = (entity.workHistory ?? []).find((job) => !job.dates?.to && job.company?.name && sameCompany(job.company.name, company));
      if (!current) continue;
      title = clip(current.title, 120);
    } else {
      // Without a profile record, the page title: "Jane Doe - CTO - Acme | LinkedIn".
      const parts = (result.title ?? "").replace(/\s*\|\s*LinkedIn\s*$/i, "").split(/\s+[-–—]\s+/);
      if (parts.length < 3 || !sameCompany(parts.at(-1)!, company)) continue;
      name = clip(parts[0], 120);
      title = clip(parts.slice(1, -1).join(" - "), 120);
    }
    if (!name || !fullName(name) || seen.has(profile)) continue;
    seen.add(profile);
    const location = clip(entity?.location, 120);
    people.push({ name, ...(title ? { title } : {}), linkedinUrl: profile, ...(location ? { location } : {}) });
  }
  // More people "at Neural" than Neural has staff: other companies share the
  // name, and there's no telling which, if any, of them work here.
  const staff = options.company.teamSize;
  if (staff && people.length > Math.max(2, staff * 2)) return [];
  return people;
}
