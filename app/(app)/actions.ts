"use server";

import { and, eq, inArray, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { suggestPersonas } from "@/lib/ai";
import { assertOwner } from "@/lib/auth";
import { getDatabase } from "@/lib/db/client";
import { campaigns, categories, fits, people, projects } from "@/lib/db/schema";
import { cookies } from "next/headers";

import { currentProject, PROJECT_COOKIE } from "@/lib/current-project";
import { campaignStepSchema, parseTitles, PERSON_STAGES, productSchema, settingsSchema } from "@/lib/domain";
import {
  enrichCompany,
  enroll,
  findPeopleForCampaign,
  findPeopleForCompany,
  launchCampaign,
  logInboundReply,
  previewSequence,
  previewEmail,
  redraft,
  refresh,
  researchCompanyById,
  revealEmail,
  sendMessage,
  sendReply,
  skipMessage,
  suggestReply,
  stopSequence,
  type SendOutcome,
} from "@/lib/engine";
import { fileCompanies } from "@/lib/fits";
import { ingest, upsertPerson, type IngestSummary } from "@/lib/ingest";
import { LinkedinClient, workerConfig } from "@/lib/linkedin";
import { linkedinLoginInputSchema } from "@/lib/linkedin-login";
import { parseManualImport } from "@/lib/manual-import";
import { findMacCiTeams } from "@/lib/sources/github";
import { searchHackerNews } from "@/lib/sources/hn";
import type { FindResult } from "@/lib/sources/types";
import { parseYcCliOutput, searchYcDirectory } from "@/lib/sources/yc";
import { deleteConnection, loadApiKey, saveConnection, saveSettings } from "@/lib/store";

export type ActionResult<T = undefined> = { ok: true; data: T; message?: string } | { ok: false; error: string };

async function run<T>(work: () => Promise<T>, paths: string[] = []): Promise<ActionResult<T>> {
  try {
    await assertOwner();
    const data = await work();
    for (const path of paths) revalidatePath(path, path === "/" ? "layout" : "page");
    return { ok: true, data };
  } catch (error) {
    // Messages are ours (validation, provider status lines), never payloads.
    const message =
      error instanceof z.ZodError
        ? (error.issues[0]?.message ?? "Invalid input.")
        : error instanceof Error
          ? error.message.slice(0, 300)
          : "Something went wrong.";
    return { ok: false, error: message };
  }
}

const uuid = z.string().uuid();
const uuids = z.array(uuid).min(1).max(200);
const COMPANY_PATHS = ["/prospects", "/find", "/prospects/[id]", "/projects", "/projects/[id]", "/categories/[id]"];

// ── Find ────────────────────────────────────────────────────────────────────

const findInput = z.discriminatedUnion("source", [
  z.object({ source: z.literal("yc"), query: z.string().trim().min(2).max(300), limit: z.number().int().min(1).max(100).default(30) }),
  z.object({ source: z.literal("github"), maxOrgs: z.number().int().min(1).max(100).default(30) }),
  z.object({ source: z.literal("hn"), query: z.string().trim().max(300).default("") }),
  z.object({ source: z.literal("yc_cli"), json: z.string().min(2).max(2_000_000) }),
  z.object({ source: z.literal("manual"), text: z.string().min(3).max(200_000) }),
]);

export async function findAction(
  input: z.input<typeof findInput>,
  categoryId?: string | null,
): Promise<ActionResult<IngestSummary & { warnings: string[] }>> {
  return run(async () => {
    const parsed = findInput.parse(input);
    const category = categoryId ? uuid.parse(categoryId) : null;
    let result: FindResult;
    switch (parsed.source) {
      case "yc":
        result = await searchYcDirectory({ query: parsed.query, limit: parsed.limit });
        break;
      case "github": {
        const token = await loadApiKey("github");
        if (!token) throw new Error("Add a GitHub token in Settings to search workflows.");
        result = await findMacCiTeams({ token, maxOrgs: parsed.maxOrgs });
        break;
      }
      case "hn": {
        const queries = parsed.query
          .split(",")
          .map((q) => q.trim())
          .filter(Boolean);
        result = await searchHackerNews(queries.length ? { queries } : {});
        break;
      }
      case "yc_cli":
        result = parseYcCliOutput(parsed.json);
        break;
      case "manual":
        result = parseManualImport(parsed.text);
        break;
    }
    // Without a persona, what's found is filed in the project in view.
    const { id, projects: all } = await currentProject();
    const summary = await ingest(result, { categoryId: category, projectId: id ?? all[0]?.id ?? null });
    return { ...summary, warnings: result.warnings };
  }, ["/prospects", "/projects", "/projects/[id]", "/categories/[id]", "/find"]);
}

// ── Companies & people ──────────────────────────────────────────────────────

export async function researchAction(companyIds: string[]) {
  return run(async () => {
    const ids = uuids.max(15).parse(companyIds);
    // Against the project in view; with all in view, every project each is in.
    const { id: projectId } = await currentProject();
    const failures: string[] = [];
    let done = 0;
    // Three at a time keeps a batch of 15 well inside the function budget.
    for (let index = 0; index < ids.length; index += 3) {
      await Promise.all(
        ids.slice(index, index + 3).map((id) =>
          researchCompanyById(id, projectId)
            .then(() => {
              done += 1;
            })
            .catch((error: unknown) => {
              failures.push(error instanceof Error ? error.message.slice(0, 120) : "Research failed");
            }),
        ),
      );
    }
    return { done, failures };
  }, COMPANY_PATHS);
}

export async function findPeopleAction(companyId: string) {
  return run(() => findPeopleForCompany(uuid.parse(companyId)), COMPANY_PATHS);
}

// YC founder pages and Apollo search for a few companies at once; LinkedIn
// searches stay on a single company's page, one at a time.
export async function findPeopleForCompaniesAction(companyIds: string[]) {
  return run(async () => {
    let added = 0;
    const notes: string[] = [];
    for (const id of uuids.max(5).parse(companyIds)) {
      const result = await findPeopleForCompany(id, { linkedin: false });
      added += result.added;
      notes.push(...result.notes.filter((note) => note.startsWith("Apollo")));
    }
    return { added, notes: [...new Set(notes)] };
  }, [...COMPANY_PATHS, "/people"]);
}

// Size and funding from Apollo: one credit per company, so it's capped per click.
export async function enrichCompaniesAction(companyIds: string[]) {
  return run(async () => {
    let found = 0;
    for (const id of uuids.max(25).parse(companyIds)) {
      if ((await enrichCompany(id)).found) found += 1;
    }
    return { found, checked: companyIds.length };
  }, COMPANY_PATHS);
}

const slackUrlField = z.union([
  z.literal(""),
  z
    .string()
    .trim()
    .url()
    .refine((value) => /^https:\/\/(?:[a-z0-9-]+\.)?slack\.com\/\S+$/i.test(value), "Must be an https://*.slack.com URL"),
]);

const personInput = z.object({
  name: z.string().trim().min(1).max(200),
  title: z.string().trim().max(200).optional(),
  email: z.union([z.literal(""), z.string().trim().toLowerCase().email()]).optional(),
  linkedinUrl: z.union([z.literal(""), z.string().trim().url()]).optional(),
  slackUrl: slackUrlField.optional(),
});

export async function addPersonAction(companyId: string, input: z.input<typeof personInput>) {
  return run(async () => {
    const parsed = personInput.parse(input);
    const cid = uuid.parse(companyId);
    await upsertPerson(
      cid,
      {
        name: parsed.name,
        ...(parsed.title ? { title: parsed.title } : {}),
        ...(parsed.email ? { email: parsed.email, emailStatus: "found" as const } : {}),
        ...(parsed.linkedinUrl ? { linkedinUrl: parsed.linkedinUrl } : {}),
      },
      "manual",
    );
    if (parsed.slackUrl) {
      await getDatabase()
        .update(people)
        .set({ metadata: sql`coalesce(${people.metadata}, '{}'::jsonb) || ${JSON.stringify({ slackUrl: parsed.slackUrl })}::jsonb` })
        .where(and(eq(people.companyId, cid), sql`lower(${people.name}) = lower(${parsed.name})`));
    }
  }, ["/prospects/[id]"]);
}

const personPatch = z.object({
  email: z.union([z.literal(""), z.string().trim().toLowerCase().email()]).optional(),
  linkedinUrl: z.union([z.literal(""), z.string().trim().url()]).optional(),
  slackUrl: slackUrlField.optional(),
  title: z.string().trim().max(200).optional(),
  stage: z.enum(PERSON_STAGES).optional(),
  notes: z.string().max(4000).optional(),
});

export async function updatePersonAction(personId: string, input: z.input<typeof personPatch>) {
  return run(async () => {
    const parsed = personPatch.parse(input);
    const id = uuid.parse(personId);
    if (parsed.stage === "closed") await stopSequence(id, "owner");
    await getDatabase()
      .update(people)
      .set({
        ...(parsed.email !== undefined
          ? { email: parsed.email || null, emailStatus: parsed.email ? ("found" as const) : null }
          : {}),
        ...(parsed.linkedinUrl !== undefined ? { linkedinUrl: parsed.linkedinUrl || null } : {}),
        ...(parsed.slackUrl !== undefined
          ? {
              metadata: parsed.slackUrl
                ? sql`coalesce(${people.metadata}, '{}'::jsonb) || ${JSON.stringify({ slackUrl: parsed.slackUrl })}::jsonb`
                : sql`coalesce(${people.metadata}, '{}'::jsonb) - 'slackUrl'`,
            }
          : {}),
        ...(parsed.title !== undefined ? { title: parsed.title || null } : {}),
        ...(parsed.notes !== undefined ? { notes: parsed.notes || null } : {}),
        // Resuming a sequence picks up at the step it stopped on, due now.
        ...(parsed.stage === "active" ? { stage: "active" as const, nextStepAt: new Date(), closedReason: null } : {}),
        ...(parsed.stage && !["active", "closed"].includes(parsed.stage) ? { stage: parsed.stage } : {}),
        updatedAt: new Date(),
      })
      .where(eq(people.id, id));
  }, ["/", "/prospects/[id]", "/pipeline", "/pipeline/[id]"]);
}

export async function deletePersonAction(personId: string) {
  return run(async () => {
    await getDatabase().delete(people).where(eq(people.id, uuid.parse(personId)));
  }, ["/prospects/[id]", "/"]);
}

export async function revealEmailAction(personId: string) {
  return run(() => revealEmail(uuid.parse(personId)), ["/prospects/[id]"]);
}

// One Apollo credit per person looked up, so it's capped per click.
export async function findEmailsAction(personIds: string[]) {
  return run(async () => {
    let found = 0;
    for (const id of uuids.max(25).parse(personIds)) {
      if (await revealEmail(id)) found += 1;
    }
    return { found, checked: personIds.length };
  }, ["/people", "/campaigns/[id]", "/prospects/[id]"]);
}

// Archiving is per project: a company that's wrong for one product may be
// right for another. With all projects in view it applies everywhere.
export async function setCompanyStatusAction(companyIds: string[], status: "new" | "target" | "archived") {
  return run(async () => {
    const { id: projectId } = await currentProject();
    await getDatabase()
      .update(fits)
      .set({ status: z.enum(["new", "target", "archived"]).parse(status), updatedAt: new Date() })
      .where(and(inArray(fits.companyId, uuids.parse(companyIds)), projectId ? eq(fits.projectId, projectId) : undefined));
  }, COMPANY_PATHS);
}

// A persona belongs to one project, so this also files the companies in that
// project. No persona clears it in the project in view.
export async function moveToCategoryAction(companyIds: string[], categoryId: string | null) {
  return run(async () => {
    const ids = uuids.parse(companyIds);
    if (categoryId) {
      const [category] = await getDatabase().select({ projectId: categories.projectId }).from(categories).where(eq(categories.id, uuid.parse(categoryId))).limit(1);
      if (!category?.projectId) throw new Error("That persona isn't in a project.");
      return fileCompanies(ids, category.projectId, { categoryId, move: true });
    }
    const { id: projectId } = await currentProject();
    await getDatabase()
      .update(fits)
      .set({ categoryId: null, updatedAt: new Date() })
      .where(and(inArray(fits.companyId, ids), projectId ? eq(fits.projectId, projectId) : undefined));
  }, COMPANY_PATHS);
}

// Adds a company to another project (under one of its personas, or none) and
// researches it against that project's pitch; or takes it out of a project.
export async function fileInProjectAction(companyId: string, projectId: string, file: boolean) {
  return run(async () => {
    const company = uuid.parse(companyId);
    const project = uuid.parse(projectId);
    if (!file) {
      await getDatabase().delete(fits).where(and(eq(fits.companyId, company), eq(fits.projectId, project)));
      return;
    }
    await fileCompanies([company], project);
    await researchCompanyById(company, project);
  }, [...COMPANY_PATHS, "/people"]);
}

// The project the sidebar switcher picked ("all" for every project).
export async function setProjectAction(projectId: string) {
  return run(async () => {
    const value = projectId === "all" ? "all" : uuid.parse(projectId);
    (await cookies()).set(PROJECT_COOKIE, value, { httpOnly: true, sameSite: "lax", secure: true, path: "/", maxAge: 60 * 60 * 24 * 365 });
  }, ["/"]);
}

// ── Sequences ───────────────────────────────────────────────────────────────

export async function enrollAction(personIds: string[], campaignId: string) {
  return withHeldBack(
    await run(() => enroll(uuids.max(25).parse(personIds), uuid.parse(campaignId)), [
      "/",
      "/prospects/[id]",
      "/campaigns",
      "/campaigns/[id]",
      "/people",
    ]),
  );
}

// Enroll holds back people the owner is already in touch with, and people
// another project is talking to; say who and why.
function withHeldBack<T extends { enrolled: number; heldBack: string[]; otherProject?: string[] }>(result: ActionResult<T>): ActionResult<T> {
  if (!result.ok) return result;
  const { enrolled, heldBack, otherProject = [] } = result.data;
  if (!heldBack.length && !otherProject.length) return result;
  const list = (names: string[]) => (names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", "));
  return {
    ...result,
    message: [
      enrolled ? `Enrolled ${enrolled}.` : "",
      heldBack.length ? `Held back ${list(heldBack)}: you're already in touch. Choose "Include anyway" on their row to enroll them.` : "",
      otherProject.length ? `Held back ${list(otherProject)}: another project is talking to them.` : "",
    ]
      .filter(Boolean)
      .join(" "),
  };
}

