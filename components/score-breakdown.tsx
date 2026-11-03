"use client";

import { Popover } from "@/components/popover";
import { Score } from "@/components/ui";
import type { Rank } from "@/lib/rank";

const x = (value: number) => `× ${value.toFixed(2).replace(/0$/, "")}`;

// The score as a button; the panel shows the multiplication behind it, with
// the reason for each factor.
export function ScoreBreakdown({ rank }: { rank: Rank }) {
  const { fit, role, reach, lift } = rank.factors;
  const raw = fit * role * reach * lift;
  const [roleReason, fitReason, reachReason, ...rest] = rank.reasons;
  const liftReason = rest.find((reason) => reason.includes("reply"));
  const rows: { label: string; value: string; why?: string | undefined }[] = [
    { label: "Company fit", value: String(fit), why: fitReason },
    { label: "Role", value: x(role), why: roleReason },
    { label: "Reach", value: x(reach), why: reachReason },
    ...(lift !== 1 ? [{ label: "Replies so far", value: x(lift), why: liftReason }] : []),
  ];
  return (
    <Popover
      label="How this score is worked out"
      trigger={
        <span className="inline-flex h-7 min-w-9 items-center justify-center rounded-[6px] px-1.5 hover:bg-surface-subtle hover:shadow-[inset_0_0_0_1px_var(--line)]">
          <Score value={rank.score} />
        </span>
      }
    >
      <span className="block text-[13px] font-semibold text-ink">How {rank.score} is worked out</span>
      <span className="mt-2 block space-y-2">
        {rows.map((row) => (
          <span key={row.label} className="flex gap-3">
            <span className="w-14 shrink-0 text-right font-semibold text-ink tabular-nums">{row.value}</span>
            <span className="min-w-0">
              <span className="block font-medium text-ink">{row.label}</span>
              {row.why ? <span className="block">{row.why}</span> : null}
            </span>
          </span>
        ))}
        <span className="flex gap-3 border-t border-line pt-2">
          <span className="w-14 shrink-0 text-right font-semibold text-ink tabular-nums">= {rank.score}</span>
          <span>{raw > 100 ? "capped at 100" : "out of 100"}</span>
        </span>
      </span>
      <span className="mt-3 block border-t border-line pt-2 text-[11px] leading-4 text-ink-faint">
        Fit is research&apos;s 0–100 score for the company against this project&apos;s pitch (35 until researched). Role: decides 1,
        champions 0.9, hands-on 0.65, no title 0.5, unrelated 0.25; a title research names as the buyer counts 0.95. Reach:
        email 1 (guessed 0.8), LinkedIn only 0.75, X only 0.6, none 0.3, and 1 on the channel a campaign starts on. Once
        replies come in, roles that reply more or less than average move it between 0.5× and 2×.
      </span>
    </Popover>
  );
}
