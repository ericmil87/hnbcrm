import { Clock } from "lucide-react";
import { Trans } from "@lingui/react/macro";
import { Button } from "@/components/ui/Button";
import { autoReturnSentence } from "@/lib/assumeIdleUi";
import { holdSentence, type HumanHold } from "@/lib/humanHoldUi";
import { cn } from "@/lib/utils";

interface HumanHoldBarProps {
  hold: HumanHold | null;
  /** `inbox:reply`. */
  canReply: boolean;
  resuming: boolean;
  onResume: () => void;
  /** Scheduled return to the AI (`autoReturnAtOf`); shown only when there is no hold, so there is one line. */
  autoReturnAt?: number | null;
}

/** One line under the conversation header; the full sentence also lives in the AI menu. */
export function HumanHoldBar({ hold, canReply, resuming, onResume, autoReturnAt }: HumanHoldBarProps) {
  const sentence = hold ? holdSentence(hold) : autoReturnAt ? autoReturnSentence(autoReturnAt, Date.now()) : null;
  if (!sentence) return null;
  return (
    <div className="shrink-0 border-b border-border bg-surface-raised px-3 md:px-4">
      <div className={cn("mx-auto flex w-full max-w-4xl items-center gap-2", hold ? "min-h-11" : "min-h-8")}>
        <Clock size={14} className="shrink-0 text-ai-400" aria-hidden />
        <p className="min-w-0 flex-1 truncate text-xs text-text-secondary" title={sentence}>
          {sentence}
        </p>
        {hold?.canResume && canReply && (
          <Button type="button" variant="ghost" size="sm" className="min-h-11 shrink-0" loading={resuming} onClick={onResume}>
            <Trans>Voltar agora</Trans>
          </Button>
        )}
      </div>
    </div>
  );
}
