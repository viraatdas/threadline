"use client";

import { useEffect, useId, useRef } from "react";

import { Button } from "@/components/ui";
import type { EmailPreview } from "@/lib/engine";

export function EmailPreviewDialog({ preview, onClose, onConfirm }: { preview: EmailPreview; onClose: () => void; onConfirm: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const confirmed = useRef(false);
  const titleId = useId();
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return (
    <dialog ref={dialog} aria-labelledby={titleId} onCancel={onClose}
      className="fixed inset-0 m-auto max-h-[85dvh] w-[calc(100%-2rem)] max-w-2xl overflow-y-auto rounded-[10px] border border-line bg-white p-0 text-ink shadow-xl backdrop:bg-black/30">
      <header className="border-b border-line px-5 py-4">
        <h2 id={titleId} className="text-[18px] font-semibold">Send this email?</h2>
        <p className="mt-1 text-[13px] text-ink-muted">Review the final message, including your signature.</p>
      </header>
      <div className="px-5 py-4">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-[13px]">
          <dt className="text-ink-muted">From</dt><dd>{preview.senderName}</dd>
          <dt className="text-ink-muted">To</dt><dd className="break-words">{preview.name} &lt;{preview.to}&gt;</dd>
          <dt className="text-ink-muted">Subject</dt><dd className="break-words font-medium">{preview.subject}</dd>
        </dl>
        <p className="mt-4 border-t border-line pt-4 whitespace-pre-wrap break-words text-[14px] leading-6">{preview.body}</p>
      </div>
      <footer className="sticky bottom-0 flex justify-end gap-2 border-t border-line bg-white px-5 py-3">
        <Button autoFocus onClick={onClose}>Back to editing</Button>
        <Button variant="primary" onClick={() => {
          if (confirmed.current) return;
          confirmed.current = true;
          onConfirm();
        }}>Yes, send email</Button>
      </footer>
    </dialog>
  );
}
