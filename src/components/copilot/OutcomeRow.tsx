import { t } from "@lingui/core/macro";
import { Ban, CheckCircle2, Clock } from "lucide-react";
import type { ProposalOutcome } from "@/lib/copilotTurns";
import { formatTime } from "@/lib/format";
import { tServer } from "@/i18n/serverText";
import { cn } from "@/lib/utils";

/** What happened to a proposal, kept in the conversation where it happened. */
export function OutcomeRow({ outcome }: { outcome: ProposalOutcome }) {
  const { status, title, time, resultMessage } = outcome;
  const Icon = status === "executed" ? CheckCircle2 : status === "canceled" ? Ban : Clock;
  const word =
    status === "executed" ? t`Confirmada` : status === "canceled" ? t`Cancelada` : t`Venceu`;
  return (
    <div
      role="group"
      aria-label={title}
      tabIndex={-1}
      data-testid="proposal-outcome"
      data-outcome-id={outcome.id}
      data-status={status}
      className="flex items-start gap-2 rounded-md text-caption text-text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
    >
      <Icon
        size={14}
        className={cn("mt-0.5 shrink-0", status === "executed" && "text-semantic-success")}
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1 break-words">
        <p>
          <span className="text-text-secondary">{title}</span>
          {" · "}
          {word}
          {time !== null && <span className="tabular-nums"> · {formatTime(time)}</span>}
        </p>
        {resultMessage && <p className="whitespace-pre-wrap">{tServer(resultMessage)}</p>}
      </div>
    </div>
  );
}
