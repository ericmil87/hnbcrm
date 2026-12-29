import { Trans } from "@lingui/react/macro";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useNow } from "@/hooks/useNow";
import { formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";

export interface SnapshotStampProps {
  /** Instante da foto mostrada; ausente = ainda carregando. */
  takenAt: number | undefined;
  isRefreshing: boolean;
  onRefresh: () => void;
  className?: string;
}

/** "Atualizado há X min" e o botão: a foto não se atualiza sozinha. */
export function SnapshotStamp({ takenAt, isRefreshing, onRefresh, className }: SnapshotStampProps) {
  const clock = useNow();
  const ago = takenAt === undefined ? null : formatRelative(takenAt, clock);
  return (
    <div className={cn("flex flex-wrap items-center gap-x-2 text-xs text-text-muted", className)}>
      {ago && (
        <span className="tabular-nums">
          <Trans>Atualizado {ago}</Trans>
        </span>
      )}
      <Button variant="ghost" size="sm" className="min-h-11 print:hidden" onClick={onRefresh} disabled={isRefreshing}>
        <RefreshCw size={16} aria-hidden="true" className={cn(isRefreshing && "motion-safe:animate-spin")} />
        <Trans>Atualizar</Trans>
      </Button>
    </div>
  );
}
