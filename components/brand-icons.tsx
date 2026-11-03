// Small marks for the places people are reached; lucide has no brand icons.
export function LinkedinMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" className={className} aria-hidden="true">
      <path d="M3.5 1h9A2.5 2.5 0 0 1 15 3.5v9a2.5 2.5 0 0 1-2.5 2.5h-9A2.5 2.5 0 0 1 1 12.5v-9A2.5 2.5 0 0 1 3.5 1Zm0 1.4c-.6 0-1.1.5-1.1 1.1v9c0 .6.5 1.1 1.1 1.1h9c.6 0 1.1-.5 1.1-1.1v-9c0-.6-.5-1.1-1.1-1.1h-9Z" />
      <circle cx="5" cy="5.1" r="1" />
      <rect x="4.15" y="6.7" width="1.7" height="4.9" rx=".3" />
      <path d="M7.4 6.7h1.6v.75c.35-.55 1-.9 1.85-.9 1.45 0 2.15.95 2.15 2.55v2.5h-1.7V9.35c0-.8-.25-1.3-.95-1.3-.75 0-1.25.55-1.25 1.4v2.15H7.4z" />
    </svg>
  );
}

export function XMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" className={className} aria-hidden="true">
      <path d="M2.2 2h3.6l2.75 3.85L11.9 2h1.7L9.35 6.95 14 14h-3.6L7.4 9.8 3.8 14H2.1l4.45-5.15Zm2.3 1.25 6.6 9.5h1.05l-6.6-9.5Z" />
    </svg>
  );
}
