import { fitNote, pickSources } from "@/lib/ai";
import { companyPipeline, describeFunding, formatMoney } from "@/lib/domain";
import { buildMime, messageText, stripQuoted } from "@/lib/gmail";
import { findResultSchema } from "@/lib/ingest";
import {
  LinkedinClient,
  normalizeLinkedinUrl,
  parseLinkedinAge,
  parseLinkedinTime,
  peopleFromSearch,
  postsFromActivity,
  postStrength,
  repliesFromInbox,
} from "@/lib/linkedin";
import { linkedinLoginInputSchema } from "@/lib/linkedin-login";
import { parseManualImport } from "@/lib/manual-import";

const decode = (raw: string) => Buffer.from(raw, "base64url").toString("utf8");

describe("reading email", () => {
  const b64 = (text: string) => Buffer.from(text).toString("base64url");

  it("keeps what they wrote and drops the quoted thread", () => {
    expect(stripQuoted("Sounds good, Tuesday?\n\nOn Mon, Nov 2, 2026 at 9:14 AM Viraat <v@exla.ai> wrote:\n> earlier text")).toBe("Sounds good, Tuesday?");
    expect(stripQuoted("Yes.\nOn Mon, Nov 2, 2026 at 9:14 AM Viraat\n<v@exla.ai> wrote:\n> earlier")).toBe("Yes.");
    expect(stripQuoted("Thanks\n-----Original Message-----\nFrom: x")).toBe("Thanks");
    expect(stripQuoted("Line one\n> quoted\nLine two")).toBe("Line one\nLine two");
  });

  it("reads the text part, else the HTML without tags", () => {
    expect(
      messageText({ mimeType: "multipart/alternative", parts: [{ mimeType: "text/plain", body: { data: b64("Plain hello") } }, { mimeType: "text/html", body: { data: b64("<p>HTML</p>") } }] }),
    ).toBe("Plain hello");
    expect(messageText({ mimeType: "text/html", body: { data: b64("<div>Hi&nbsp;there<br>Tom &amp; co</div><style>p{}</style>") } })).toBe("Hi there\nTom & co");
    expect(messageText(undefined)).toBe("");
  });
});

describe("buildMime", () => {
  it("builds a threaded plain-text message", () => {
    const mime = decode(
      buildMime({
        from: "viraat@exla.ai",
        fromName: "Viraat",
        to: "ada@acme.dev",
        toName: "Ada Lovelace",
        subject: "Re: mac ci",
        body: "Hi Ada,\nquick one.",
        inReplyTo: "<abc@mail.gmail.com>",
      }),
    );
    const [headers, body] = mime.split("\r\n\r\n");
    expect(headers).toContain('From: "Viraat" <viraat@exla.ai>');
    expect(headers).toContain('To: "Ada Lovelace" <ada@acme.dev>');
    expect(headers).toContain("In-Reply-To: <abc@mail.gmail.com>");
    expect(headers).toContain("References: <abc@mail.gmail.com>");
    expect(Buffer.from(body!.replace(/\r\n/g, ""), "base64").toString("utf8")).toBe("Hi Ada,\r\nquick one.");
  });

  it("cannot be header-injected through names or subjects", () => {
    const mime = decode(
      buildMime({
        from: "viraat@exla.ai",
        fromName: "Viraat",
        to: "ada@acme.dev",
        toName: 'Ada"\r\nBcc: evil@x.com',
        subject: "hello\r\nBcc: evil@x.com",
        body: "x",
      }),
    );
    const headerLines = mime.split("\r\n\r\n")[0]!.split("\r\n");
    expect(headerLines.some((line) => line.startsWith("Bcc:"))).toBe(false);
  });

  it("encodes non-ASCII subjects", () => {
    const mime = decode(buildMime({ from: "a@b.co", fromName: "Zoë", to: "c@d.co", subject: "Café ☕", body: "x" }));
    expect(mime).toContain(`Subject: =?UTF-8?B?${Buffer.from("Café ☕").toString("base64")}?=`);
    expect(mime).toContain("From: =?UTF-8?B?");
  });
});

