# Outbound (repo: threadline) — Agent Guide

The single source of truth for working in this repo. Supporting docs:
`PRODUCT.md` (why), `DESIGN.md` (visual system), `README.md` (setup/deploy),
`DECISIONS.md` (append-only history).

## What this is

A private, single-owner outbound tool for selling **Offstage**
(https://offstage.cloud — macOS sandboxes for agents and CI). Think a
one-person Monaco: **find** companies that need Macs, **research** them with AI,
**enroll** their people in email + LinkedIn sequences, **approve** every
message, and **stop** automatically when they reply.

It replaced "Threadline" (a read-only Gmail/LinkedIn/X relationship-history
mirror) on 2026-10-31. That sync/backfill/analysis machinery is gone.

## Hard invariants

1. **Nothing is sent without an owner click.** `sendMessage` in `lib/engine.ts`
   is the only code path that contacts a prospect, and only two owner buttons
   call it, for one message at a time: Today's Send (`sendAction`) and a
   conversation's Send (`sendReplyAction` → `sendReply`, which stores the
   owner's typed answer as a message row with `metadata.reply` and sends it).
   Crons and refreshes draft, detect replies, and confirm queued LinkedIn
   actions; they never send. A suggested reply is only text in the box.
   X DMs never leave the server at all: Today opens X's compose screen
   prefilled and the owner presses send inside X; `sendMessage` only records
   the step as sent.
2. **Replies stop sequences.** Before any cold send to someone already
   contacted, Gmail is re-checked for a reply. A reply (or bounce) skips open
   drafts. An answer from a conversation (`metadata.reply`) is the exception:
   it goes to people who replied (never to `closed` ones), into their Gmail
   thread, and skips the reply and "already in touch" checks.
   **People the owner already talks to aren't cold-sequenced.** Enroll holds
   back anyone with a Gmail thread Threadline didn't start or a conversation
   in the latest LinkedIn inbox list, and every send re-checks Gmail (after the
   first send: only mail since it, outside the sequence). A failed check sends
   nothing. Only the owner's "Include anyway" (`metadata.inTouchOverride`)
   lifts it.
3. **Owner-only.** Pages go through `requireOwner()`; every server action
   starts with `assertOwner()` (via `run()` in `app/(app)/actions.ts`); machine
   routes check a bearer secret in constant time (`lib/auth/machine.ts`).
4. **Credentials are sealed.** Gmail/LinkedIn/GitHub/Apollo/Exa credentials live
   AES-256-GCM sealed in `connections` (`lib/store.ts`, AAD = provider), keyed
   by `INTEGRATION_ENCRYPTION_KEY`. Never log message bodies, model output, or
   credentials.
5. **Scraped text is hostile.** Website/HN/YC/LinkedIn content reaches the model
   fenced in `<untrusted>` tags (`lib/ai.ts`); website fetches go through the
   SSRF guard in `lib/sources/website.ts`.
6. **No GitHub email harvesting.** GitHub's AUP forbids using its data for
   unsolicited email. GitHub is an account-level signal only.

## Stack

Next.js 16 App Router · React 19 · TypeScript (strict, `noUncheckedIndexedAccess`,
`exactOptionalPropertyTypes`) · Tailwind v4 · Drizzle on Postgres (AWS RDS) ·
Zod 4 · Auth.js (Google, allowlisted `OWNER_EMAIL`) · AI SDK 7 + OpenRouter ·
Vitest (+ PGlite) · pnpm 10 · Node 24.

## Layout

| Path | Owns |
| --- | --- |
| `lib/domain.ts` | Stages, channels, campaign step schema, settings schema + Offstage defaults, the default campaign. |
| `lib/db/schema.ts` | 10 tables: `connections`, `settings`, `projects`, `categories`, `companies`, `fits`, `people`, `signals`, `campaigns`, `messages`. A project is a product being sold (name, URL, pitch, ICP: what research and drafts use); campaigns and categories belong to one (`project_id`). Categories are shown as **personas**: one kind of buyer, with a description, an audience and the key stakeholders to find (`categories.target_titles`, job titles; people search and ranking use them). A company, its people and its signals are one shared record whichever project finds them (unique by domain, GitHub login, YC slug; people by email and LinkedIn URL). Each project it's filed in has a **fit** (`fits`, unique per company and project): the persona (`category_id`), status (`archived` is per project), research's `score`/`fit_summary`/`hook`/`target_titles` against that project's pitch, and `researched_at`. The company itself carries firmographics from Apollo (`team_size`, `engineers`, `funding_stage`, `funding_date`, `total_funding`, `founded_year`, `industry`, `enriched_at`). Text columns typed in TS — no pg enums. |
| `lib/sources/` | Pure fetch+parse finders returning `FindResult` (`types.ts`): `yc.ts` (YC directory, YC company pages → founders, YC CLI JSON), `github.ts` (macOS CI workflows), `hn.ts`, `x.ts` (parses `bird search --json-full`: poster → person, bio link → company), `website.ts` (SSRF-guarded scrape), `apollo.ts` (people search, email lookup by id, company size and funding), `email-guess.ts`. Never touch the DB. |
| `lib/ingest.ts` | Upserts `FindResult`s: dedupes companies by domain/GitHub login/YC slug, people by email/LinkedIn/name-at-company, signals by `dedupeKey`. Fills gaps only. |
| `lib/engine.ts` | Research, find people, enroll, draft due steps, send, skip, reply/bounce detection, `refresh()`. |
| `lib/ai.ts` | `researchCompany` (Haiku: score 0–100, fit, hook, titles), `draftStep` (Sonnet; reads the CRM: persona, size, funding, role, colleagues already written to, owner notes; returns the signals it refers to, stored as `messages.metadata.sources` and linked on Today), `searchWeb` (OpenRouter web plugin, which searches on the user message, so the pitch sits in the system prompt: dated facts, kept only if their URL is one of the search's citations), `fitNote` (LinkedIn notes trimmed to whole sentences) and `suggestPersonas` (ideas that prefill the persona editor). |
| `lib/gmail.ts` | OAuth (`gmail.send` + `gmail.readonly`), token refresh, MIME building, threaded sends, reply/bounce lookup. Plain fetch, no googleapis. |
| `lib/linkedin.ts` | Client for our browser worker (`BROWSER_WORKER_URL`/`_TOKEN`): one narrowly worded agent run per LinkedIn action (invite, message, people search, read-only inbox check, read-only recent-posts read) with a step cap and a JSON output schema. Runs are async: queue → poll. `postsFromActivity` dates posts by their activity id (its upper bits are the creation time), else by the age shown. |
| `lib/fits.ts` | `loadFits` (every project's fit for some companies, with project and persona), `pickFit` (the project in view's, or the best across projects), `fitView` (what ranking reads), `fileCompanies` (file companies in a project, optionally under a persona). |
| `lib/current-project.ts` | The project in view, from the sidebar's cookie (`threadline-project`; `all` = every project; default the first). Pages and actions read it; loaders and the engine take `projectId` explicitly. |
| `lib/queries.ts` | Read-side loaders for each page, each taking the project in view (null = all); `loadProspects` returns companies as accounts (firmographics, where they stand, top 3 key stakeholders: deciders first, then champions, by rank); `loadProjects`/`loadProject` give each project its categories (with counts) and campaigns; `loadPeople` ranks everyone and computes reply rates by role/channel/campaign. Rows carry every project the company is in (`fits` / `projects`) so the UI can say "Also in Libra" or "Libra: <campaign>"; People has an "In several projects" view. |
| `lib/rank.ts` | Client-safe person ranking, stakeholder roles and reply-rate lifts. |
| `lib/store.ts` | Settings, runtime state, sealed connections, API keys (DB first, env fallback). |
| `app/(app)/` | Pages, each scoped to the project in view: Overview (`/projects/[id]`: the product pitch, its personas with counts, its campaigns; `/projects` lists projects, `?new=1` opens the create form), Today (`/`), Find (`/find`: the company directory, one row per company with persona, fit, team and engineers, funding stage/date/raised, the strongest pain signals with links, and the top stakeholders with email/LinkedIn/X links; filter by persona and view, search, sort. `?tab=sources` is "Add companies", the old Find. `/prospects` redirects here; `/prospects/[id]` is still the company page, stakeholders grouped by role), personas (`/categories/[id]`), People (ranked; persona filter; each row's score opens its breakdown, fit × role × reach × reply lift with the reason for each, from `Rank.factors`; "Also in <project>" chips when the company is filed in other projects too), Pipeline (`loadPipeline`: everyone enrolled or written to, with where they stand, last send and next step; client-side search and campaign/channel filters on top of the views; "Needs you" = a draft on Today or a reply you haven't answered; `[id]` is one person's conversation: their Gmail threads read live plus LinkedIn/X messages on file, the reply's label, and a composer with "Suggest a reply"), Campaigns (+ `[id]`: launch/pause, a preview of every step for one person, members, best candidates from its personas, at most 2 per company, and Find people), Settings (`?tab=accounts|sources|sending|limits`, with a status strip for Gmail, LinkedIn and the keys, and the hourly check's problems); `actions.ts` holds every mutation, and anything that changes companies revalidates `/find`. |
| `app/api/` | Auth, `integrations/gmail/{connect,callback}`, `cron` (daily refresh), `import` (CLI push; `?category=<name or id>` files companies under a persona, `?project=<name or id>` in a project; neither = the first project), `linkedin/login/screen` (frames of the worker's sign-in view, owner only). |
| `browser/` | The self-hosted LinkedIn browser: open-source browser-use + Chromium under Xvfb on Fly (`threadline-browser`). Starlette API (`/runs`, `/status`, `/login*` sign-in view, `DELETE /session`), one run at a time, browser profile on a volume. Chromium exits only through Tailscale (SOCKS5 → the owner's exit node). Deploy with `fly deploy` from `browser/`. |
| `components/` | One client component per page + `ui.tsx` primitives (`TabNav`, `Pills`, `Chip`, table classes) + `shell/` (the sidebar directory, breadcrumb top bar, `PageHeader`) + small shared pieces: `contact.tsx` (`PersonLinks`, `ProjectChips`), `popover.tsx`, `score-breakdown.tsx`, `brand-icons.tsx` (LinkedIn and X marks; lucide has none). |
| `scripts/scout.ts` | Local CLI: `pnpm scout yc|yc-json|github|hn|x [--category "Name"] [--project "Name"]` using the owner's own `yc`/`gh`/`bird` logins, pushing to `/api/import`. |

## How a prospect moves

1. **Find** (`findAction` or `pnpm scout`) → `ingest` → companies + signals
   (+ people when the source has them). Find's "Add to" picker (or
   `--category`/`--project`) files them in a project, under a persona: a
   company new to that project gets a fit there, one already filed there keeps
   its persona unless it had none. A company another project found is the same
   record, now in both. Internal ingests (research's GitHub check, YC people)
   name no project and file nothing. Companies move between personas from the
   prospect table or the company page, which also adds a company to another
   project (and researches it for that project) or removes it.
2. **Research** (`researchCompanyById(companyId, projectId?)`): fetch website,
   check the GitHub org for macOS workflows if a token exists, add a `website`
   signal, then Haiku scores fit against each project the company is filed in
   (or the one asked for) and writes that fit's hook. Drafts use the fit of
   the campaign's project.
3. **Find people** (`findPeopleForCompany`): YC founder page → Apollo (if key)
   → Exa people search (if key; `exaFindPeople`: public profiles in the
   target roles whose current job is at this company) → a web search when Exa
   isn't set up or found no one (`findPeopleOnWeb`: full names, titles and
   LinkedIn profile URLs, kept only when the search cited them) → LinkedIn search (if
   connected, only when <2 found). Apollo's first-name-only "Jane" and the
   web's "Jane Doe" in the same kind of role become one person
   (`dedupePeople`, `completeFirstNames`). Missing emails get a
   `first@domain` guess (a real last name, not "Jeff C.", at a company known
   to have ≤50 people, with MX), marked `guessed`. A campaign's **Find people** (`findPeopleForCampaign`) runs this
   for its good fits (60+, its personas' or its project's) that have no
   decider or champion its first step reaches (`companiesShortOfPeople`;
   each company at most once a month per source: `webPeopleSearchedAt`,
   `exaPeopleSearchedAt`), best fit first, then for an
   email-first campaign looks up up to 5 Apollo emails for deciders and
   champions at fits still short. It never enrolls.
4. **Enroll** first holds back anyone another project is talking to
   (`sortByProject`): in another project's sequence (always; stop it first), or
   written to for another project in the last 30 days (unless "Include
   anyway"). It files enrolled people's companies in the campaign's project.
   Then it runs the "already in touch" check (`inTouchWith`: Gmail
   threads not ours + `runtime.linkedinConversations` by name) and stores the
   finding on `people.metadata.inTouch`; those people stay `new` unless
   included anyway, and drafts for included ones are told not to write a cold
   intro. The rest get `stage=active, nextStep=0, nextStepAt=now` and
   `draftDue`, which writes one draft per due step. In a campaign with
   LinkedIn steps, enroll (staged or not) and launch first queue a read of
   each person's recent LinkedIn posts (`queueActivityReads`: once a month per
   person, `settings.dailyActivityReads` a day, 0 = off); their first LinkedIn
   or email draft waits up to 30 minutes for it (`waiting` in the result). Steps the person can't
   receive (no email / bounced / no LinkedIn / no X) are recorded as `skipped` and the
   sequence moves on in the same pass.
5. **Send** (Today): claim the row (`draft|failed → sending`) so double clicks
   send once, check daily limits (rolling 24h), re-check replies, re-run the
   "already in touch" check, send.
   Follow-up emails reuse the Gmail `threadId`, `Re: <first subject>`, and
   `In-Reply-To` = the stored RFC Message-ID. LinkedIn sends wait up to 30s for
   the workflow; otherwise stay `sending` until the next refresh confirms them.
   "Already connected/pending" counts as done.
6. `advance` schedules the next step at `sentAt + waitDays`. After the last step
   the person gets 7 days, then closes as `no_reply`.
7. **Refresh** (daily cron 15:00 UTC + Today's "Check replies"): confirm queued
   LinkedIn workflows, check Gmail threads/addresses for replies and bounces
   (each reply is labelled by the model, `classifyReply`: interested, question,
   not now, not interested, out of office, unsubscribe, referral; an
   unsubscribe closes the person as `unsubscribed`), check ongoing email
   conversations for anything new (`checkConversations`; whose turn it is
   lives on `people.metadata.conversation`),
   read the LinkedIn inbox (daily for the conversation list, every 4h while
   someone reached there is active; the cron waits up to 2 min for it),
   collect finished post reads into `linkedin` signals, `draftDue`, then `checkHealth` (Gmail grant works, LinkedIn signed in, home
   route online, no LinkedIn action queued >3h, inbox read within 2 days).
   What it finds, plus any refresh errors, goes to `runtime.health` and shows
   as "Needs attention" on Today, as does a refresh older than 3h.
8. **Hourly fill** (cron only, `fillPipeline`, bounded to ~230s): source each
   active category's `audience` from the YC directory daily, plus up to 25
   companies whose product matches its audience from Exa (if key; `exaFindCompanies`,
   leaving out every domain on file so each day's are new), filed under that
   persona; research up to 8 unresearched fits (each against its own project),
   look up size and funding for companies scoring 60+ in any project (Apollo organization lookup, one
   credit each, 10/day, `runtime.apolloCompanyLookups`; a company Apollo
   doesn't know is stamped `metadata.apolloUnknown` and not asked again), find
   people (YC + Apollo + Exa or web search, no LinkedIn) for up to 4 companies scoring 60+
   with no decider or champion to email or LinkedIn (`companiesShortOfPeople`),
   and look up Apollo emails for the best deciders/champions
   (`settings.dailyApolloLookups`, default 25,
   `runtime.apolloLookups`). Never enrolls or sends. Counts land in
   `runtime.lastFill`, shown on People.

**Ranking** (`lib/rank.ts`): person score = company fit × role weight
(decider 1, champion .9, hands-on .65, other .25; a research target title
counts .95) × reach (found 1, guessed .8, LinkedIn only .75, X only .6,
none .3) × the
role's learned reply lift (smoothed toward the average, 0.5–2). Each factor is
a reason shown on People and campaign pages.

Stages: `new → active → replied → meeting`, or `closed` (`closedReason`:
`no_reply`, `owner`, …). Message statuses: `draft | sending | sent | failed |
skipped | received`; a partial unique index allows one outbound message per
(person, campaign, step).

## AI

`lib/ai.ts` uses OpenRouter when `OPENROUTER_API_KEY` is set (the Vercel AI
Gateway free tier blocks Claude), else the gateway. Defaults:
`AI_RESEARCH_MODEL=anthropic/claude-haiku-5.5` (~$0.0005/company),
`AI_DRAFT_MODEL=anthropic/claude-sonnet-5.5`. Length limits are applied after
generation (clip), never in the schema — an overshoot must not fail a run.

## Commands

```
pnpm dev        pnpm build      pnpm lint       pnpm typecheck
pnpm test       # vitest: sources, units, engine integration (PGlite, or real
                # Postgres when TEST_DATABASE_URL is set — that DB is wiped)
pnpm db:generate  pnpm db:migrate  pnpm db:check
pnpm scout <yc|yc-json|github|hn|x> [args] [--dry] [--category "Name"]
pnpm check      # lint + typecheck + db:check + test + build — before any deploy
```

## Deployment

Vercel project `threadline` (domain `threadline.viraat.dev`, functions pinned
to `sfo1` next to RDS) · AWS RDS `threadline-db` (Postgres 17, `us-west-1`,
TLS required; URL in Secrets Manager `threadline/database-url`). Apply
migrations with `pnpm db:migrate` before traffic. Reliable deploy path:
`vercel pull --environment=production` → `vercel build --prod` →
`vercel deploy --prebuilt --prod --archive=tgz`.

Env: `AUTH_SECRET`, `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET`, `AUTH_URL`,
`OWNER_EMAIL`, `DATABASE_URL`, `INTEGRATION_ENCRYPTION_KEY`(+`_VERSION`),
`CRON_SECRET`, `IMPORT_TOKEN`, `GMAIL_OAUTH_REDIRECT_URI`,
`OPENROUTER_API_KEY`; optional `GITHUB_TOKEN`, `APOLLO_API_KEY`, `EXA_API_KEY` (or paste them
in Settings), `AI_RESEARCH_MODEL`, `AI_DRAFT_MODEL`, `BROWSER_WORKER_URL` + `BROWSER_WORKER_TOKEN`
(LinkedIn). The worker's own Fly secrets: `BROWSER_WORKER_TOKEN`,
`OPENROUTER_API_KEY`, `TS_AUTHKEY` (first boot only), `TS_EXIT_NODE`; optional
`BROWSER_MODEL`.

## Gotchas

- Drizzle renders column refs inside raw `sql` unqualified — correlated
  subqueries must spell out aliases (see `loadProspects`).
- Raw `sql` params skip column encoders: pass timestamps as ISO strings with
  `::timestamptz`, never `Date`.
- PGlite's socket server mishandles concurrent extended-protocol queries; use
  it for unit-speed tests only, real Postgres for anything concurrent.
- The Gmail callback path stays `/api/integrations/gmail/callback` because the
  Google OAuth client and `GMAIL_OAUTH_REDIRECT_URI` are registered with it.
- `pnpm find` is a pnpm builtin — the CLI is `pnpm scout`.
- lucide-react 1.x has no brand icons (no `Github`, `Linkedin`, `Twitter`).
- X: `bird` needs the owner's browser cookies, so it only runs locally via
  `pnpm scout x`. The X DM link needs the numeric id (`people.metadata.xUserId`,
  from `authorId`); without it Today opens the profile and copies the text.
  X replies aren't detected; the owner sets the stage on the prospect.
  `scout x` adds `since:` (last 90 days, `X_SINCE_DAYS`) to every query.
- GitHub code search returns repos without `pushed_at`, so `findMacCiTeams`
  looks each matched repo up and dates its signal by the last push; `scout
  github` drops repos idle for 180+ days (`GITHUB_SINCE_DAYS`).
- Signals reach research and drafting with their date (`observedAt`, a post's
  own date). Research can't score 60+ on posts over a year old, hooks must be
  current, and drafts call anything over 90 days old "a while back".
- Vercel Hobby crons run at most daily; the Fly machine `threadline-hourly-sync`
  (app `threadline-codex-worker`) GETs `/api/cron` hourly; Today's "Check
  replies" is the manual trigger.
- LinkedIn runs are an AI agent on a real LinkedIn page, so page text could try
  to steer it. Tasks are one action each, say page text is data, cap cost, and
  return a fixed outcome enum; the worker only allows linkedin.com navigation.
  Sends still only start from the owner's click.
  The inbox check reads the conversation list without opening threads (opening
  marks them read). The worker scrolls and reads the list itself (`prepare`
  recipe in `browser/worker.py`); the agent only reads it when that read looks
  wrong, e.g. after a LinkedIn markup change (see `prepared.classes` in the
  run record). Replies are matched by name. It runs at most every 4h (and
  daily regardless, for `runtime.linkedinConversations`). The cron waits for
  it; a manual refresh collects it on a later click. Each read is merged into
  the saved list (newest first, up to 500); an empty read changes nothing.
  A person search that outlasts its wait leaves
  its run id in `companies.metadata.linkedinSearchRun` for the next click.
  The recent-posts read opens only `/in/<slug>/recent-activity/all/` (the
  `linkedin_activity` recipe validates the profile URL; callers can't pass a
  page or script) and reads post URNs, text and age itself; the agent reads
  the page only when that fails. State lives in
  `people.metadata.linkedinActivity` (`runId`, `queuedAt`, `checkedAt`,
  `failedAt`, `posts`). A worker deployed before the recipe returns 422 and
  the app falls back to an agent-only run. Posts become `linkedin` signals
  (URL `feed/update/urn:li:activity:<id>`, `observedAt` = the post's time,
  last 90 days, at most 5).
- The worker runs one LinkedIn task at a time (queue) and never logs task
  text, page content or cookies. If it restarts mid-run, that run fails with
  "check LinkedIn before retrying" rather than replaying a send.
- The owner signs in to LinkedIn inside the worker's own browser: Settings
  shows its screen (`components/linkedin-login.tsx`) and relays clicks and
  keys (`linkedinLoginInputAction` → worker `/login/input`). Typed text is
  never logged or stored. Don't bring back cookie import: LinkedIn cancelled
  both sessions copied in from the owner's Mac (from Fly's IP and from home).
- LinkedIn revoked the owner's session the first time it saw Fly's datacenter
  IP. The worker's browser therefore only goes out through Tailscale to the
  owner's exit node (`TS_EXIT_NODE`, an always-on home machine), and before
  every run and opening the sign-in view it checks Tailscale reports that node online
  and its public IP through the proxy differs from Fly's own; otherwise
  runs stay queued (failed after 24h). Never give the browser a direct route.

## Conventions

- `exactOptionalPropertyTypes`: build optional fields with
  `...(value ? { key: value } : {})`.
- Validate every external/user input with Zod at the boundary; parse
  third-party arrays row by row so one bad row costs one row.
- Comments explain *why*. Colors are OKLCH tokens from `DESIGN.md`; status is
  never color-alone.

## Version control

Plain git on `main`. Do not push or deploy unless asked.
