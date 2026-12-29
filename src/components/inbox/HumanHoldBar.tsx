import { Clock } from "lucide-react";
import { Trans } from "@lingui/react/macro";
import { Button } from "@/components/ui/Button";
import { holdSentence, type HumanHold } from "@/lib/humanHoldUi";

interface HumanHoldBarProps {
  hold: HumanHold | null;
  /** `inbox:reply`. */
  canReply: boolean;
  resuming: boolean;
  onResume: () => void;
}

/** One line under the conversation header; the full sentence also lives in the AI menu. */
export function HumanHoldBar({ hold, canReply, resuming, onResume }: HumanHoldBarProps) {
  if (!hold) return null;
  const sentence = holdSentence(hold);
  return (
    <div className="shrink-0 border-b border-border bg-surface-raised px-3 md:px-4">
      <div className="mx-auto flex min-h-11 w-full max-w-4xl items-center gap-2">
        <Clock size={14} className="shrink-0 text-ai-400" aria-hidden />
        <p className="min-w-0 flex-1 truncate text-xs text-text-secondary" title={sentence}>
          {sentence}
        </p>
        {hold.canResume && canReply && (
          <Button type="button" variant="ghost" size="sm" className="min-h-11 shrink-0" loading={resuming} onClick={onResume}>
            <Trans>Voltar agora</Trans>
          </Button>
        )}
      </div>
    </div>
  );
}
