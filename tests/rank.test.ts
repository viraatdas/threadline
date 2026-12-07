import { learnLifts, rankPerson, stakeholderOf } from "@/lib/rank";

const company = { name: "Acme", score: 80, hook: "Runs iOS builds on macos-14 runners", fitSummary: null, targetTitles: ["Head of Mobile"] };
const base = { title: null, email: null, emailStatus: null, linkedinUrl: null, twitterUrl: null, company, inTouch: false } as const;

describe("stakeholderOf", () => {
  it.each([
    ["Co-Founder & CEO", "decider"],
    ["CTO", "decider"],
    ["VP Engineering", "decider"],
    ["VP Sales", "other"],
    ["Chief Infrastructure Officer", "decider"],
    ["Chief Business Officer", "other"],
    ["Chief Marketing Officer", "other"],
    ["Head of Mobile Engineering", "champion"],
    ["iOS Lead", "champion"],
    ["Engineering Manager, Platform", "champion"],
    ["Senior iOS Engineer", "user"],
    ["DevOps Engineer", "user"],
    ["Head of Marketing", "other"],
    ["Recruiter", "other"],
    ["", "unknown"],
    [null, "unknown"],
  ])("%s → %s", (title, expected) => {
    expect(stakeholderOf(title)).toBe(expected);
  });
});

describe("rankPerson", () => {
  it("ranks a reachable decider at a strong fit above a hands-on engineer, and says why", () => {
    const cto = rankPerson({ ...base, title: "CTO", email: "cto@acme.dev", emailStatus: "found" });
    const engineer = rankPerson({ ...base, title: "iOS Engineer", email: "eng@acme.dev", emailStatus: "found" });
    expect(cto.score).toBe(80);
    expect(engineer.score).toBe(52);
    expect(cto.reasons).toEqual(["CTO: can decide on CI spend", "Acme fit 80: Runs iOS builds on macos-14 runners", "email found"]);
  });

  it("counts a title research named as close to a decider", () => {
    expect(rankPerson({ ...base, title: "Head of Mobile", linkedinUrl: "https://www.linkedin.com/in/x" })).toMatchObject({
      score: 57,
      reasons: ["Head of Mobile: a title research says buys here", expect.any(String), "LinkedIn only"],
    });
  });

  it("discounts the unreachable, the unresearched and the guessed", () => {
    expect(rankPerson({ ...base, title: "CTO" }).score).toBe(24);
    expect(rankPerson({ ...base, title: "CTO", twitterUrl: "https://x.com/cto" })).toMatchObject({ score: 48, reasons: [expect.any(String), expect.any(String), "X only"] });
    expect(rankPerson({ ...base, title: "CTO", email: "x@acme.dev", emailStatus: "guessed" }).score).toBe(64);
    const unresearched = rankPerson({ ...base, title: "CTO", email: "x@acme.dev", emailStatus: "found", company: { ...company, score: null } });
    expect(unresearched).toMatchObject({ score: 35, reasons: [expect.any(String), "Acme isn't researched yet", "email found"] });
  });

  it("counts someone fully reachable on the channel a campaign starts with", () => {
    const poster = { ...base, title: "CTO", twitterUrl: "https://x.com/cto" };
    expect(rankPerson(poster, {}, "x_dm")).toMatchObject({ score: 80, reasons: [expect.any(String), expect.any(String), "on X, where this campaign starts"] });
    expect(rankPerson(poster, {}, "email").score).toBe(48);
    expect(rankPerson({ ...base, title: "CTO", linkedinUrl: "https://www.linkedin.com/in/x" }, {}, "linkedin_invite").score).toBe(80);
    const slackCustomer = { ...base, title: "CTO", slackUrl: "https://exlagroup.slack.com/archives/C0CE47D4RNF" };
    expect(rankPerson(slackCustomer)).toMatchObject({ score: 72, reasons: [expect.any(String), expect.any(String), "Slack channel linked"] });
    expect(rankPerson(slackCustomer, {}, "slack")).toMatchObject({
      score: 80,
      reasons: [expect.any(String), expect.any(String), "on Slack, where this campaign starts"],
    });
  });

  it("applies what replies have taught, and says so", () => {
    const lifts = learnLifts([
      { key: "decider", contacted: 20, replied: 6 },
      { key: "user", contacted: 20, replied: 0 },
    ]);
    expect(lifts.decider).toMatchObject({ lift: 1.7, contacted: 20, replied: 6 });
    expect(lifts.user?.lift).toBe(0.5);
    const cto = rankPerson({ ...base, title: "CTO", email: "x@acme.dev", emailStatus: "found", company: { ...company, score: 50 } }, lifts);
    expect(cto.score).toBe(85);
    expect(cto.reasons).toContain("Decision makers reply 1.7× average so far (6/20)");
  });
});

describe("learnLifts", () => {
  it("stays neutral without replies and pulls small groups toward the average", () => {
    expect(learnLifts([{ key: "decider", contacted: 5, replied: 0 }])).toEqual({});
    const lifts = learnLifts([
      { key: "decider", contacted: 1, replied: 1 },
      { key: "user", contacted: 30, replied: 2 },
    ]);
    // One reply out of one would be a 15× lift raw; smoothing keeps it modest.
    expect(lifts.decider!.lift).toBeLessThan(2.1);
    expect(lifts.user!.lift).toBeGreaterThan(0.5);
  });
});

describe("persona stakeholders", () => {
  it("counts the titles the owner named for a persona like the ones research names", async () => {
    const { rankInputFor } = await import("@/lib/rank");
    const person = { title: "Head of Platform", email: "p@acme.dev", emailStatus: "found", linkedinUrl: null, twitterUrl: null, metadata: {} } as const;
    const fit = { score: 80, hook: null, fitSummary: null, targetTitles: [], personaTitles: [] };
    expect(rankPerson(rankInputFor(person, { name: "Acme" }, fit)).reasons[0]).toBe("Head of Platform: owns the build pain and can bring it to a decider");
    expect(rankPerson(rankInputFor(person, { name: "Acme" }, { ...fit, personaTitles: ["Head of Platform"] })).reasons[0]).toBe("Head of Platform: a title research says buys here");
  });
});
