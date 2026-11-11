"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";
import { toast } from "sonner";

import { disconnectAction, saveApiKeyAction, saveSettingsAction, signOutLinkedinAction } from "@/app/(app)/actions";
import { LinkedinLogin } from "@/components/linkedin-login";
import { PageHeader } from "@/components/shell/page-header";
import { Button, Field, Input, Status, TabNav, Textarea, cn, relativeTime } from "@/components/ui";
import type { Settings } from "@/lib/domain";
import type { SettingsData } from "@/lib/queries";
import { SETTINGS_TABS, type SettingsTab } from "@/lib/settings-tabs";

type Tone = "accent" | "warning" | "danger" | "neutral";

export function SettingsView({ data, tab, notice }: { data: SettingsData; tab: SettingsTab; notice?: { gmail?: string; reason?: string } }) {
  const linkedin = linkedinSummary(data.linkedin);
  const health: { label: string; tone: Tone; state: string; tab: SettingsTab }[] = [
    { label: "Gmail", tab: "accounts", ...(data.gmail ? (data.gmail.lastError ? { tone: "warning", state: "needs a look" } : { tone: "accent", state: "connected" }) : { tone: "danger", state: "not connected" }) },
    { label: "LinkedIn", tab: "accounts", ...linkedin },
    { label: "X", tab: "accounts", tone: "neutral", state: "send in X" },
    { label: "Apollo", tab: "sources", ...(data.keys.apollo ? { tone: "accent", state: "on" } : { tone: "neutral", state: "off" }) },
    { label: "Exa", tab: "sources", ...(data.keys.exa ? { tone: "accent", state: "on" } : { tone: "neutral", state: "off" }) },
    { label: "GitHub", tab: "sources", ...(data.keys.github ? { tone: "accent", state: "on" } : { tone: "neutral", state: "off" }) },
  ];
  const problems = data.runtime.health?.problems ?? [];
  return (
    <div>
      <PageHeader title="Settings" description="The accounts messages go out from, where prospects come from, how you sign off, and how much goes out each day.">
        <TabNav label="Settings" items={SETTINGS_TABS.map((item) => ({ href: `/settings?tab=${item.key}`, label: item.label, active: tab === item.key }))} />
      </PageHeader>

      <div className="mt-6 grid grid-cols-2 gap-px overflow-hidden rounded-[10px] border border-line bg-line sm:grid-cols-3 lg:grid-cols-6">
        {health.map((item) => (
          <Link key={item.label} href={`/settings?tab=${item.tab}`} className="group bg-white px-4 py-3 transition-colors hover:bg-surface-subtle">
            <span className="flex items-center justify-between text-[13px] font-semibold text-ink">
              {item.label}
              <ChevronRight className="size-3.5 text-ink-faint opacity-0 transition-opacity group-hover:opacity-100" aria-hidden="true" />
            </span>
            <span className="mt-1 block">
              <Status tone={item.tone}>{item.state}</Status>
            </span>
          </Link>
        ))}
      </div>
      {problems.length ? (
        <div className="mt-3 rounded-[10px] border border-[oklch(0.88_0.06_80)] bg-[oklch(0.98_0.02_85)] px-4 py-3 text-[13px] text-ink">
          <p className="font-medium">The last hourly check found {problems.length === 1 ? "a problem" : `${problems.length} problems`}:</p>
          <ul className="mt-1 list-disc pl-5 text-ink-muted">
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </div>
      ) : data.runtime.health ? (
        <p className="mt-2 text-[12px] text-ink-faint">Hourly check {relativeTime(data.runtime.health.checkedAt)}: everything working.</p>
      ) : null}

      {notice?.gmail === "connected" ? <p className="mt-4"><Status tone="accent">Gmail connected.</Status></p> : null}
      {notice?.gmail === "error" ? <p className="mt-4"><Status tone="danger">Gmail connection failed: {notice.reason ?? "unknown error"}</Status></p> : null}

      <div className="mt-8 max-w-4xl">
        {tab === "accounts" ? <Accounts data={data} /> : null}
        {tab === "sources" ? <Sources data={data} /> : null}
        {tab === "sending" ? <SendingForm settings={data.settings} /> : null}
        {tab === "limits" ? <LimitsForm settings={data.settings} /> : null}
      </div>
    </div>
  );
}

