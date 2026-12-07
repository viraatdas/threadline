"use client";

import { ExternalLink, MessageSquarePlus, Send, Sparkles } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { logReplyAction, previewEmailAction, sendReplyAction, suggestReplyAction, updatePersonAction } from "@/app/(app)/actions";
import { EmailPreviewDialog } from "@/components/email-preview";
import { Button, Select, Status, Textarea, cn, relativeTime } from "@/components/ui";
import { CHANNEL_LABELS, readSlackUrl, REPLY_INTENT_LABELS, type Channel, type ReplyIntent } from "@/lib/domain";
import type { ConversationData, EmailPreview } from "@/lib/engine";

const intentLabel = (intent: string | null | undefined) =>
  intent && intent in REPLY_INTENT_LABELS && intent !== "other" ? REPLY_INTENT_LABELS[intent as ReplyIntent] : null;

// One person, every message either way, and an answer box. Sending goes
// through the same path as Today's Send.
export function ConversationView({ data }: { data: ConversationData }) {
  const router = useRouter();
  const { person, company, campaign, project, conversation, entries } = data;
  const slackUrl = readSlackUrl(person.metadata);
  const [loggingReply, setLoggingReply] = useState(false);
  const [replyNote, setReplyNote] = useState("");
  const rawLogChannel = data.replyChannel ?? data.channels[0] ?? "slack";
  const [logChannel, setLogChannel] = useState<"email" | "linkedin_message" | "x_dm" | "slack">(
    slackUrl ? "slack" : rawLogChannel === "linkedin_invite" ? "linkedin_message" : rawLogChannel,
  );
  const [pending, startTransition] = useTransition();
  const stage = (next: "meeting" | "closed" | "active", done: string) =>
    startTransition(async () => {
      const result = await updatePersonAction(person.id, { stage: next });
      if (!result.ok) return void toast.error(result.error);
      toast.success(done);
      router.refresh();
    });
  const status =
    person.stage === "replied"
      ? conversation?.lastFrom === "us"
        ? "Waiting on them"
        : "Needs your reply"
      : person.stage === "meeting"
        ? "Meeting booked"
        : person.stage === "closed"
          ? person.closedReason === "unsubscribed"
            ? "Unsubscribed"
            : person.closedReason === "no_reply"
              ? "No reply"
              : "Closed"
          : person.stage === "active"
            ? "In sequence"
            : "Not contacted";
  const intent = intentLabel(conversation?.intent);

  return (
    <div>
      <div className="flex flex-col gap-4 border-b border-line pb-6 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0">
          <Link href="/pipeline" className="text-[12px] text-ink-muted hover:text-ink">
            ← Pipeline
          </Link>
          <h1 className="mt-1 text-[26px] leading-[1.15] font-semibold tracking-[-0.03em]">{person.name}</h1>
          <p className="mt-1 text-[13px] text-ink-muted">
            {person.title ?? "No title"}
            {company ? (
              <>
                {" · "}
                <Link href={`/prospects/${company.id}`} className="font-medium text-ink hover:underline">
                  {company.name}
                </Link>
              </>
            ) : null}
            {project || campaign ? (
              <span className="text-ink-faint">
                {" · "}
                {project ? `${project} · ` : ""}
                {campaign ? (
                  <Link href={`/campaigns/${campaign.id}`} className="hover:underline">
                    {campaign.name}
                  </Link>
                ) : null}
              </span>
            ) : null}
          </p>
          <p className="mt-2 flex flex-wrap items-center gap-3">
            <Status tone={status === "Needs your reply" ? "warning" : person.stage === "closed" ? "neutral" : "accent"}>{status}</Status>
            {intent ? <Status tone="blue">{intent}</Status> : null}
            {person.email ? <span className="text-[12px] text-ink-faint">{person.email}</span> : null}
            {slackUrl ? (
              <a href={slackUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[12px] text-ink-faint hover:text-ink">
                Slack <ExternalLink className="size-3" aria-hidden="true" />
              </a>
            ) : null}
            {person.linkedinUrl ? (
              <a href={person.linkedinUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[12px] text-ink-faint hover:text-ink">
                LinkedIn <ExternalLink className="size-3" aria-hidden="true" />
              </a>
            ) : null}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {person.stage !== "closed" ? (
            <Button size="sm" variant="secondary" disabled={pending} onClick={() => setLoggingReply(!loggingReply)}>
              <MessageSquarePlus className="size-3.5" aria-hidden="true" />
              Log reply
            </Button>
          ) : null}
          {person.stage === "replied" ? (
            <Button size="sm" variant="primary" disabled={pending} onClick={() => stage("meeting", "Meeting booked")}>
              Meeting booked
            </Button>
          ) : null}
          {conversation?.intent === "out_of_office" && person.stage === "replied" ? (
            <Button size="sm" disabled={pending} onClick={() => stage("active", "Sequence resumed")}>
              Resume sequence
            </Button>
          ) : null}
          {person.stage !== "closed" ? (
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => stage("closed", "Closed")}>
              {person.stage === "active" ? "Stop sequence" : "Close"}
            </Button>
          ) : null}
        </div>
      </div>

      {loggingReply ? (
        <form
          className="mt-4 max-w-3xl rounded-[10px] border border-line bg-surface-subtle p-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!replyNote.trim()) return;
            startTransition(async () => {
              const result = await logReplyAction(person.id, { channel: logChannel, body: replyNote.trim() });
              if (!result.ok) return void toast.error(result.error);
              toast.success("Logged reply and stopped open follow-ups");
              setReplyNote("");
              setLoggingReply(false);
              router.refresh();
            });
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[13px] font-medium">Log inbound reply (stops open sequence follow-ups)</p>
            <Select
              aria-label="Reply channel"
              value={logChannel}
              onChange={(event) => setLogChannel(event.target.value as "email" | "linkedin_message" | "x_dm" | "slack")}
              className="h-8 w-auto text-[12px]"
            >
              {(["slack", "x_dm", "email", "linkedin_message"] as const).map((option) => (
                <option key={option} value={option}>
                  {CHANNEL_LABELS[option]}
                </option>
              ))}
            </Select>
          </div>
          <Textarea
            aria-label="What they said"
            value={replyNote}
            onChange={(event) => setReplyNote(event.target.value)}
            rows={3}
            className="mt-2 bg-white"
            placeholder="Paste their Slack message or a quick note on what they replied…"
          />
          <div className="mt-2 flex justify-end gap-2">
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => setLoggingReply(false)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" variant="primary" disabled={pending || !replyNote.trim()}>
              Save reply
            </Button>
          </div>
        </form>
      ) : null}

      {data.gmailError ? (
        <p className="mt-4 text-[12px] text-warning">Couldn&apos;t read Gmail ({data.gmailError}); showing what Threadline has on file.</p>
      ) : null}

      <ol className="mt-6 space-y-3">
        {entries.length ? (
          entries.map((entry) => (
            <li
              key={entry.key}
              className={cn(
                "max-w-3xl rounded-[10px] border px-4 py-3",
                entry.from === "us" ? "ml-auto border-line bg-surface-subtle" : "border-line bg-white",
                entry.status === "draft" && "border-dashed",
              )}
            >
              <p className="flex flex-wrap items-center gap-x-2 text-[12px] text-ink-muted">
                <span className="font-medium text-ink">{entry.from === "us" ? "You" : person.name.split(/\s+/)[0]}</span>
                <span>{CHANNEL_LABELS[entry.channel]}</span>
                <span className="text-ink-faint">{entry.at ? relativeTime(entry.at) : ""}</span>
                {entry.status === "draft" ? <Status tone="warning">draft on Today</Status> : null}
                {entry.status === "sending" ? <Status tone="warning">sending</Status> : null}
                {entry.status === "failed" ? <Status tone="danger">failed</Status> : null}
                {intentLabel(entry.intent) ? <Status tone="blue">{intentLabel(entry.intent)}</Status> : null}
              </p>
              {entry.subject ? <p className="mt-1 text-[13px] font-medium">{entry.subject}</p> : null}
              <p className="mt-1 whitespace-pre-line text-[13px] leading-6">{entry.text || "(no text)"}</p>
            </li>
          ))
        ) : (
          <li className="text-[13px] text-ink-muted">Nothing sent or received yet.</li>
        )}
      </ol>

      {data.channels.length && person.stage !== "closed" ? <Composer data={data} /> : null}
    </div>
  );
}

function Composer({ data }: { data: ConversationData }) {
  const router = useRouter();
  const { person } = data;
  const [channel, setChannel] = useState<Channel>(data.replyChannel ?? data.channels[0]!);
  const [body, setBody] = useState("");
  const [preview, setPreview] = useState<EmailPreview | null>(null);
  const [pending, startTransition] = useTransition();
  const suggest = () =>
    startTransition(async () => {
      const result = await suggestReplyAction(person.id, channel);
      if (!result.ok) return void toast.error(result.error);
      setBody(result.data);
    });
  const send = () => {
    // X and Slack open directly inside the click, as Today does.
    if (channel === "x_dm") {
      const id = typeof person.metadata.xUserId === "string" && /^\d{1,25}$/.test(person.metadata.xUserId) ? person.metadata.xUserId : null;
      const target = id ? `https://x.com/messages/compose?recipient_id=${id}&text=${encodeURIComponent(body.trim())}` : person.twitterUrl;
      if (!target) return void toast.error("No X profile for this person.");
      window.open(target, "_blank", "noopener,noreferrer");
      void navigator.clipboard?.writeText(body.trim()).catch(() => undefined);
    } else if (channel === "slack") {
      const target = readSlackUrl(person.metadata);
      if (!target) return void toast.error("No Slack channel link for this person.");
      window.open(target, "_blank", "noopener,noreferrer");
      void navigator.clipboard?.writeText(body.trim()).catch(() => undefined);
    }
    startTransition(async () => {
      const result = await sendReplyAction(person.id, { channel, body });
      if (!result.ok) return void toast.error(result.error);
      const { outcome } = result.data;
      if (outcome.status === "sent")
        toast.success(channel === "x_dm" ? "Opened X; press send there" : channel === "slack" ? "Opened Slack; post there (copied)" : `Sent to ${person.name}`);
      else if (outcome.status === "pending") toast.message(outcome.detail);
      else return void toast.error(outcome.detail);
      setBody("");
      router.refresh();
    });
  };
  const reviewEmail = () => startTransition(async () => {
    const result = await previewEmailAction({ personId: person.id, body });
    if (!result.ok) return void toast.error(result.error);
    setPreview(result.data);
  });
  return (
    <section className="mt-6 max-w-3xl rounded-[10px] border border-line bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2">
        <p className="text-[13px] font-medium">Reply</p>
        <div className="flex items-center gap-2">
          <Select aria-label="Reply by" value={channel} onChange={(event) => setChannel(event.target.value as Channel)} className="h-8 w-auto text-[12px]">
            {data.channels.map((option) => (
              <option key={option} value={option}>
                {CHANNEL_LABELS[option]}
              </option>
            ))}
          </Select>
          <Button size="sm" variant="ghost" disabled={pending} onClick={suggest}>
            <Sparkles className="size-3.5" aria-hidden="true" />
            Suggest a reply
          </Button>
        </div>
      </div>
      <div className="px-4 py-3">
        <Textarea
          aria-label="Your reply"
          value={body}
          onChange={(event) => setBody(event.target.value)}
          rows={Math.min(14, Math.max(5, body.split("\n").length + 1))}
          placeholder={`Write to ${person.name.split(/\s+/)[0]}…`}
        />
        <p className="mt-2 text-[12px] text-ink-faint">
          {channel === "email"
            ? data.emailTarget
              ? "Goes in the same Gmail thread, with your signature."
              : "Starts a new email with your signature."
            : channel === "x_dm"
              ? "Opens X with this filled in; you press send there."
              : channel === "slack"
                ? "Opens Slack and copies your message; post it there."
                : "Sends from your LinkedIn through the browser worker in a minute or two."}
        </p>
      </div>
      <div className="flex justify-end border-t border-line px-4 py-3">
        <Button size="sm" variant="primary" disabled={pending || !body.trim()} onClick={channel === "email" ? reviewEmail : send}>
          <Send className="size-3.5" aria-hidden="true" />
          {pending ? "Working…" : channel === "email" ? "Preview email" : channel === "x_dm" ? "Open in X" : channel === "slack" ? "Open in Slack" : "Send"}
        </Button>
      </div>
      {preview ? <EmailPreviewDialog preview={preview} onClose={() => setPreview(null)} onConfirm={() => { setPreview(null); send(); }} /> : null}
    </section>
  );
}
