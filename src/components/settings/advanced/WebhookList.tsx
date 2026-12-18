import { CornerDownRight, History, KeyRound, Pencil, Power, RefreshCw, Send, ShieldAlert, Trash2, TriangleAlert } from "lucide-react";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { formatRelative } from "@/lib/format";
import { isKnownWebhookEvent, isOptInEvent } from "../../../../convex/lib/webhookEvents";

export interface WebhookItem {
  _id: string;
  name: string;
  /** URL completa (quem gere) ou só a origin (quem só vê; `urlIsOrigin`). */
  url: string;
  urlIsOrigin?: boolean;
  /** A URL redireciona (307/308) para esta origin. */
  redirectOrigin?: string;
  events: string[];
  isActive: boolean;
  insecure: boolean;
  secretLast4?: string;
  previousSecretExpiresAt?: number;
  autoDisabledAt?: number;
  autoDisabledReason?: string;
  lastSuccessAt?: number;
  lastFailureAt?: number;
  lastError?: string;
  consecutiveFailures: number;
  /** "Mascarar dados pessoais" ligado. */
  redactPii?: boolean;
}

interface WebhookListViewProps {
  webhooks: WebhookItem[];
  canManage: boolean;
  now: number;
  /** Id do webhook com ação em andamento (teste, segredo). */
  busyId?: string | null;
  onEdit: (w: WebhookItem) => void;
  onDelete: (w: WebhookItem) => void;
  onTest: (w: WebhookItem) => void;
  onHistory: (w: WebhookItem) => void;
  onRotate: (w: WebhookItem) => void;
  onReveal: (w: WebhookItem) => void;
  onReactivate: (w: WebhookItem) => void;
}

function lastDeliveryText(w: WebhookItem, now: number): string | null {
  const ok = w.lastSuccessAt;
  const bad = w.lastFailureAt;
  if (bad !== undefined && (ok === undefined || bad > ok)) {
    const quando = formatRelative(bad, now);
    const lastError = w.lastError;
    return lastError ? t`Última falha ${quando}: ${lastError}` : t`Última falha ${quando}`;
  }
  if (ok !== undefined) {
    const quando = formatRelative(ok, now);
    return t`Última entrega ${quando}`;
  }
  return null;
}

export function WebhookListView({
  webhooks,
  canManage,
  now,
  busyId,
  onEdit,
  onDelete,
  onTest,
  onHistory,
  onRotate,
  onReveal,
  onReactivate,
}: WebhookListViewProps) {
  return (
    <ul className="space-y-3">
      {webhooks.map((w) => {
        const busy = busyId === w._id;
        const last = lastDeliveryText(w, now);
        const redirectOrigin = w.redirectOrigin;
        const secretLast4 = w.secretLast4;
        return (
          <li key={w._id} className="p-3 bg-surface-sunken rounded-card space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <p className="font-medium text-text-primary">{w.name}</p>
                <p className="text-sm text-text-secondary truncate" title={w.url}>
                  {w.urlIsOrigin ? `${w.url}/…` : w.url}
                </p>
              </div>
              <div className="flex flex-wrap justify-end gap-1.5 flex-shrink-0">
                {w.autoDisabledAt !== undefined ? (
                  <Badge variant="warning"><Trans>Desativado automaticamente</Trans></Badge>
                ) : (
                  <Badge variant={w.isActive ? "success" : "default"}>{w.isActive ? <Trans>Ativo</Trans> : <Trans>Inativo</Trans>}</Badge>
                )}
                {w.insecure && <Badge variant="error"><Trans>Não entregue (http)</Trans></Badge>}
              </div>
            </div>

            {w.autoDisabledAt !== undefined && (
              <div role="alert" className="flex gap-2 rounded-field border border-semantic-warning/30 bg-semantic-warning/5 p-3">
                <TriangleAlert size={18} className="mt-0.5 flex-shrink-0 text-semantic-warning" aria-hidden="true" />
                <div className="min-w-0 flex-1 space-y-2">
                  <p className="text-sm text-text-primary">
                    <Trans>Paramos de enviar depois de falhas seguidas.</Trans> {w.autoDisabledReason ?? ""}
                  </p>
                  {canManage && (
                    <Button size="sm" variant="secondary" onClick={() => onReactivate(w)}>
                      <Power size={14} aria-hidden="true" />
                      <Trans>Reativar</Trans>
                    </Button>
                  )}
                </div>
              </div>
            )}

            {w.insecure && (
              <div className="flex gap-2 rounded-field border border-semantic-error/30 bg-semantic-error/5 p-3">
                <ShieldAlert size={18} className="mt-0.5 flex-shrink-0 text-semantic-error" aria-hidden="true" />
                <p className="text-sm text-text-secondary">
                  <Trans>
                    Este endereço usa http e não recebe os avisos: só endereços https são entregues. Troque a URL para
                    voltar a receber.
                  </Trans>
                </p>
              </div>
            )}

            {w.redirectOrigin && (
              <div className="flex gap-2 rounded-field border border-semantic-warning/30 bg-semantic-warning/5 p-3">
                <CornerDownRight size={18} className="mt-0.5 flex-shrink-0 text-semantic-warning" aria-hidden="true" />
                <p className="text-sm text-text-secondary">
                  <Trans>
                    Esta URL redireciona para <span className="font-medium text-text-primary break-all">{redirectOrigin}</span>;
                    atualize. As entregas continuam chegando.
                  </Trans>
                </p>
              </div>
            )}

            <div className="flex flex-wrap gap-1">
              {w.events.map((event) =>
                event === "*" || isKnownWebhookEvent(event) ? (
                  <Badge key={event} variant="default" title={isOptInEvent(event) ? t`Alto volume: só chega porque foi marcado pelo nome` : undefined}>
                    {event}
                  </Badge>
                ) : (
                  <Badge key={event} variant="warning" title={t`Este evento não existe e nunca dispara`}>
                    <Trans>{event} (não existe)</Trans>
                  </Badge>
                )
              )}
              {w.redactPii && <Badge variant="default"><Trans>Dados pessoais mascarados</Trans></Badge>}
            </div>

            <div className="space-y-0.5 text-caption text-text-muted">
              {last && <p>{last}</p>}
              {w.secretLast4 && <p className="tabular-nums"><Trans>Segredo terminado em {secretLast4}</Trans></p>}
              {w.previousSecretExpiresAt !== undefined && w.previousSecretExpiresAt > now && (
                <p><Trans>O segredo anterior ainda assina junto por algumas horas.</Trans></p>
              )}
            </div>

            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" onClick={() => onHistory(w)}>
                <History size={14} aria-hidden="true" />
                <Trans>Entregas</Trans>
              </Button>
              {canManage && (
                <>
                  <Button size="sm" variant="secondary" onClick={() => onTest(w)} loading={busy}>
                    <Send size={14} aria-hidden="true" />
                    <Trans>Enviar teste</Trans>
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => onEdit(w)}>
                    <Pencil size={14} aria-hidden="true" />
                    <Trans>Editar</Trans>
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => onReveal(w)} disabled={busy}>
                    <KeyRound size={14} aria-hidden="true" />
                    <Trans>Ver segredo</Trans>
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => onRotate(w)} disabled={busy}>
                    <RefreshCw size={14} aria-hidden="true" />
                    <Trans>Gerar novo segredo</Trans>
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => onDelete(w)} className="text-semantic-error">
                    <Trash2 size={14} aria-hidden="true" />
                    <Trans>Excluir</Trans>
                  </Button>
                </>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