// The owner knows this person and wants them in a sequence anyway: the "already
// in touch" check stops holding them back and stops blocking their sends.
export async function includeAnywayAction(personId: string) {
  return run(async () => {
    await getDatabase()
      .update(people)
      .set({ metadata: sql`${people.metadata} || '{"inTouchOverride": true}'::jsonb`, updatedAt: new Date() })
      .where(eq(people.id, uuid.parse(personId)));
  }, ["/", "/prospects/[id]"]);
}

// Enrolls every person at the given companies who has a usable channel.
export async function enrollCompaniesAction(companyIds: string[], campaignId: string) {
  return withHeldBack(await run(async () => {
    const rows = await getDatabase()
      .select({ id: people.id })
      .from(people)
      .where(and(inArray(people.companyId, uuids.max(25).parse(companyIds)), eq(people.stage, "new")))
      .limit(25);
    if (!rows.length) throw new Error("No new people at those companies yet. Use Find people first.");
    return enroll(
      rows.map((r) => r.id),
      uuid.parse(campaignId),
    );
  }, ["/", ...COMPANY_PATHS, "/campaigns", "/people"]));
}

export async function previewEmailAction(input: { messageId: string; body: string; subject?: string | null } | { personId: string; body: string }) {
  return run(() => previewEmail(z.union([
    z.object({ messageId: uuid, body: z.string().trim().min(1).max(5000), subject: z.string().trim().max(200).nullable().optional() }),
    z.object({ personId: uuid, body: z.string().trim().min(1).max(5000) }),
  ]).parse(input)));
}