function linkedinSummary(linkedin: SettingsData["linkedin"]): { tone: Tone; state: string } {
  switch (linkedin.state) {
    case "unconfigured":
      return { tone: "neutral", state: "not set up" };
    case "unreachable":
      return { tone: "danger", state: "worker down" };
    case "signed_out":
      return { tone: "warning", state: "signed out" };
    case "signed_in":
      return linkedin.home?.online === false ? { tone: "warning", state: "home offline" } : { tone: "accent", state: "signed in" };
  }
}

function useAct() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const act = (work: () => Promise<{ ok: boolean; error?: string }>, success: string) =>
    startTransition(async () => {
      const result = await work();
      if (!result.ok) return void toast.error(result.error ?? "Failed");
      toast.success(success);
      router.refresh();
    });
  return { pending, act };
}

// One connected service: what it is and its state on the left, what to do on the right.
function Card({ title, state, description, children }: { title: string; state: ReactNode; description: ReactNode; children?: ReactNode }) {
  return (
    <section className="rounded-[12px] border border-line bg-white">
      <div className="flex flex-wrap items-start justify-between gap-3 px-5 pt-4">
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-ink">{title}</h2>
          <div className="mt-1 max-w-2xl text-[13px] leading-5 text-ink-muted">{description}</div>
        </div>
        <div className="shrink-0 pt-0.5">{state}</div>
      </div>
      <div className="px-5 pt-3 pb-4">{children}</div>
    </section>
  );
}

function Accounts({ data }: { data: SettingsData }) {
  const { pending, act } = useAct();
  return (
    <div className="space-y-4">
      <Card
        title="Gmail"
        state={data.gmail ? <Status tone={data.gmail.lastError ? "warning" : "accent"}>{data.gmail.label}</Status> : <Status tone="danger">not connected</Status>}
        description="Sends the emails you approve, from your own address, and reads only what it needs to notice replies and bounces."
      >
        {data.gmail?.lastError ? <p className="mb-3 text-[13px] text-danger">Last error: {data.gmail.lastError}</p> : null}
        <div className="flex gap-2">
          <a
            href="/api/integrations/gmail/connect?returnTo=/settings"
            className="inline-flex h-8 items-center rounded-[7px] bg-accent px-3 text-[12px] font-medium text-white hover:bg-accent-strong"
          >
            {data.gmail ? "Reconnect" : "Connect Gmail"}
          </a>
          {data.gmail ? (
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => act(() => disconnectAction("gmail"), "Gmail disconnected")}>
              Disconnect
            </Button>
          ) : null}
        </div>
      </Card>

      <Card
        title="LinkedIn"
        state={<LinkedinState linkedin={data.linkedin} />}
        description="Connection requests and messages go out from your LinkedIn, each only after you click Send, through a browser you sign in to yourself. Keep the daily limit low: LinkedIn may restrict accounts that automate."
      >
        <div className="flex flex-wrap items-center gap-2">
          <LinkedinLogin
            signedIn={data.linkedin.state === "signed_in"}
            disabled={pending || !(data.linkedin.state === "signed_in" || data.linkedin.state === "signed_out") || data.linkedin.home?.online === false}
          />
          {data.linkedin.state === "signed_in" ? (
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => act(() => signOutLinkedinAction(), "LinkedIn signed out on the worker")}>
              Sign out on worker
            </Button>
          ) : null}
        </div>
        <details className="group mt-3 text-[13px] leading-5 text-ink-muted">
          <summary className="cursor-pointer list-none font-medium text-ink-muted hover:text-ink">
            <span className="inline-flex items-center gap-1">
              <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" aria-hidden="true" />
              How this works
            </span>
          </summary>
          <div className="mt-2 space-y-2 pl-5">
            <p>
              A{" "}
              <a className="underline" href="https://github.com/browser-use/browser-use" target="_blank" rel="noreferrer">
                browser-use
              </a>{" "}
              worker (Fly app <code className="rounded bg-surface-subtle px-1">threadline-browser</code>) drives a Chromium that only visits
              linkedin.com. It searches for people, sends connection requests and messages, and reads your inbox list for replies.
            </p>
            <ol className="list-decimal space-y-1 pl-5">
              <li>
                Once: make an always-on computer at home a Tailscale exit node (the worker&apos;s TS_EXIT_NODE). The browser only goes out
                through it, so LinkedIn sees your home connection. While it&apos;s offline, LinkedIn actions wait.
              </li>
              <li>
                Click Sign in to LinkedIn, then use the page that appears like a normal browser (paste works; LinkedIn may ask for a
                code). Click Done once you see your feed. LinkedIn cancels logins copied from another browser, so this is the way in.
              </li>
            </ol>
          </div>
        </details>
      </Card>
      <Card
        title="X"
        state={<Status tone="neutral">send in X</Status>}
        description="Uses the X account signed in to your browser. Today opens your draft in X, where you review it and press Send."
      >
        <a
          href="https://x.com/messages"
          target="_blank"
          rel="noreferrer"
          className="inline-flex h-8 items-center rounded-[7px] bg-accent px-3 text-[12px] font-medium text-white hover:bg-accent-strong"
        >
          Open X / sign in
        </a>
        <p className="mt-3 text-[13px] leading-5 text-ink-muted">
          Your X login stays in your browser. Opened drafts stay in Today’s Recently handled tab. X replies aren’t checked automatically; update the person’s stage when they reply.
        </p>
      </Card>
    </div>
  );
}

