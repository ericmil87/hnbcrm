import { t } from "@lingui/core/macro";
import { Globe } from "lucide-react";
import { cardCopy } from "@/components/cards/cardCopy";
import { useCardQuery } from "@/components/cards/CardDataProvider";
import { CardFrame } from "@/components/cards/CardFrame";
import type { CardProps, CardStatus } from "@/components/cards/registry";
import { useNow } from "@/hooks/useNow";
import { buildClientDescription, ENTITY_ICONS } from "@/lib/auditUtils";
import { formatRelative } from "@/lib/format";
import { TAB_ROUTES } from "@/lib/routes";
import { api } from "../../../../../convex/_generated/api";
import type { ResolvedLabels } from "../../../../../convex/lib/orgLabels";
import { statusOf } from "../data";

const VISIBLE = { M: 6, G: 12 };

/** Os campos usados de `auditLogs.getAuditLogs`. */
export interface ActivityLog {
  _id: string;
  action: string;
  entityType: string;
  description?: string;
  actorName: string;
  createdAt: number;
}

/** Leitura pontual, com poucas linhas: a auditoria muda a cada ação da conta. */
export function RecentActivityCard({ organizationId, size, labels }: CardProps) {
  const clock = useNow();
  const result = useCardQuery(api.auditLogs.getAuditLogs, { organizationId, limit: size === "G" ? VISIBLE.G : VISIBLE.M });
  const logs = (result.data as { logs: ActivityLog[] } | undefined)?.logs;
  return <RecentActivityView status={statusOf(result)} logs={logs} now={clock} labels={labels} onRetry={result.retry} />;
}

export interface RecentActivityViewProps {
  status: CardStatus;
  logs?: readonly ActivityLog[];
  now: number;
  labels: ResolvedLabels;
  onRetry?: () => void;
}

export function RecentActivityView({ status, logs = [], now, labels, onRetry }: RecentActivityViewProps) {
  return (
    <CardFrame
      {...cardCopy("recent_activity", labels)}
      status={status === "ready" && logs.length === 0 ? "empty" : status}
      emptyText={t`O que a equipe e a IA mudarem na conta aparece aqui.`}
      onRetry={onRetry}
      listHref={TAB_ROUTES.audit}
    >
      <ul className="divide-y divide-border">
        {logs.map((log) => {
          const Icon = ENTITY_ICONS[log.entityType] ?? Globe;
          return (
            <li key={log._id} className="flex items-start gap-3 py-2">
              <span className="mt-0.5 shrink-0 rounded-lg bg-surface-overlay p-1.5">
                <Icon size={14} className="text-text-muted" aria-hidden="true" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 break-words text-sm text-text-primary">{log.description || buildClientDescription(log)}</span>
                <span className="block text-xs text-text-muted">{[log.actorName, formatRelative(log.createdAt, now)].filter(Boolean).join(" · ")}</span>
              </span>
            </li>
          );
        })}
      </ul>
    </CardFrame>
  );
}