export async function sendAction(
  messageId: string,
  edits: { subject?: string | null; body: string },
): Promise<ActionResult<SendOutcome>> {
  return run(async () => {
    const parsed = z
      .object({ subject: z.string().trim().max(200).nullable().optional(), body: z.string().trim().min(1).max(5000) })
      .parse(edits);
    return sendMessage(uuid.parse(messageId), parsed);
  }, ["/", "/prospects/[id]"]);
}

export async function skipAction(messageId: string) {
  return run(() => skipMessage(uuid.parse(messageId)), ["/"]);
}

export async function redraftAction(messageId: string) {
  return run(() => redraft(uuid.parse(messageId)), ["/"]);
}

export async function refreshAction() {
  return run(() => refresh(), ["/"]);
}

// ── Campaigns ───────────────────────────────────────────────────────────────

const campaignInput = z.object({
  id: uuid.optional(),
  name: z.string().trim().min(1).max(120),
  angle: z.string().trim().min(1).max(3000),
  steps: z.array(campaignStepSchema).min(1).max(8),
  active: z.boolean().default(true),
});

export async function saveCampaignAction(input: z.input<typeof campaignInput>) {
  return run(async () => {
    const parsed = campaignInput.parse(input);
    const database = getDatabase();
    if (parsed.id) {
      await database
        .update(campaigns)
        .set({ name: parsed.name, angle: parsed.angle, steps: parsed.steps, active: parsed.active, updatedAt: new Date() })
        .where(eq(campaigns.id, parsed.id));
      return parsed.id;
    }
    const [created] = await database
      .insert(campaigns)
      .values({ name: parsed.name, angle: parsed.angle, steps: parsed.steps, active: parsed.active })
      .returning({ id: campaigns.id });
    return created!.id;
  }, ["/campaigns", "/prospects", "/find"]);
}

