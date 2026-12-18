import { Activity, AlertTriangle, ArrowDownLeft, ArrowUpRight, RefreshCw } from "lucide-react";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { EMPTY, formatRelative } from "@/lib/format";
import { deriveHealth, WINDOW_DAYS } from "@/lib/channelHealthRefresh";

export interface ChannelHealthStats {
  sent: number;
  delivered: number;
  read: number;
  failed: number;
  inbound: number;
  lastOutboundAt: number | null;
  lastInboundAt: number | null;
  sampled: boolean;
}

export type ChannelHealthStatus = "loading" | "error" | "ready";

interface Props {
  stats: ChannelHealthStats | null;
  status: ChannelHealthStatus;
  /** Quando os dados atuais foram buscados. */
  updatedAt: number | null;
  now: number;
  canRefresh: boolean;
  onRefresh: () => void;
  className?: string;
}

function lastAt(ts: number | null, now: number): string {
  return ts ? formatRelative(ts, now) : EMPTY;
}

/** "Saúde do canal": entregas/leituras/falhas dos últimos 7 dias, com alerta de falha alta (sinal pré-ban). */
export function ChannelHealthPanelView({ stats, status, updatedAt, now, canRefresh, onRefresh, className }: Props) {
  const loading = status === "loading";
  const wrapper = cn("rounded-xl border border-border bg-surface-sunken p-4", className ?? "mt-4");
  const updatedLabel = updatedAt !== null ? formatRelative(updatedAt, now) : "";

  const header = (
    <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1">
      <Activity size={15} className="shrink-0 text-brand-500" />
      <h4 className="text-sm font-semibold text-text-primary"><Trans>Saúde do canal</Trans></h4>
      <span className="text-xs text-text-muted"><Trans>últimos {WINDOW_DAYS} dias</Trans></span>
      <div className="ml-auto flex min-w-0 items-center gap-2">
        {updatedAt !== null && !loading && (
          <span className="truncate text-xs text-text-muted"><Trans>Atualizado {updatedLabel}</Trans></span>
        )}
        <Button
          variant="ghost"
          size="sm"
          loading={loading}
          disabled={!canRefresh}
          onClick={onRefresh}
          aria-label={t`Atualizar saúde do canal`}
        >
          <RefreshCw size={14} aria-hidden="true" />
          <Trans>Atualizar</Trans>
        </Button>
      </div>
    </div>
  );

  if (!stats) {
    return (
      <div className={wrapper} aria-busy={loading || undefined}>
        {header}
        {loading ? (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-[62px] rounded-lg" />
            ))}
          </div>
        ) : (
          <p role="alert" className="text-xs text-semantic-error">
            <Trans>Não foi possível carregar a saúde do canal.</Trans>
          </p>
        )}
      </div>
    );
  }

  const { failureRate, deliveredRate, highFailure } = deriveHealth(stats);
  const failurePct = Math.round(failureRate * 100);
  const readCount = stats.read;
  const lastOutboundLabel = lastAt(stats.lastOutboundAt, now);
  const lastInboundLabel = lastAt(stats.lastInboundAt, now);

  const tiles: Array<{ label: string; value: string; sub?: string }> = [
    { label: t`Enviadas (7d)`, value: String(stats.sent) },
    {
      label: t`Entregues`,
      value: stats.sent > 0 ? `${Math.round(deliveredRate * 100)}%` : EMPTY,
      sub: readCount > 0 ? t`${readCount} lidas` : undefined,
    },
    {
      // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (usado em lógica)
      label: "Falhas",
      value: String(stats.failed),
      sub: stats.sent > 0 ? `${Math.round(failureRate * 100)}%` : undefined,
    },
    { label: t`Recebidas (7d)`, value: String(stats.inbound) },
  ];

  return (
    <div className={wrapper} aria-busy={loading || undefined}>
      {header}

      {status === "error" && (
        <p role="alert" className="mb-3 text-xs text-semantic-error">
          <Trans>Não foi possível carregar a saúde do canal.</Trans>
        </p>
      )}

      {highFailure && (
        <div className="mb-3 flex items-start gap-2 rounded-lg border border-semantic-warning/40 bg-semantic-warning/10 px-3 py-2 text-xs text-semantic-warning">
          <AlertTriangle size={14} className="mt-0.5 shrink-0" />
          <span>
            <Trans>Taxa de falha alta ({failurePct}%). Considere pausar os envios e
            verificar a conexão do número — falhas em sequência são um sinal comum antes de
            restrição/ban.</Trans>
          </span>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {tiles.map((tile) => (
          <div key={tile.label} className="rounded-lg border border-border bg-surface-raised px-3 py-2">
            <p className="text-caption text-text-muted">{tile.label}</p>
            <p
              className={cn(
                "text-lg font-semibold tabular-nums",
                tile.label === "Falhas" && stats.failed > 0 ? "text-semantic-error" : "text-text-primary"
              )}
            >
              {tile.value}
            </p>
            {tile.sub && <p className="text-caption text-text-muted">{tile.sub}</p>}
          </div>
        ))}
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-text-muted">
        <span className="flex items-center gap-1">
          <ArrowUpRight size={12} />
          <Trans>Último envio: {lastOutboundLabel}</Trans>
        </span>
        <span className="flex items-center gap-1">
          <ArrowDownLeft size={12} />
          <Trans>Último recebimento: {lastInboundLabel}</Trans>
        </span>
        {stats.sampled && <span>· <Trans>Amostra das mensagens mais recentes.</Trans></span>}
      </div>
    </div>
  );
}
