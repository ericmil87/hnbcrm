import type { ReactNode } from "react";
import { AlertTriangle, Clock } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import type { AdminBadge } from "@/lib/adminLabels";
import { trialDaysLabel } from "@/lib/adminTrials";
import { EMPTY, formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Desktop layouts (tables) from md up; below it, cards. */
export function useIsDesktop(): boolean {
  return useMediaQuery("(min-width: 768px)");
}

const TONE_VARIANT = { success: "success", info: "info", warning: "warning", error: "error", default: "default" } as const;

export function AdminBadgeView({ badge }: { badge: AdminBadge }) {
  return <Badge variant={TONE_VARIANT[badge.tone]}>{badge.label}</Badge>;
}

export function AdminLoading() {
  return (
    <div className="flex justify-center py-16">
      <Spinner size="lg" />
    </div>
  );
}

export type PagedStatus = "LoadingFirstPage" | "CanLoadMore" | "LoadingMore" | "Exhausted";

/** "Carregar mais" footer of the paginated lists. */
export function LoadMoreFooter({ status, onLoadMore }: { status: PagedStatus; onLoadMore: () => void }) {
  if (status === "CanLoadMore" || status === "LoadingMore") {
    return (
      <div className="flex justify-center pt-2">
        <Button variant="secondary" size="lg" onClick={onLoadMore} loading={status === "LoadingMore"}>
          Carregar mais
        </Button>
      </div>
    );
  }
  return null;
}

/** Label/value list used by the detail cards. */
export function Facts({ items }: { items: ReadonlyArray<{ label: string; value: ReactNode }> }) {
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
      {items.map((it) => (
        <div key={it.label} className="min-w-0">
          <dt className="text-caption text-text-muted">{it.label}</dt>
          <dd className="break-words text-sm text-text-primary tabular-nums">{it.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export const ADMIN_TIME_ZONE = "America/Sao_Paulo";

const TONE_CLASS = { error: "text-semantic-error", warning: "text-semantic-warning", neutral: "text-text-secondary" } as const;

/** Trial end with days left as icon + text + color (never color alone). Paid-then-read-only rows are not a trial. */
export function TrialDaysBadge({ trialEnd, everPaid, now }: { trialEnd: number | null; everPaid: boolean; now: number }) {
  if (everPaid) return <span className="text-sm text-text-secondary">Leitura de quem já pagou</span>;
  const label = trialDaysLabel(trialEnd, now);
  if (!label || trialEnd === null) return <span className="text-sm text-text-muted">{EMPTY}</span>;
  const Icon = label.icon === "alert" ? AlertTriangle : Clock;
  return (
    <span className="block min-w-0">
      <span className="block text-sm tabular-nums text-text-primary">{formatDate(trialEnd, { timeZone: ADMIN_TIME_ZONE })}</span>
      <span className={cn("flex items-center gap-1 text-caption font-medium", TONE_CLASS[label.tone])}>
        <Icon size={14} aria-hidden="true" className="shrink-0" />
        {label.text}
      </span>
    </span>
  );
}

export function ActivatedBadge({ activated }: { activated: boolean }) {
  return <Badge variant={activated ? "success" : "default"}>{activated ? "Ativada" : "Não ativada"}</Badge>;
}