const KEYS = [
  {
    key: "exa",
    name: "Exa",
    help: "Every day, finds new companies whose product matches each persona, and finds decision makers at good fits from public profiles. About $0.007 a search.",
    link: "https://dashboard.exa.ai/api-keys",
  },
  {
    key: "apollo",
    name: "Apollo",
    help: "People search by company domain, verified email lookups for the best decision makers (one credit each, see Daily limits), and company size and funding.",
    link: "https://app.apollo.io/#/settings/integrations/api",
  },
  {
    key: "github",
    name: "GitHub",
    help: "Lets Find scan GitHub Actions workflows for macOS and Xcode jobs, and research check a company's org. A fine-grained token with no extra permissions is enough.",
    link: "https://github.com/settings/personal-access-tokens",
  },
] as const;

function Sources({ data }: { data: SettingsData }) {
  const { pending, act } = useAct();
  const [keys, setKeys] = useState({ github: "", apollo: "", exa: "" });
  return (
    <div className="space-y-4">
      <p className="text-[13px] leading-6 text-ink-muted">
        Optional keys for finding companies and people. Each is encrypted when saved and never shown again. The YC directory, Hacker News
        and X need no key here.
      </p>
      {KEYS.map(({ key, name, help, link }) => (
        <Card
          key={key}
          title={name}
          state={data.keys[key] ? <Status tone="accent">{data.keys[key] === "env" ? "on (set in Vercel)" : "on"}</Status> : <Status>off</Status>}
          description={
            <>
              {help}{" "}
              <a href={link} target="_blank" rel="noreferrer" className="font-medium text-accent-strong hover:underline">
                Get a key
              </a>
            </>
          }
        >
          <form
            id={key === "github" ? "keys" : undefined}
            className="flex max-w-xl gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              act(() => saveApiKeyAction(key, keys[key]), `${name} key saved`);
              setKeys({ ...keys, [key]: "" });
            }}
          >
            <Input
              type="password"
              autoComplete="off"
              value={keys[key]}
              onChange={(event) => setKeys({ ...keys, [key]: event.target.value })}
              placeholder={data.keys[key] ? "Paste a new key to replace it" : "Paste key"}
              aria-label={`${name} key`}
            />
            <Button type="submit" size="sm" variant="primary" className="h-9" disabled={pending || keys[key].length < 8}>
              Save
            </Button>
            {data.keys[key] === "stored" ? (
              <Button size="sm" variant="ghost" className="h-9" disabled={pending} onClick={() => act(() => disconnectAction(key), `${name} key removed`)}>
                Remove
              </Button>
            ) : null}
          </form>
        </Card>
      ))}
    </div>
  );
}

function useSettingsForm(settings: Settings) {
  const router = useRouter();
  const [form, setForm] = useState(settings);
  const [pending, startTransition] = useTransition();
  const save = (event: { preventDefault: () => void }) => {
    event.preventDefault();
    startTransition(async () => {
      const result = await saveSettingsAction(form);
      if (!result.ok) return void toast.error(result.error);
      toast.success("Saved");
      router.refresh();
    });
  };
  const dirty = JSON.stringify(form) !== JSON.stringify(settings);
  return { form, setForm, pending, save, dirty };
}

