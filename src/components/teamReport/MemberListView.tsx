import { Link } from "react-router";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { ChevronRight, Download, ListChecks } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { formatCount, formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";
import { hiddenText, listCutText } from "./copy";
import { SnapshotStamp } from "./SnapshotStamp";
import { WaitedText } from "./WaitedText";

export interface ListRow {
  id: string;
  href: string;
  name: string;
  details: (string | null | undefined)[];
  value?: { amount: number; currency: string };
  /** Esperando, parado, sem contato ou vencido desde; nos demais, a última atividade. */
  since: number;
}

export interface MemberListViewProps {
  title: string;
  /** Total do servidor, já escrito ("50+"); `null` = carregando. */
  total: string | null;
  subtitle?: string;
  bucket: string;
  options: { value: string; label: string }[];
  definition: string;
  /** O tempo à direita da linha, já escrito. */
  sinceText: (since: number) => string;
  /** Lista de espera: o tempo é contado desde a mensagem do cliente e fica em destaque quando passa do limite. */
  waiting: boolean;
  /** Contados no total, mas que quem lê não pode abrir (das páginas já lidas). */
  hidden: number;
  canSeeTeam: boolean;
  /** Instante da lista mostrada. */
  now: number;
  rows: readonly ListRow[];
  status: "loading" | "ready" | "error";
  /** O que não foi medido, no lugar da lista; `null` = medido. */
  notMeasured: { title: string; description: string } | null;
  /** Frase do servidor quando ele recusou a lista: tentar de novo não adianta. */
  refusal?: string | null;
  truncated: boolean;
  /** "Medido desde…", quando a medição começou no meio do período. */
  sinceNote?: string | null;
  hasMore: boolean;
  morePhase: "idle" | "loading" | "error";
  isRefreshing: boolean;
  onBucketChange: (bucket: string) => void;
  onBack: () => void;
  onRefresh: () => void;
  onRetry: () => void;
  onLoadMore: () => void;
  onDownload: () => void;
}

export function MemberListView(props: MemberListViewProps) {
  const { title, total, subtitle, bucket, options, definition, now, rows, status, notMeasured, truncated, hidden, hasMore, morePhase } = props;
  const ready = status === "ready";
  const loaded = formatCount(rows.length);
  return (
    <div className="max-w-7xl space-y-4">
      <PageHeader
        title={total === null || notMeasured ? title : `${title} · ${total}`}
        subtitle={subtitle}
        back={{ onClick: props.onBack }}
        actions={
          rows.length > 0 &&
          !notMeasured && (
            <Button variant="secondary" className="min-h-11" onClick={props.onDownload}>
              <Download size={18} aria-hidden="true" />
              <Trans>Baixar planilha</Trans>
            </Button>
          )
        }
      />
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <Select
          aria-label={t`Qual lista ver`}
          className="min-w-[220px]"
          value={bucket}
          options={options}
          onValueChange={props.onBucketChange}
        />
        <SnapshotStamp takenAt={now} isRefreshing={props.isRefreshing} onRefresh={props.onRefresh} />
      </div>
      <p className="text-sm text-text-secondary">{definition}</p>

      {!(ready && !notMeasured && rows.length === 0 && hidden > 0) && (
        <div className="rounded-card border border-border bg-surface-raised px-3 md:px-5">
          {status === "loading" && (
            <div aria-busy="true" className="space-y-3 py-4">
              {["a", "b", "c", "d"].map((k) => (
                <Skeleton key={k} variant="card" className="h-12" />
              ))}
            </div>
          )}
          {status === "error" && (
            <div role="alert" className="py-5">
              <p className="mb-3 text-sm text-text-secondary">
                {props.refusal ?? <Trans>Não foi possível carregar a lista.</Trans>}
              </p>
              {!props.refusal && (
                <Button variant="secondary" className="min-h-11" onClick={props.onRetry}>
                  <Trans>Tentar de novo</Trans>
                </Button>
              )}
            </div>
          )}
          {ready && notMeasured && (
            <EmptyState size="sm" icon={ListChecks} title={notMeasured.title} description={notMeasured.description} />
          )}
          {ready && !notMeasured && rows.length === 0 && hidden === 0 && (
            <EmptyState size="sm" icon={ListChecks} title={t`Nada nesta lista agora`} />
          )}
          {ready && !notMeasured && rows.length > 0 && (
            <ul className="divide-y divide-border-subtle">
              {rows.map((row) => (
                <ListItem key={row.id} row={row} waiting={props.waiting} sinceText={props.sinceText} now={now} />
              ))}
            </ul>
          )}
        </div>
      )}

      {ready && !notMeasured && hidden > 0 && (
        <p className="text-sm text-text-secondary tabular-nums">
          {hiddenText(hidden, props.canSeeTeam, rows.length === 0)}
        </p>
      )}
      {ready && truncated && !notMeasured && (
        <p role="note" className="text-xs text-text-muted">
          {listCutText()}
        </p>
      )}
      {ready && props.sinceNote && !notMeasured && <p className="text-xs text-text-muted tabular-nums">{props.sinceNote}</p>}
      {ready && hasMore && !notMeasured && (
        <div className="flex flex-col items-center gap-2 text-center">
          <p className="text-xs text-text-muted tabular-nums">
            <Trans>Mostrando {loaded} de {total}. O arquivo baixado leva só o que já apareceu.</Trans>
          </p>
          {morePhase === "error" && (
            <p role="alert" className="text-sm text-semantic-error">
              <Trans>Não foi possível carregar mais.</Trans>
            </p>
          )}
          <Button variant="secondary" className="min-h-11" loading={morePhase === "loading"} onClick={props.onLoadMore}>
            <Trans>Carregar mais</Trans>
          </Button>
        </div>
      )}
    </div>
  );
}

function ListItem({ row, waiting, sinceText, now }: { row: ListRow; waiting: boolean; sinceText: (since: number) => string; now: number }) {
  const details = row.details.filter(Boolean).join(" · ");
  return (
    <li>
      <Link
        to={row.href}
        className={cn(
          "flex min-h-[56px] items-center gap-3 rounded-field py-2 hover:bg-surface-overlay",
          "focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        )}
      >
        <span className="min-w-0 flex-1">
          <span className="block break-words text-sm font-semibold text-text-primary">{row.name}</span>
          {details && <span className="block break-words text-xs text-text-secondary">{details}</span>}
        </span>
        <span className="max-w-[45%] shrink-0 text-right">
          {waiting ? (
            <WaitedText since={row.since} now={now} className="block" />
          ) : (
            <span className="block text-xs text-text-secondary tabular-nums">{sinceText(row.since)}</span>
          )}
          {row.value && (
            <span className="block text-xs text-text-muted tabular-nums">{formatMoney(row.value.amount, row.value.currency)}</span>
          )}
        </span>
        <ChevronRight size={18} aria-hidden="true" className="shrink-0 text-text-muted" />
      </Link>
    </li>
  );
}
