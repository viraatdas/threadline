import Link from "next/link";
import type { ReactNode } from "react";

interface PageHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  back?: { href: string; label: string };
  // Tabs or filters that belong to the header, under its divider.
  children?: ReactNode;
}

export function PageHeader({ title, description, action, back, children }: PageHeaderProps) {
  return (
    <div className="border-b border-line">
      <div className="flex flex-col gap-4 pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0 max-w-3xl">
          {back ? (
            <Link href={back.href} className="mb-1 inline-block text-[12px] font-medium text-ink-muted hover:text-ink">
              ← {back.label}
            </Link>
          ) : null}
          <h1 className="text-[26px] leading-[1.15] font-semibold tracking-[-0.03em] text-ink">{title}</h1>
          {description ? <div className="mt-2 text-[14px] leading-6 text-ink-muted">{description}</div> : null}
        </div>
        {action ? <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div> : null}
      </div>
      {children}
    </div>
  );
}