describe("parseManualImport", () => {
  it("reads fields in any order and groups people by company", () => {
    const result = parseManualImport(
      [
        "Jane Doe, CTO, jane@acme.dev, linkedin.com/in/janedoe",
        "John Roe\tiOS Lead\tacme.dev",
        "beta.io",
        "Free Mailer, Founder, someone@gmail.com",
      ].join("\n"),
    );
    expect(result.companies.map((c) => c.domain)).toEqual(["acme.dev", "beta.io"]);
    expect(result.companies[0]!.people).toEqual([
      { name: "Jane Doe", title: "CTO", email: "jane@acme.dev", emailStatus: "found", linkedinUrl: "https://linkedin.com/in/janedoe" },
      { name: "John Roe", title: "iOS Lead" },
    ]);
    expect(result.warnings).toHaveLength(1);
  });
});

describe("linkedin helpers", () => {
  it("normalizes profile URLs so replies match enrolled people", () => {
    expect(normalizeLinkedinUrl("https://linkedin.com/in/JaneDoe/?trk=x")).toBe("https://www.linkedin.com/in/janedoe");
    expect(normalizeLinkedinUrl("not a url")).toBe("not a url");
  });

  it("keeps only plausible buyers with real profile URLs from a company search", () => {
    const people = peopleFromSearch({
      people: [
        { name: "A", profileUrl: "https://www.linkedin.com/in/a", headline: "Co-founder & CTO at Acme" },
        { name: "B", profileUrl: "https://www.linkedin.com/in/b", headline: "Account Executive" },
        { name: "C", profileUrl: "https://linkedin.com/in/C/", headline: "Senior iOS Engineer", location: "SF" },
        { name: "D", profileUrl: "https://www.linkedin.com/company/acme", headline: "Head of Platform" },
        { bogus: true },
      ],
    });
    expect(people.map((p) => p.name)).toEqual(["A", "C"]);
    expect(people[1]).toMatchObject({ location: "SF", linkedinUrl: "https://www.linkedin.com/in/c" });
    expect(peopleFromSearch(null)).toEqual([]);
  });

  it("reads replies from an inbox-check run", () => {
    expect(
      repliesFromInbox({
        conversations: [
          { name: "Ada Founder", lastMessageFromThem: true, preview: "Sounds good, let's talk", when: "2:14 PM" },
          { name: "Bo", lastMessageFromThem: false, preview: "You: hey" },
          { name: 7 },
        ],
      }),
    ).toEqual([{ name: "Ada Founder", preview: "Sounds good, let's talk", when: "2:14 PM" }]);
  });

  it("parses LinkedIn's conversation-list times", () => {
    const now = new Date(2026, 9, 31, 15, 0); // Sat Oct 31 2026
    const day = (y: number, m: number, d: number) => new Date(y, m, d).getTime();
    expect(parseLinkedinTime("2:14 PM", now)?.getTime()).toBe(day(2026, 9, 31));
    expect(parseLinkedinTime("Yesterday", now)?.getTime()).toBe(day(2026, 9, 30));
    expect(parseLinkedinTime("Mon", now)?.getTime()).toBe(day(2026, 9, 26));
    expect(parseLinkedinTime("Oct 29", now)?.getTime()).toBe(day(2026, 9, 29));
    expect(parseLinkedinTime("Dec 30", new Date(2027, 0, 5))?.getTime()).toBe(day(2026, 11, 30));
    expect(parseLinkedinTime("Oct 29, 2025", now)?.getTime()).toBe(day(2025, 9, 29));
    expect(parseLinkedinTime("someday", now)).toBeNull();
    expect(parseLinkedinTime(undefined, now)).toBeNull();
  });
});