function SaveBar({ pending, dirty }: { pending: boolean; dirty: boolean }) {
  return (
    <div className="flex items-center gap-3 border-t border-line px-5 py-3">
      <Button type="submit" variant="primary" disabled={pending || !dirty}>
        {pending ? "Saving…" : "Save"}
      </Button>
      {dirty ? <span className="text-[12px] text-ink-muted">Unsaved changes</span> : null}
    </div>
  );
}

function SendingForm({ settings }: { settings: Settings }) {
  const { form, setForm, pending, save, dirty } = useSettingsForm(settings);
  return (
    <form onSubmit={save} className="rounded-[12px] border border-line bg-white">
      <div className="grid gap-5 px-5 py-5">
        <div className="max-w-sm">
          <Field label="Your name" hint="How you sign drafts.">
            <Input value={form.senderName} onChange={(event) => setForm({ ...form, senderName: event.target.value })} required />
          </Field>
        </div>
        <Field label="Email signature" hint="Added to every email exactly as written. For US commercial email, include a postal address.">
          <Textarea rows={4} value={form.signature} onChange={(event) => setForm({ ...form, signature: event.target.value })} />
        </Field>
        <p className="text-[12px] text-ink-muted">
          What you&apos;re selling (the pitch research and drafts use) is on each project&apos;s Overview.
        </p>
      </div>
      <SaveBar pending={pending} dirty={dirty} />
    </form>
  );
}

const LIMITS = [
  { key: "dailyEmailLimit", label: "Emails", unit: "per 24 hours", max: 200, hint: "Sends past this wait until tomorrow." },
  { key: "dailyLinkedinLimit", label: "LinkedIn actions", unit: "per 24 hours", max: 100, hint: "Invites and messages together. Keep it low." },
  { key: "inviteNoteLimit", label: "Invite note length", unit: "characters", max: 300, hint: "200 on free LinkedIn, 300 on Premium." },
  { key: "dailyActivityReads", label: "LinkedIn post reads", unit: "per 24 hours", max: 100, hint: "Recent posts read before drafting. 0 turns it off." },
  { key: "dailyApolloLookups", label: "Apollo email lookups", unit: "per day", max: 500, hint: "One Apollo credit each, for the best decision makers without an email. 0 turns it off." },
] as const;

function LimitsForm({ settings }: { settings: Settings }) {
  const { form, setForm, pending, save, dirty } = useSettingsForm(settings);
  return (
    <form onSubmit={save} className="rounded-[12px] border border-line bg-white">
      <ul className="divide-y divide-line">
        {LIMITS.map((limit) => (
          <li key={limit.key} className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
            <label htmlFor={limit.key} className="min-w-0 max-w-xl">
              <span className="block text-[13px] font-semibold text-ink">{limit.label}</span>
              <span className="block text-[12px] leading-5 text-ink-muted">{limit.hint}</span>
            </label>
            <span className="flex items-center gap-2 text-[12px] text-ink-muted">
              <Input
                id={limit.key}
                type="number"
                min={0}
                max={limit.max}
                value={form[limit.key]}
                onChange={(event) => setForm({ ...form, [limit.key]: Number(event.target.value) })}
                className={cn("w-24 text-right tabular-nums")}
              />
              <span className="w-24">{limit.unit}</span>
            </span>
          </li>
        ))}
      </ul>
      <SaveBar pending={pending} dirty={dirty} />
    </form>
  );
}

function LinkedinState({ linkedin }: { linkedin: SettingsData["linkedin"] }) {
  const summary = linkedinSummary(linkedin);
  const detail =
    linkedin.state === "signed_in" && linkedin.verifiedAt
      ? `checked ${relativeTime(linkedin.verifiedAt)}`
      : linkedin.state === "signed_out"
        ? linkedin.lastCheck
        : null;
  const home = linkedin.state === "signed_in" || linkedin.state === "signed_out" ? linkedin.home : null;
  return (
    <div className="space-y-0.5 text-right">
      <Status tone={summary.tone}>{summary.state}</Status>
      {detail ? <p className="text-[11px] text-ink-faint">{detail}</p> : null}
      {home ? <p className="text-[11px] text-ink-faint">{home.online ? "home connection online" : `home connection offline: ${home.detail}`}</p> : null}
    </div>
  );
}