// A campaign that isn't launched holds the people enrolled in it without
// drafting anything. Launching drafts their first steps onto Today; sending
// still waits for the owner's click there.
export async function launchCampaignAction(campaignId: string, launch: boolean) {
  const result = await run(async () => {
    const id = uuid.parse(campaignId);
    if (launch) return { ...(await launchCampaign(id)), enrolled: 0 };
    await getDatabase().update(campaigns).set({ active: false, updatedAt: new Date() }).where(eq(campaigns.id, id));
    return { drafted: 0, heldBack: [] as string[], enrolled: 0, waiting: 0 };
  }, ["/", "/campaigns", "/campaigns/[id]", "/projects/[id]", "/people"]);
  return withHeldBack(result);
}

// Finds people at the campaign's good-fit companies that have nobody its
// first step reaches. Stops in time to answer within the page's 300s.
export async function findCampaignPeopleAction(campaignId: string) {
  return run(() => findPeopleForCampaign(uuid.parse(campaignId), Date.now() + 200_000), ["/campaigns/[id]", "/people"]);
}

// A conversation's composer: a suggested answer (nothing saved), and the
// owner's Send, which goes through sendMessage like every other message.
const replyChannel = z.enum(["email", "linkedin_message", "x_dm", "slack"]);

export async function suggestReplyAction(personId: string, channel: string) {
  return run(() => suggestReply(uuid.parse(personId), replyChannel.parse(channel)));
}

