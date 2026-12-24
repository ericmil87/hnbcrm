import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { t } from "@lingui/core/macro";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { convexErrorOr } from "@/lib/errors";

interface ConfirmActionModalProps {
  open: boolean;
  title: string;
  confirmLabel: string;
  /** PT-BR text shown for anything that is not a `ConvexError` with a message. */
  errorFallback: string;
  variant?: "primary" | "danger";
  onClose: () => void;
  /** Runs the mutation; a rejection keeps the dialog open with the message. */
  onConfirm: () => Promise<void>;
  children: ReactNode;
}

function Body({ onClose, onConfirm, onPending, confirmLabel, errorFallback, variant, children }: Omit<ConfirmActionModalProps, "open" | "title"> & { onPending: (p: boolean) => void }) {
  const [pending, setPendingState] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  // The buttons are disabled while it runs, which drops the focus to the page behind: bring it back to the message.
  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);
  const setPending = (p: boolean) => {
    setPendingState(p);
    onPending(p);
  };
  const confirm = async () => {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      await onConfirm();
      setPending(false);
      onClose();
    } catch (err) {
      setError(convexErrorOr(err, errorFallback));
      setPending(false);
    }
  };
  return (
    <div className="space-y-4">
      {children}
      {error && (
        <p ref={errorRef} role="alert" tabIndex={-1} className="rounded-field border border-semantic-error/40 bg-semantic-error/10 p-3 text-sm text-semantic-error focus:outline-none focus-visible:ring-2 focus-visible:ring-semantic-error">
          {error}
        </p>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="secondary" size="lg" onClick={onClose} disabled={pending}>
          {t`Cancelar`}
        </Button>
        <Button type="button" variant={variant} size="lg" onClick={confirm} loading={pending}>
          {confirmLabel}
        </Button>
      </div>
    </div>
  );
}

/** Confirmation of an admin write (no Convex: the caller owns the mutation). Close is blocked while it runs. */
export function ConfirmActionModal({ open, title, onClose, ...body }: ConfirmActionModalProps) {
  const [pending, setPending] = useState(false);
  const close = () => {
    if (!pending) onClose();
  };
  return (
    <Modal open={open} onClose={close} title={title}>
      {open && <Body {...body} onClose={onClose} onPending={setPending} />}
    </Modal>
  );
}