describe("LinkedinClient (browser worker)", () => {
  const client = new LinkedinClient({ url: "https://worker.test", token: "worker-token" });
  const calls: { url: string; init: RequestInit }[] = [];
  const respond = (body: unknown, status = 200) => {
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    });
  };
  afterEach(() => {
    vi.unstubAllGlobals();
    calls.length = 0;
  });

  it("queues one narrow run with a bearer token, a step cap and an output schema", async () => {
    respond({ id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", status: "queued" });
    const id = await client.startConnectionRequest("https://www.linkedin.com/in/ada", 'Hi "Ada"\nloved the post');
    expect(id).toBe("aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee");
    const [call] = calls;
    expect(call!.url).toBe("https://worker.test/runs");
    expect(call!.init.method).toBe("POST");
    expect((call!.init.headers as Record<string, string>).authorization).toBe("Bearer worker-token");
    const body = JSON.parse(String(call!.init.body));
    expect(body.maxSteps).toBeGreaterThan(0);
    expect(body.outputSchema.required).toEqual(["outcome", "detail"]);
    // The note travels as a JSON string so quotes and newlines can't break the task.
    expect(body.task).toContain(JSON.stringify('Hi "Ada"\nloved the post'));
  });

  it("reads a profile's posts with the worker's recipe, or with the agent on a worker without it", async () => {
    const id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    respond({ id, status: "queued" });
    await client.startActivityRead("https://linkedin.com/in/Ada-L?trk=feed");
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body).toMatchObject({ prepare: "linkedin_activity", prepareArgs: { profile: "https://www.linkedin.com/in/ada-l" } });
    expect(body.task).toContain("https://www.linkedin.com/in/ada-l/recent-activity/all/");
    expect(body.outputSchema.required).toEqual(["posts"]);

    calls.length = 0;
    const replies = [
      new Response(JSON.stringify({ error: "prepare must be one of ['linkedin_messaging']" }), { status: 422 }),
      new Response(JSON.stringify({ id, status: "queued" })),
    ];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return replies.shift()!;
    });
    expect(await client.startActivityRead("https://www.linkedin.com/in/ada-l")).toBe(id);
    expect(JSON.parse(String(calls[1]!.init.body)).prepare).toBeUndefined();
    await expect(client.startActivityRead("https://www.linkedin.com/company/acme")).rejects.toMatchObject({ code: "badProfile" });
  });

  it("asks the worker to scroll Messaging itself before the inbox read", async () => {
    respond({ id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", status: "queued" });
    await client.startInboxCheck();
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body.prepare).toBe("linkedin_messaging");
    // No URL in the task: the agent would open it and undo the scroll.
    expect(body.task).not.toMatch(/https?:\/\//);
  });

  it("maps run outcomes to states the engine understands", async () => {
    const id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    respond({ id, status: "queued" });
    expect(await client.workflow(id)).toEqual({ status: "pending", workflowId: id });
    expect(calls[0]!.url).toBe(`https://worker.test/runs/${id}`);
    respond({ id, status: "running" });
    expect(await client.workflow(id)).toEqual({ status: "running", workflowId: id });
    respond({ status: "completed", output: { outcome: "sent", detail: "Invitation sent." } });
    expect(await client.workflow(id)).toMatchObject({ status: "completed" });
    respond({ status: "completed", output: JSON.stringify({ outcome: "sent_without_note", detail: "" }) });
    expect(await client.workflow(id)).toMatchObject({ status: "completed", detail: expect.stringContaining("without a note") });
    respond({ status: "completed", output: { outcome: "already_connected", detail: "1st" } });
    expect(await client.workflow(id)).toMatchObject({ status: "failed", code: "alreadyConnected" });
    respond({ status: "completed", output: { outcome: "logged_out", detail: "sign in page" } });
    expect(await client.workflow(id)).toMatchObject({ status: "failed", code: "loggedOut" });
    respond({ status: "failed", error: "Could not produce output matching outputSchema." });
    expect(await client.workflow(id)).toMatchObject({ status: "failed", code: "runFailed" });
    respond({ error: "Not found" }, 404);
    expect(await client.workflow(id)).toMatchObject({ status: "failed", code: "runLost" });
  });

  it("reads the worker's session, drives the sign-in view, and explains HTTP failures without bodies", async () => {
    respond({
      ok: true,
      busy: false,
      queued: 0,
      model: "anthropic/claude-haiku-5.5",
      linkedin: { signedIn: true, expiresAt: "2027-04-30T00:00:00Z", verifiedAt: "2026-10-31T05:00:00Z", lastCheck: "Signed in." },
    });
    expect((await client.status()).linkedin.signedIn).toBe(true);
    respond({ ok: true });
    await client.openLogin();
    expect(calls[1]).toMatchObject({ url: "https://worker.test/login", init: { method: "POST" } });
    await client.loginInput([{ type: "text", text: "a" }]);
    expect(JSON.parse(String(calls[2]!.init.body))).toEqual({ events: [{ type: "text", text: "a" }] });
    vi.stubGlobal("fetch", async () => new Response(new Uint8Array([0xff, 0xd8]), { headers: { "content-type": "image/jpeg", "x-page-host": "linkedin.com" } }));
    const screen = await client.loginScreen();
    expect(screen?.host).toBe("linkedin.com");
    expect(screen?.image.byteLength).toBe(2);
    respond({ error: "The page is loading." }, 503);
    expect(await client.loginScreen()).toBeNull();
    respond({ signedIn: false, detail: "LinkedIn isn't signed in yet." });
    expect(await client.finishLogin()).toEqual({ signedIn: false, detail: "LinkedIn isn't signed in yet." });
    respond({ error: "Your home connection (the Tailscale exit node) is offline." }, 422);
    await expect(client.openLogin()).rejects.toThrow("home connection");
    respond({ detail: "secret task text echoed" }, 401);
    await expect(client.status()).rejects.toThrow("BROWSER_WORKER_TOKEN");
    respond({ detail: "secret task text echoed" }, 500);
    await expect(client.status()).rejects.toThrow("HTTP 500");
  });
});