export async function sendReplyAction(personId: string, input: { channel: string; body: string }) {
  return run(
    () =>
      sendReply(uuid.parse(personId), {
        channel: replyChannel.parse(input.channel),
        body: z.string().trim().min(1, "Write a reply first.").max(5000).parse(input.body),
      }),
    ["/", "/pipeline", "/pipeline/[id]"],
  );
}

export async function logReplyAction(personId: string, input: { channel: string; body: string }) {
  return run(
    () =>
      logInboundReply(uuid.parse(personId), {
        channel: replyChannel.parse(input.channel),
        body: z.string().trim().min(1, "Add a short note of what they replied.").max(5000).parse(input.body),
      }),
    ["/", "/projects", "/pipeline", "/pipeline/[id]", "/prospects/[id]"],
  );
}

// What the campaign would send one person, every step, without saving or
// sending anything.
export async function previewSequenceAction(campaignId: string, personId: string) {
  return run(() => previewSequence(uuid.parse(campaignId), uuid.parse(personId)));
}

// ── Projects ────────────────────────────────────────────────────────────────
// A project is a product being sold: its pitch and ideal customer drive
// research and drafts for its categories and campaigns.

const projectInput = productSchema.extend({ id: uuid.optional() });

export async function saveProjectAction(input: z.input<typeof projectInput>) {
  return run(async () => {
    const { id, ...values } = projectInput.parse(input);
    const database = getDatabase();
    if (id) {
      await database.update(projects).set({ ...values, updatedAt: new Date() }).where(eq(projects.id, id));
      return id;
    }
    const [created] = await database.insert(projects).values(values).returning({ id: projects.id });
    return created!.id;
  }, ["/projects", "/projects/[id]"]);
}

// ── Categories ────────────────────────────────────────────────────────────────

