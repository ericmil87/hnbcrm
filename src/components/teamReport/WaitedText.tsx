import { WAIT_LATE_MIN } from "@/lib/chartMath";
import { elapsedText } from "@/lib/teamSnapshotView";
import { cn } from "@/lib/utils";

/** "há 3 h 20 min", em vermelho a partir de 2 h (o mesmo corte da régua). */
export function WaitedText({ since, now, className }: { since: number | null; now: number; className?: string }) {
  if (since === null) return <span className={className} />;
  const late = now - since >= WAIT_LATE_MIN * 60_000;
  return (
    <span className={cn("text-xs tabular-nums", late ? "font-semibold text-semantic-error" : "text-text-secondary", className)}>
      {elapsedText(since, now)}
    </span>
  );
}
