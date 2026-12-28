import { Link } from "react-router";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { ChevronRight, Download, ListChecks } from "lucide-react";
import type { ResolvedLabels } from "../../../convex/lib/orgLabels";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { formatCount, formatMoney } from "@/lib/format";
import { elapsedText, isWaitingBucket, LIST_BUCKETS, type ListBucket } from "@/lib/teamSnapshotView";
import { cn } from "@/lib/utils";
import { bucketDefinition, bucketTitle } from "./copy";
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
  bucket: ListBucket;
  stageName: string | null;
  labels: ResolvedLabels;
  now: number;
  rows: readonly ListRow[];
  status: "loading" | "ready" | "error";
  notMeasured: boolean;
  truncated: boolean;
  hasMore: boolean;
  morePhase: "idle" | "loading" | "error";
  isRefreshing: boolean;
  onBucketChange: (bucket: ListBucket) => void;
  onBack: () => void;
  onRefresh: () => void;
  onRetry: () => void;
  onLoadMore: () => void;
  onDownload: () => void;
}

export function MemberListView(props: MemberListViewProps) {
  const { title, total, subtitle, bucket, stageName, labels, now, rows, status, notMeasured, truncated, hasMore, morePhase } = props;
  const ready = status === "ready";
  const loaded = formatCount(rows.length);
  // A etapa só entra na escolha quando a lista já é a de uma etapa.
  const options = LIST_BUCKETS.filter((b) => b !== "stage" || bucket === "stage").map((b) => ({
    value: b,
    label: bucketTitle(b, labels, stageName),
  }));
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <PageHeader
        title={total === null || notMeasured ? title : `${title} · ${total}`}
        subtitle={subtitle}
        back={{ onClick: props.onBack }}
        actions={
          rows.length > 0 && (
            <Button variant="secondary" className="min-h-11" onClick={props.onDownload}>
              <Download size={18} aria-hidden="true" />
              <Trans>Baixar (CSV)</Trans>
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
          onValueChange={(value) => props.onBucketChange(value as ListBucket)}
        />
        <SnapshotStamp takenAt={now} isRefreshing={props.isRefreshing} onRefresh={props.onRefresh} />
      </div>
      <p className="text-sm text-text-secondary">{bucketDefinition(bucket)}</p>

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
              <Trans>Não foi possível carregar a lista.</Trans>
            </p>
            <Button variant="secondary" className="min-h-11" onClick={props.onRetry}>
              <Trans>Tentar de novo</Trans>
            </Button>
          </div>
        )}
        {ready && notMeasured && (
          <EmptyState size="sm" icon={ListChecks} title={t`Tempo de espera não medido`} description={t`Esta conta ainda não mede quem está esperando resposta.`} />
        )}
        {ready && !notMeasured && rows.length === 0 && (
          <EmptyState size="sm" icon={ListChecks} title={t`Nada nesta lista agora`} />
        )}
        {ready && !notMeasured && rows.length > 0 && (
          <ul className="divide-y divide-border-subtle">
            {rows.map((row) => (
              <ListItem key={row.id} row={row} bucket={bucket} now={now} />
            ))}
          </ul>
        )}
      </div>

      {ready && truncated && !notMeasured && (
        <p role="note" className="text-xs text-text-muted">
          <Trans>Passou do limite de leitura: esta lista tem só uma parte.</Trans>
        </p>
      )}
      {ready && hasMore && (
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

function sinceText(bucket: ListBucket, since: number, now: number): string {
  const ago = elapsedText(since, now);
  switch (bucket) {
    case "stalled":
      return t`na etapa ${ago}`;
    case "no_contact":
      return t`sem contato ${ago}`;
    case "tasks":
      return t`venceu ${ago}`;
    default:
      return ago;
  }
}

function ListItem({ row, bucket, now }: { row: ListRow; bucket: ListBucket; now: number }) {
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
          {isWaitingBucket(bucket) ? (
            <WaitedText since={row.since} now={now} className="block" />
          ) : (
            <span className="block text-xs text-text-secondary tabular-nums">{sinceText(bucket, row.since, now)}</span>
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