const categoryInput = z.object({
  id: uuid.optional(),
  projectId: uuid.nullable().default(null),
  name: z.string().trim().min(1, "Give the persona a name.").max(120),
  description: z.string().trim().max(1000).default(""),
  // YC directory phrases the hourly job sources new companies from.
  audience: z.string().trim().max(500).default(""),
  // Comma-separated job titles: the key stakeholders to find.
  targetTitles: z.string().max(800).default(""),
  campaignId: z.union([uuid, z.literal("")]).default(""),
  active: z.boolean().default(true),
});

export async function saveCategoryAction(input: z.input<typeof categoryInput>) {
  return run(async () => {
    const parsed = categoryInput.parse(input);
    const values = {
      ...(parsed.projectId ? { projectId: parsed.projectId } : {}),
      name: parsed.name,
      description: parsed.description || null,
      audience: parsed.audience || null,
      targetTitles: parseTitles(parsed.targetTitles),
      campaignId: parsed.campaignId || null,
      active: parsed.active,
    };
    const database = getDatabase();
    if (parsed.id) {
      await database.update(categories).set({ ...values, updatedAt: new Date() }).where(eq(categories.id, parsed.id));
      return parsed.id;
    }
    const [created] = await database.insert(categories).values(values).returning({ id: categories.id });
    return created!.id;
  }, ["/projects", "/projects/[id]", "/categories/[id]", "/prospects", "/find", "/campaigns/[id]"]);
}

// Its companies stay on file, just without a category.
export async function deleteCategoryAction(categoryId: string) {
  return run(async () => {
    await getDatabase().delete(categories).where(eq(categories.id, uuid.parse(categoryId)));
  }, ["/projects", "/projects/[id]", "/prospects", "/find", "/campaigns/[id]"]);
}

// Persona ideas from the project's pitch. Nothing is saved: the owner picks
// one, edits it, and saves it as their own.
export async function suggestPersonasAction(projectId: string) {
  return run(async () => {
    const id = uuid.parse(projectId);
    const database = getDatabase();
    const [project] = await database.select().from(projects).where(eq(projects.id, id)).limit(1);
    if (!project) throw new Error("Project not found.");
    const existing = await database
      .select({ name: categories.name, description: categories.description })
      .from(categories)
      .where(eq(categories.projectId, id));
    return suggestPersonas({ product: { name: project.name, url: project.url, pitch: project.pitch, icp: project.icp }, existing });
  });
}

// ── Settings ────────────────────────────────────────────────────────────────

export async function saveSettingsAction(input: z.input<typeof settingsSchema>) {
  return run(() => saveSettings(settingsSchema.parse(input)), ["/settings"]);
}

function workerClient() {
  const config = workerConfig();
  if (!config) throw new Error("The browser worker isn't configured.");
  return new LinkedinClient(config);
}

// The sign-in view: the owner signs in to LinkedIn inside the worker's own
// browser (LinkedIn revokes sessions copied from another browser). Typed text
// goes straight through to the worker; it is never stored or logged.
export async function openLinkedinLoginAction() {
  return run(() => workerClient().openLogin());
}

export async function linkedinLoginInputAction(events: unknown) {
  return run(() => workerClient().loginInput(linkedinLoginInputSchema.parse(events)));
}

export async function finishLinkedinLoginAction() {
  return run(async () => {
    const result = await workerClient().finishLogin();
    if (!result.signedIn) throw new Error(result.detail);
  }, ["/settings"]);
}

export async function cancelLinkedinLoginAction() {
  return run(() => workerClient().cancelLogin(), ["/settings"]);
}

export async function signOutLinkedinAction() {
  return run(() => workerClient().signOut(), ["/settings"]);
}

const KEY_LABELS = { github: "GitHub token", apollo: "Apollo key", exa: "Exa key" } as const;

export async function saveApiKeyAction(provider: keyof typeof KEY_LABELS, token: string) {
  return run(async () => {
    const parsedProvider = z.enum(["github", "apollo", "exa"]).parse(provider);
    const parsedToken = z.string().trim().min(8).max(500).parse(token);
    await saveConnection(parsedProvider, KEY_LABELS[parsedProvider], {
      token: parsedToken,
    });
  }, ["/settings", "/find"]);
}

export async function disconnectAction(provider: "gmail" | "github" | "apollo" | "exa") {
  return run(() => deleteConnection(z.enum(["gmail", "github", "apollo", "exa"]).parse(provider)), ["/settings"]);
}
