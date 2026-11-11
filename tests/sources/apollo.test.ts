import { apolloCompanyFacts, apolloFindPeople, apolloRevealEmail } from "@/lib/sources/apollo";

import { fakeFetch, json } from "./fake-fetch";

describe("apollo", () => {
  it("searches people by domain and maps them", async () => {
    const fetch = fakeFetch((url, init) => {
      expect(url.toString()).toBe("https://api.apollo.io/api/v1/mixed_people/api_search");
      expect(new Headers(init?.headers).get("x-api-key")).toBe("key-123");
      expect(JSON.parse(String(init?.body))).toMatchObject({ q_organization_domains_list: ["acme.io"], per_page: 2 });
      return json({
        people: [
          { name: "Ada Lovelace", title: "CTO", linkedin_url: "http://www.linkedin.com/in/ada" },
          // What api_search really returns: first name, hidden last name, an id.
          { id: "5f1b2c3d4e5f60718293a4b5", first_name: "Bob", last_name_obfuscated: "Bu***r", title: "Head of Mobile", has_email: true },
          { title: "nameless" },
        ],
      });
    });
    const people = await apolloFindPeople({ apiKey: "key-123", domain: "https://www.acme.io", limit: 2, fetch });
    expect(people).toEqual([
      { name: "Ada Lovelace", title: "CTO", linkedinUrl: "http://www.linkedin.com/in/ada" },
      { name: "Bob", title: "Head of Mobile", apolloId: "5f1b2c3d4e5f60718293a4b5", apolloHasEmail: true },
    ]);
  });

  it("throws a safe error with the status only", async () => {
    const fetch = fakeFetch(() => json({ error: "invalid key key-123" }, 401));
    const error = await apolloFindPeople({ apiKey: "key-123", domain: "acme.io", fetch }).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("Apollo people search failed (HTTP 401)");
  });

  it("reveals only real, available emails", async () => {
    const respond = (person: unknown) => fakeFetch(() => json({ person }));
    await expect(apolloRevealEmail({ apiKey: "k", name: "Ada", domain: "acme.io", fetch: respond({ email: "ada@acme.io", email_status: "verified" }) })).resolves.toEqual({ email: "ada@acme.io" });
    await expect(apolloRevealEmail({ apiKey: "k", name: "Ada", fetch: respond({ email: "ada@acme.io", email_status: "unavailable" }) })).resolves.toEqual({});
    await expect(apolloRevealEmail({ apiKey: "k", name: "Ada", fetch: respond({ email: "email_not_unlocked@domain.com" }) })).resolves.toEqual({});
    await expect(apolloRevealEmail({ apiKey: "k", name: "Ada", fetch: respond(null) })).resolves.toBeUndefined();
  });

  it("looks up by Apollo id when it has one, and returns the full name", async () => {
    const fetch = fakeFetch((url, init) => {
      const request = new URL(url.toString());
      expect(request.pathname).toBe("/api/v1/people/match");
      expect(Object.fromEntries(request.searchParams)).toEqual({ id: "5f1b2c3d4e5f60718293a4b5", reveal_personal_emails: "false" });
      expect(init?.method).toBe("POST");
      expect(init?.body).toBeUndefined();
      return json({
        person: { first_name: "Bob", last_name: "Builder", email: "bob@acme.io", email_status: "verified", linkedin_url: "https://www.linkedin.com/in/bob" },
      });
    });
    await expect(apolloRevealEmail({ apiKey: "k", name: "Bob", apolloId: "5f1b2c3d4e5f60718293a4b5", domain: "acme.io", fetch })).resolves.toEqual({
      email: "bob@acme.io",
      name: "Bob Builder",
      linkedinUrl: "https://www.linkedin.com/in/bob",
    });
  });

  it("encodes name, domain and LinkedIn enrichment parameters in the query", async () => {
    const fetch = fakeFetch((url, init) => {
      expect(Object.fromEntries(new URL(url.toString()).searchParams)).toEqual({
        name: "Ada Lovelace",
        domain: "acme.io",
        linkedin_url: "https://www.linkedin.com/in/ada?x=1&y=2",
        reveal_personal_emails: "false",
      });
      expect(init?.body).toBeUndefined();
      return json({ person: null });
    });
    await expect(apolloRevealEmail({ apiKey: "k", name: "Ada Lovelace", domain: "https://www.acme.io", linkedinUrl: "https://www.linkedin.com/in/ada?x=1&y=2", fetch })).resolves.toBeUndefined();
  });

  it("reads size and funding for a company, keeping only what's real", async () => {
    const fetch = fakeFetch((url, init) => {
      expect(url.toString()).toBe("https://api.apollo.io/api/v1/organizations/enrich?domain=acme.io");
      expect(init?.method).toBe("GET");
      return json({
        organization: {
          estimated_num_employees: 140,
          // What Apollo really sends: a count per department, zero when it doesn't know.
          departmental_head_count: { engineering: 38, sales: 0 },
          organization_headcount_twelve_month_growth: 0.215,
          latest_funding_stage: "Series B",
          latest_funding_round_date: "2026-03-01T00:00:00.000+00:00",
          total_funding: 42000000,
          annual_revenue_printed: "12M",
          founded_year: 2019,
          industry: "computer software",
          city: "Austin",
          state: "Texas",
          country: "United States",
          linkedin_url: "http://www.linkedin.com/company/acme",
          funding_events: [
            { date: "2024-01-10T00:00:00.000+00:00", type: "Seed", amount: 4000000, investors: "Angel Fund" },
            { date: "2026-03-01T00:00:00.000+00:00", type: "Series B", amount: 30000000, investors: "Example Ventures" },
            { investors: "nothing else" },
            "junk",
          ],
        },
      });
    });
    await expect(apolloCompanyFacts({ apiKey: "k", domain: "https://www.acme.io/about", fetch })).resolves.toEqual({
      employees: 140,
      engineers: 38,
      headcountGrowth12m: 21.5,
      fundingStage: "Series B",
      fundingDate: "2026-03-01T00:00:00.000Z",
      totalFunding: 42000000,
      revenue: "12M",
      foundedYear: 2019,
      industry: "computer software",
      location: "Austin, Texas, United States",
      linkedinUrl: "http://www.linkedin.com/company/acme",
      fundingEvents: [
        { date: "2026-03-01T00:00:00.000Z", type: "Series B", amount: 30000000, investors: "Example Ventures" },
        { date: "2024-01-10T00:00:00.000Z", type: "Seed", amount: 4000000, investors: "Angel Fund" },
      ],
    });
  });

  it("returns nothing for an unknown company and tolerates odd fields", async () => {
    await expect(apolloCompanyFacts({ apiKey: "k", domain: "acme.io", fetch: fakeFetch(() => json({ organization: null })) })).resolves.toBeUndefined();
    const odd = fakeFetch(() => json({ organization: { estimated_num_employees: "lots", departmental_head_count: { engineering: 0 }, founded_year: 12 } }));
    await expect(apolloCompanyFacts({ apiKey: "k", domain: "acme.io", fetch: odd })).resolves.toEqual({ fundingEvents: [] });
    const error = await apolloCompanyFacts({ apiKey: "key-123", domain: "acme.io", fetch: fakeFetch(() => json({ error: "no credits key-123" }, 422)) }).catch((e: Error) => e);
    expect((error as Error).message).toBe("Apollo company lookup failed (HTTP 422)");
  });

  it("explains exhausted credits without exposing Apollo's response or credentials", async () => {
    const fetch = fakeFetch(() => json({ error: "You have insufficient credits! <a>Upgrade</a> private-key" }, 422));
    const message = "Apollo credits are exhausted. Add credits in Apollo to resume email and company lookups.";
    await expect(apolloCompanyFacts({ apiKey: "private-key", domain: "acme.io", fetch })).rejects.toThrow(message);
    await expect(apolloRevealEmail({ apiKey: "private-key", name: "Ada Lovelace", domain: "acme.io", fetch })).rejects.toThrow(message);
  });
});