describe("linkedinLoginInputSchema", () => {
  it("passes clicks, text and editing keys, and nothing else", () => {
    expect(
      linkedinLoginInputSchema.safeParse([
        { type: "down", x: 10, y: 20 },
        { type: "up", x: 10, y: 20 },
        { type: "text", text: "hunter2" },
        { type: "key", key: "Enter" },
        { type: "scroll", x: 0, y: 0, dy: -120 },
      ]).success,
    ).toBe(true);
    for (const bad of [[], [{ type: "key", key: "F12" }], [{ type: "down", x: -1, y: 0 }], [{ type: "text", text: "" }], [{ type: "eval", code: "1" }]]) {
      expect(linkedinLoginInputSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe("findResultSchema", () => {
  it("accepts CLI payloads and rejects junk", () => {
    const ok = findResultSchema.safeParse({
      source: "yc-cli",
      companies: [{ name: "Acme", domain: "ACME.dev", people: [{ name: "Ada", email: "ADA@acme.dev" }] }],
    });
    expect(ok.success).toBe(true);
    expect(ok.data?.companies[0]).toMatchObject({ domain: "acme.dev", signals: [], people: [{ email: "ada@acme.dev" }] });
    expect(findResultSchema.safeParse({ source: "x", companies: [{ name: "" }] }).success).toBe(false);
    expect(
      findResultSchema.safeParse({ source: "x", companies: [{ name: "A", signals: [{ kind: "nope", title: "t", strength: 1, dedupeKey: "k" }] }] })
        .success,
    ).toBe(false);
  });
});

describe("company CRM helpers", () => {
  it("says where a company stands from the furthest any of its people got", () => {
    const none = { people: 0, active: 0, replied: 0, meeting: 0, closed: 0 };
    expect(companyPipeline(none)).toBe("no_people");
    expect(companyPipeline({ ...none, people: 3 })).toBe("ready");
    expect(companyPipeline({ ...none, people: 3, closed: 1 })).toBe("no_reply");
    expect(companyPipeline({ ...none, people: 3, closed: 1, active: 1 })).toBe("in_sequence");
    expect(companyPipeline({ ...none, people: 3, active: 1, replied: 1 })).toBe("replied");
    expect(companyPipeline({ ...none, people: 3, replied: 1, meeting: 1 })).toBe("meeting");
  });

  it("formats money and funding briefly", () => {
    expect([formatMoney(950), formatMoney(850_000), formatMoney(12_400_000), formatMoney(251_200_000), formatMoney(5_100_000_000)]).toEqual([
      "$950",
      "$850K",
      "$12.4M",
      "$251M",
      "$5.1B",
    ]);
    expect(describeFunding({ fundingStage: "Series A", fundingDate: "2025-03-14T00:00:00.000Z", totalFunding: 14_000_000 })).toBe("Series A, Mar 2025 · $14M raised");
    expect(describeFunding({ fundingStage: null, fundingDate: null, totalFunding: 2_000_000 })).toBe("$2M raised");
    expect(describeFunding({ fundingStage: null, fundingDate: null, totalFunding: null })).toBeNull();
  });
});

describe("fitNote", () => {
  it("keeps whole sentences under the limit instead of trailing off", () => {
    const note = "Saw Qonversion ship the Apple Ads report this month. We give iOS teams a fresh Mac per CI job. Would love to connect and hear how you build.";
    expect(fitNote(note, 200)).toBe(note);
    expect(fitNote(note, 100)).toBe("Saw Qonversion ship the Apple Ads report this month. We give iOS teams a fresh Mac per CI job.");
    expect(fitNote(note, 60)).toBe("Saw Qonversion ship the Apple Ads report this month.");
  });

  it("cuts a single overlong sentence at a word, marked as cut", () => {
    const cut = fitNote("Saw your post about macos runners queueing for twenty minutes on every pull request", 40);
    expect(cut).toBe("Saw your post about macos runners…");
    expect(cut.length).toBeLessThanOrEqual(40);
  });
});

describe("pickSources", () => {
  const signal = (title: string, url: string | null) => ({ kind: "x", title, detail: null, url, strength: 3, observedAt: new Date("2026-10-20T15:00:00Z") });
  const signals = [signal("Honeymoon, but everything runs through my MacBook", "https://x.com/richie/status/1"), signal("Funding", null)];

  it("maps the model's signal numbers to what the draft refers to", () => {
    expect(pickSources([1, 1, 2], signals)).toEqual([
      { kind: "x", title: "Honeymoon, but everything runs through my MacBook", url: "https://x.com/richie/status/1", date: "2026-10-20" },
      { kind: "x", title: "Funding", url: null, date: "2026-10-20" },
    ]);
  });

  it("drops numbers that point at no signal", () => {
    expect(pickSources([0, 3, -1], signals)).toEqual([]);
  });
});

describe("LinkedIn activity parsing", () => {
  const DAY = 86_400_000;
  const now = new Date("2026-11-01T12:00:00Z");
  // An activity id with this creation time in its upper bits.
  const idAt = (iso: string) => (BigInt(Date.parse(iso)) * BigInt(4_194_304)).toString();

  it("dates posts by their activity id, else by the age shown, and keeps only the last 90 days", () => {
    const cache = idAt("2026-10-20T09:30:00Z");
    const repost = idAt("2026-10-29T00:00:00Z");
    const posts = postsFromActivity(
      {
        posts: [
          { urn: `urn:li:activity:${cache}`, text: "  Shipped our\n new build cache ", when: "2w" },
          { text: "Connect Agents need real Macs", when: "3d • Edited", repost: true, url: `https://www.linkedin.com/posts/ada_agents-activity-${repost}-AbCd` },
          { text: "Hiring an iOS lead", when: "5d", url: "javascript:alert(1)" },
          { text: "No date here" },
          { text: "From last spring", when: "6mo" },
          { text: "Shipped our new build cache", urn: `urn:li:activity:${cache}` },
          "not a post",
        ],
      },
      now,
    );
    expect(posts).toEqual([
      { id: repost, text: "Agents need real Macs", url: `https://www.linkedin.com/feed/update/urn:li:activity:${repost}/`, at: new Date("2026-10-29T00:00:00Z"), repost: true },
      { id: null, text: "Hiring an iOS lead", url: null, at: new Date(now.getTime() - 5 * DAY), repost: false },
      { id: cache, text: "Shipped our new build cache", url: `https://www.linkedin.com/feed/update/urn:li:activity:${cache}/`, at: new Date("2026-10-20T09:30:00Z"), repost: false },
    ]);
    expect(postsFromActivity({ posts: "nope" }, now)).toEqual([]);
    expect(postsFromActivity(null, now)).toEqual([]);
  });

  it("reads the ages LinkedIn shows on posts", () => {
    expect(parseLinkedinAge("30m", now)).toEqual(new Date(now.getTime() - 30 * 60_000));
    expect(parseLinkedinAge("5h", now)).toEqual(new Date(now.getTime() - 5 * 3_600_000));
    expect(parseLinkedinAge("2w • Edited", now)).toEqual(new Date(now.getTime() - 14 * DAY));
    expect(parseLinkedinAge("1mo", now)).toEqual(new Date(now.getTime() - 30 * DAY));
    expect(parseLinkedinAge("3 weeks ago", now)).toEqual(new Date(now.getTime() - 21 * DAY));
    expect(parseLinkedinAge("1yr", now)).toEqual(new Date(now.getTime() - 365 * DAY));
    expect(parseLinkedinAge("Promoted", now)).toBeNull();
    expect(parseLinkedinAge(undefined, now)).toBeNull();
  });

  it("scores posts on builds, CI, Apple platforms, agents or infra higher, and pain highest", () => {
    expect(postStrength("Our Xcode builds take 40 minutes")).toBe(3);
    expect(postStrength("We're hiring a DevOps lead")).toBe(2);
    expect(postStrength("Great offsite in Lisbon")).toBe(1);
  });
});
