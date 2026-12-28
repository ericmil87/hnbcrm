import { useRef, useState } from "react";
import { Undo2, UserRoundCheck, Users } from "lucide-react";
import { toast } from "sonner";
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
  "inline-flex h-11 w-11 shrink-0 items-center justify-center gap-1.5 rounded-full text-xs font-medium transition-colors hover:bg-surface-overlay md:h-9 md:w-auto md:px-3 md:bg-surface-overlay/60 coarse:h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500";

/** Below `md` the control is icon only: this disc is what tells the states apart. */
const discClass = "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full md:h-auto md:w-auto md:bg-transparent";

const iconClass = "h-5 w-5 md:h-3.5 md:w-3.5";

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
        <UserRoundCheck aria-hidden className={cn("shrink-0", iconClass)} />
        <span className="hidden whitespace-nowrap md:inline">
          <Trans>Assumir conversa</Trans>
        </span>
      </button>
    );
  }

  const taken = state.kind === "taken";
  const firstName = state.ownerName.trim().split(/\s+/)[0];
  const label = !taken ? t`Em outra conversa` : state.mine ? t`Você assumiu` : t`${firstName} assumiu`;
  const ariaLabel = !taken
    ? t`Em outra conversa: o cliente já está com uma pessoa`
    : state.mine
      ? t`Você assumiu esta conversa`
      : t`${firstName} assumiu esta conversa`;
  const Icon = taken ? UserRoundCheck : Users;
  const run = (action: () => void) => {
    setOpen(false);
    action();
  };

  return (
    <>
      <button
        ref={anchor}
        type="button"
        onClick={() => {
          // A toast at the bottom would cover the sheet's action.
          if (!open && isMobile) toast.dismiss();
          setOpen(!open);
        }}
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={cn(triggerClass, "text-text-secondary", open && "bg-surface-overlay")}
      >
        <span
          className={cn(
            discClass,
            taken ? "bg-brand-600 text-white md:text-text-secondary" : "bg-semantic-warning/15 text-semantic-warning"
          )}
        >
          <Icon aria-hidden className={iconClass} />
        </span>
        <span className="hidden max-w-[7rem] truncate md:inline">{label}</span>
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
          <div className="space-y-2 px-4 pb-2 pt-1 text-sm text-text-secondary">
            <p className="font-medium text-text-primary">
              {taken ? (
                label
              ) : state.mine ? (
                <Trans>Este cliente já está com você em outra conversa.</Trans>
              ) : (
                <Trans>Este cliente já está com {firstName} em outra conversa.</Trans>
              )}
            </p>
            <p>
              {!taken ? (
                <Trans>Agentes de IA não enviam mensagens a este cliente, nem por aqui.</Trans>
              ) : state.heldElsewhere ? (
                <Trans>
                  Outra conversa deste cliente também está assumida. Liberar esta não libera os agentes de IA.
                </Trans>
              ) : (
                <Trans>Enquanto a conversa estiver assumida, agentes de IA não enviam mensagens ao cliente.</Trans>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={() => run(taken ? onResume : onAssume)}
            className="flex min-h-11 w-full items-center gap-2.5 border-t border-border px-4 py-2.5 text-left text-sm text-text-primary transition-colors hover:bg-surface-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500"
          >
            {taken ? <Undo2 size={16} aria-hidden /> : <UserRoundCheck size={16} aria-hidden />}
            {taken ? <Trans>Liberar para a IA</Trans> : <Trans>Assumir conversa</Trans>}
          </button>
        </div>
      </Popover>
    </>
  );
}
