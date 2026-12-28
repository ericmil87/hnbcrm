import { useRef, useState } from "react";
import { Undo2, UserRoundCheck } from "lucide-react";
import { Popover } from "@/components/ui/Popover";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import type { ManualTakeoverState } from "@/lib/manualTakeover";
import { cn } from "@/lib/utils";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

interface ManualTakeoverControlProps {
  state: ManualTakeoverState;
  onAssume: () => void;
  onResume: () => void;
}

const triggerClass =
  "inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-full px-2 text-xs font-medium transition-colors hover:bg-surface-overlay md:h-9 md:px-3 md:bg-surface-overlay/60 coarse:h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500";

/** Header control for taking over a conversation when the native AI menu is absent. */
export function ManualTakeoverControl({ state, onAssume, onResume }: ManualTakeoverControlProps) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const isMobile = useMediaQuery("(max-width: 767px)");

  if (state.kind === "assume") {
    return (
      <button
        type="button"
        onClick={onAssume}
        aria-label={t`Assumir conversa`}
        className={cn(triggerClass, "text-brand-500")}
      >
        <UserRoundCheck size={14} aria-hidden className="shrink-0" />
        <span className="whitespace-nowrap md:hidden">
          <Trans>Assumir</Trans>
        </span>
        <span className="hidden whitespace-nowrap md:inline">
          <Trans>Assumir conversa</Trans>
        </span>
      </button>
    );
  }

  const firstName = state.ownerName.trim().split(/\s+/)[0];
  const label = state.mine ? t`Você assumiu` : t`${firstName} assumiu`;

  return (
    <>
      <button
        ref={anchor}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={cn(triggerClass, "text-text-secondary", open && "bg-surface-overlay")}
      >
        <UserRoundCheck size={14} aria-hidden className="shrink-0" />
        <span className="max-w-[7rem] truncate">{label}</span>
      </button>
      <Popover
        open={open}
        onOpenChange={setOpen}
        anchor={anchor}
        align="end"
        sheet={isMobile}
        role="dialog"
        aria-label={t`Atendimento da conversa`}
        className={cn("py-2", !isMobile && "w-72")}
      >
        <div className="flex flex-col">
          <p className="px-4 pb-2 pt-1 text-sm text-text-secondary">
            <Trans>Enquanto a conversa estiver assumida, agentes de IA não enviam mensagens ao cliente.</Trans>
          </p>
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onResume();
            }}
            className="flex min-h-11 w-full items-center gap-2.5 border-t border-border px-4 py-2.5 text-left text-sm text-text-primary transition-colors hover:bg-surface-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500"
          >
            <Undo2 size={16} aria-hidden />
            <Trans>Liberar para a IA</Trans>
          </button>
        </div>
      </Popover>
    </>
  );
}
