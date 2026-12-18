import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { WEBHOOK_MAX_ATTEMPTS } from "../../../../convex/lib/webhookDelivery";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { SlideOver } from "@/components/ui/SlideOver";
import { Spinner } from "@/components/ui/Spinner";
import { useNow } from "@/hooks/useNow";
import { mutationErrorMessage } from "@/lib/errors";
import { formatRelative, formatTime } from "@/lib/format";
import {
  canResend,
  deliveryDetail,
  DELIVERY_STATUS_LABEL,
  DELIVERY_STATUS_VARIANT,
  type DeliveryRow,
} from "@/lib/webhookUi";

interface WebhookDeliveriesViewProps {
  rows: DeliveryRow[];
  now: number;
  canManage: boolean;
  resendingId?: string | null;
  onResend: (row: DeliveryRow) => void;
}

export function WebhookDeliveriesView({ rows, now, canManage, resendingId, onResend }: WebhookDeliveriesViewProps) {
  if (rows.length === 0) {
    return <p className="text-sm text-text-secondary"><Trans>Nenhuma entrega nos últimos 7 dias.</Trans></p>;
  }
  return (
    <ul className="divide-y divide-border-subtle">
      {rows.map((row) => {
        const detail = deliveryDetail(row, WEBHOOK_MAX_ATTEMPTS);
        const hora = row.nextAttemptAt !== undefined ? formatTime(row.nextAttemptAt) : "";
        return (
          <li key={row._id} className="py-3 flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant={DELIVERY_STATUS_VARIANT[row.status]}>{DELIVERY_STATUS_LABEL[row.status]}</Badge>
                <code className="text-caption font-mono text-text-primary">{row.event}</code>
                {row.isTest && <Badge variant="info"><Trans>Teste</Trans></Badge>}
                {row.manual && <Badge variant="default"><Trans>Reenvio</Trans></Badge>}
              </div>
              <p className="text-caption text-text-muted tabular-nums">
                {formatRelative(row.lastAttemptAt ?? row.createdAt, now)}
                {detail ? ` · ${detail}` : ""}
              </p>
              {row.status === "pending" && row.nextAttemptAt !== undefined && row.attempt > 0 && (
                <p className="text-caption text-text-muted tabular-nums"><Trans>Nova tentativa às {hora}</Trans></p>
              )}
            </div>
            {canManage && canResend(row) && (
              <Button size="sm" variant="secondary" onClick={() => onResend(row)} loading={resendingId === row._id}>
                <RotateCcw size={14} aria-hidden="true" />
                <Trans>Reenviar</Trans>
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

interface WebhookDeliveriesSheetProps {
  webhookId: Id<"webhooks"> | null;
  webhookName: string;
  canManage: boolean;
  onClose: () => void;
}

/** Histórico de entregas de um webhook (últimas 50, 7 dias). */
export function WebhookDeliveriesSheet({ webhookId, webhookName, canManage, onClose }: WebhookDeliveriesSheetProps) {
  const rows = useQuery(api.webhookDeliveries.listWebhookDeliveries, webhookId ? { webhookId } : "skip");
  const retry = useMutation(api.webhookDeliveries.retryWebhookDelivery);
  const now = useNow(webhookId !== null);
  const [resendingId, setResendingId] = useState<string | null>(null);
  const maxAttempts = WEBHOOK_MAX_ATTEMPTS;

  const handleResend = async (row: DeliveryRow) => {
    setResendingId(row._id);
    try {
      await retry({ deliveryId: row._id as Id<"webhookDeliveries"> });
      toast.success(t`Reenvio na fila`);
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível reenviar.`));
    } finally {
      setResendingId(null);
    }
  };

  return (
    <SlideOver open={webhookId !== null} onClose={onClose} title={t`Entregas: ${webhookName}`}>
      <div className="p-4 space-y-3">
        <p className="text-sm text-text-secondary">
          <Trans>
            Cada aviso é tentado até {maxAttempts} vezes (na hora, 30 s, 5 min, 30 min, 2 h e 6 h). Guardamos o
            resultado por 7 dias, sem o conteúdo.
          </Trans>
        </p>
        {rows === undefined ? (
          <div className="flex justify-center py-8">
            <Spinner />
          </div>
        ) : (
          <WebhookDeliveriesView
            rows={rows}
            now={now}
            canManage={canManage}
            resendingId={resendingId}
            onResend={handleResend}
          />
        )}
      </div>
    </SlideOver>
  );
}
