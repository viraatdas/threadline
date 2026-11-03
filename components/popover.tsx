"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "@/components/ui";

// A small panel anchored to its trigger; closes on outside click or Escape.
export function Popover({ trigger, label, children, align = "right", className }: { trigger: ReactNode; label: string; children: ReactNode; align?: "left" | "right"; className?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !ref.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  return (
    <span ref={ref} className="relative inline-block">
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="rounded-[6px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        {trigger}
      </button>
      {open ? (
        <span
          role="dialog"
          aria-label={label}
          className={cn(
            "absolute top-full z-40 mt-1.5 block w-80 rounded-[10px] border border-line bg-white p-3.5 text-left text-[12px] leading-5 text-ink-muted shadow-[0_12px_32px_oklch(0_0_0/0.12)]",
            align === "right" ? "right-0" : "left-0",
            className,
          )}
        >
          {children}
        </span>
      ) : null}
    </span>
  );
}
