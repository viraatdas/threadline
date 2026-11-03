import { Send } from "lucide-react";

export function BrandMark({ project }: { project?: string | null | undefined }) {
  return (
    <div className="flex items-center gap-2.5" aria-label="Outbound home">
      <span className="grid size-8 place-items-center rounded-[9px] bg-ink text-white shadow-[0_1px_2px_oklch(0_0_0/0.12)]">
        <Send className="size-4" strokeWidth={2} aria-hidden="true" />
      </span>
      <span className="leading-tight">
        <span className="block text-[15px] font-semibold tracking-[-0.02em] text-ink">Outbound</span>
        {project ? <span className="block text-[11px] text-ink-faint">{project}</span> : null}
      </span>
    </div>
  );
}
