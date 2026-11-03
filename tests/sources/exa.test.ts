import { exaFindCompanies, exaFindPeople } from "@/lib/sources/exa";

import { fakeFetch, json } from "./fake-fetch";

const company = (name: string, extra: Record<string, unknown> = {}) => ({
  id: "e1",
  type: "company",
  version: 1,
  properties: {
    name,
    foundedYear: 2021,
    description: `${name} builds an iOS app.`,
    workforce: { total: 34 },
    headquarters: { address: null, city: "Austin", postalCode: null, country: "United States" },
    financials: null,
    webTraffic: null,
    research: null,
    ...extra,
  },
});

const person = (name: string, jobs: { title: string; company: string; to?: string }[]) => ({
  id: "p1",
  type: "person",
  version: 1,
  properties: {
    name,
    firstName: name.split(" ")[0],
    lastName: name.split(" ").slice(1).join(" "),
    location: "San Francisco, California",
    workHistory: jobs.map((job) => ({ title: job.title, location: null, dates: { from: "2023-01", to: job.to ?? null }, company: { id: null, name: job.company } })),
    educationHistory: [],
    research: null,
  },
});

describe("exa", () => {
  it("finds companies, leaving out the domains on file", async () => {
    const fetch = fakeFetch((url, init) => {
      expect(url.toString()).toBe("https://api.exa.ai/search");
      expect(new Headers(init?.headers).get("x-api-key")).toBe("key-123");
      expect(JSON.parse(String(init?.body))).toMatchObject({
        query: "Teams shipping iOS apps",
        category: "company",
        numResults: 3,
        excludeDomains: ["known.dev"],
      });
      return json({
        results: [
          { url: "https://www.acme.io/", title: "Acme | Home", entities: [company("Acme")] },
          // No profile record: the page title and highlight stand in.
          { url: "https://beta.app/about", title: "Beta — Mac CI for teams", highlights: ["Beta runs your Xcode builds."] },
          // A platform page, not a company site.
          { url: "https://www.linkedin.com/company/gamma", title: "Gamma" },
          { url: "https://known.dev", title: "Known" },
          { url: "https://acme.io/pricing", title: "Acme pricing" },
        ],
      });
    });
    const found = await exaFindCompanies({ apiKey: "key-123", query: "Teams shipping iOS apps", limit: 3, excludeDomains: ["https://www.known.dev"], fetch });
    expect(found.companies.map(({ signals, ...rest }) => ({ ...rest, signal: signals[0]?.dedupeKey }))).toEqual([
      {
        name: "Acme",
        domain: "acme.io",
        website: "https://acme.io",
        description: "Acme builds an iOS app.",
        location: "Austin, United States",
        teamSize: 34,
        people: [],
        signal: "exa:acme.io",
      },
      { name: "Beta", domain: "beta.app", website: "https://beta.app", description: "Beta runs your Xcode builds.", people: [], signal: "exa:beta.app" },
    ]);
  });

  it("keeps only people whose current job is at the company", async () => {
    const fetch = fakeFetch((_url, init) => {
      expect(JSON.parse(String(init?.body))).toMatchObject({ query: "CTO, Head of Mobile at Acme (acme.io)", category: "people" });
      return json({
        results: [
          { url: "https://www.linkedin.com/in/ada", title: "Ada Lovelace", entities: [person("Ada Lovelace", [{ title: "CTO", company: "Acme, Inc." }])] },
          // Left Acme for somewhere else.
          {
            url: "https://www.linkedin.com/in/bob",
            title: "Bob Byte",
            entities: [person("Bob Byte", [{ title: "Head of Mobile", company: "Acme", to: "2025-06" }, { title: "CTO", company: "Other Co" }])],
          },
          // No profile record: the LinkedIn page title.
          { url: "https://linkedin.com/in/cy", title: "Cy Coder - Head of Mobile - Acme | LinkedIn" },
          { url: "https://linkedin.com/in/dee", title: "Dee Dev - iOS Lead - Elsewhere | LinkedIn" },
          // Not a profile.
          { url: "https://acme.io/team", title: "Our team", entities: [person("Eve Eng", [{ title: "CTO", company: "Acme" }])] },
          { url: "https://linkedin.com/in/fay", title: "Fay", entities: [person("Fay", [{ title: "Founder", company: "Acme" }])] },
          // A company whose name merely starts with "Acme".
          { url: "https://linkedin.com/in/gil", title: "Gil Ross", entities: [person("Gil Ross", [{ title: "CTO", company: "Acme Robotics" }])] },
          { url: "https://linkedin.com/in/hal", title: "Hal Ito", entities: [person("Hal Ito", [{ title: "Founder", company: "Acme Labs (YC S24)" }])] },
        ],
      });
    });
    const people = await exaFindPeople({ apiKey: "k", company: { name: "Acme", domain: "acme.io" }, titles: ["CTO", "Head of Mobile"], fetch });
    expect(people).toEqual([
      { name: "Ada Lovelace", title: "CTO", linkedinUrl: "https://www.linkedin.com/in/ada", location: "San Francisco, California" },
      { name: "Cy Coder", title: "Head of Mobile", linkedinUrl: "https://linkedin.com/in/cy" },
      { name: "Hal Ito", title: "Founder", linkedinUrl: "https://linkedin.com/in/hal", location: "San Francisco, California" },
    ]);
  });

  it("keeps no one when more people match than the company has staff", async () => {
    const cto = (n: number) => ({ url: `https://linkedin.com/in/cto-${n}`, title: "x", entities: [person(`Cto Number${n}`, [{ title: "CTO", company: "Neural" }])] });
    const fetch = fakeFetch(() => json({ results: [cto(1), cto(2), cto(3), cto(4)] }));
    await expect(exaFindPeople({ apiKey: "k", company: { name: "Neural", teamSize: 1 }, titles: ["CTO"], fetch })).resolves.toEqual([]);
    await expect(exaFindPeople({ apiKey: "k", company: { name: "Neural", teamSize: 30 }, titles: ["CTO"], fetch })).resolves.toHaveLength(4);
  });

  it("throws a safe error with the status only", async () => {
    const fetch = fakeFetch(() => json({ error: "bad key key-123" }, 401));
    await expect(exaFindPeople({ apiKey: "key-123", company: { name: "Acme" }, titles: [], fetch })).rejects.toThrow(/^Exa people search failed \(HTTP 401\)$/);
  });
});
