import type { ReactNode } from "react";
import { AlertTriangle, Circle, CircleCheck, Clock } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import type { AdminBadge } from "@/lib/adminLabels";
import { trialDaysLabel, trialEndSummary } from "@/lib/adminTrials";
import { EMPTY, formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { EmptyValue } from "./AdminTable";

/** Desktop layouts (tables) from md up; below it, cards. */
export function useIsDesktop(): boolean {
  return useMediaQuery("(min-width: 768px)");
}

const TONE_VARIANT = { success: "success", info: "info", warning: "warning", error: "error", default: "default" } as const;

export function AdminBadgeView({ badge }: { badge: AdminBadge }) {
  return <Badge variant={TONE_VARIANT[badge.tone]} className="whitespace-nowrap">{badge.label}</Badge>;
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

/**
 * Activation as icon + text on one line (not a pill): green check "Ativada", muted hollow circle "Não ativada".
 * `iconFrom60` (table cells): below a 60rem card only the icon shows (the text stays for screen readers).
 */
export function ActivationMark({ activated, iconFrom60 = false }: { activated: boolean; iconFrom60?: boolean }) {
  const Icon = activated ? CircleCheck : Circle;
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap text-sm", activated ? "text-semantic-success" : "text-text-muted")}>
      <Icon size={16} aria-hidden="true" className="shrink-0" />
      <span className={cn("whitespace-nowrap", iconFrom60 && "sr-only [@container_(min-width:60rem)]:not-sr-only [@container_(min-width:60rem)]:whitespace-nowrap")}>{activated ? "Ativada" : "Não ativada"}</span>
    </span>
  );
}

/** Trial end on ONE line: "21/12/2026 · faltam 10 dias" (urgency tone + icon kept). Paid-then-read-only is not a trial. */
export function TrialEndLine({ trialEnd, everPaid, now }: { trialEnd: number | null; everPaid: boolean; now: number }) {
  if (everPaid) return <span className="block truncate text-sm text-text-secondary">Leitura de quem já pagou</span>;
  const label = trialDaysLabel(trialEnd, now);
  if (!label || trialEnd === null) return <EmptyValue />;
  const Icon = label.icon === "alert" ? AlertTriangle : Clock;
  return (
    <span className="flex items-center gap-1.5 whitespace-nowrap">
      <span className="shrink-0 text-sm tabular-nums text-text-primary">{formatDate(trialEnd, { timeZone: ADMIN_TIME_ZONE })}</span>
      <span aria-hidden="true" className="shrink-0 text-text-muted">·</span>
      <span className={cn("flex items-center gap-1 text-caption font-medium", TONE_CLASS[label.tone])}>
        <Icon size={14} aria-hidden="true" className="shrink-0" />
        {label.text}
      </span>
    </span>
  );
}

/** Caption line of a company status: "termina 21/12 · faltam 10 dias" with icon + tone. */
export function TrialSummaryLine({ trialEnd, now }: { trialEnd: number | null; now: number }) {
  const s = trialEndSummary(trialEnd, now, ADMIN_TIME_ZONE);
  if (!s) return null;
  const Icon = s.icon === "alert" ? AlertTriangle : Clock;
  return (
    <span className={cn("flex min-w-0 items-center gap-1 whitespace-nowrap text-caption font-medium tabular-nums", TONE_CLASS[s.tone])} title={s.full}>
      <Icon size={14} aria-hidden="true" className="shrink-0" />
      <span className="truncate">{s.text}</span>
    </span>
  );
}
