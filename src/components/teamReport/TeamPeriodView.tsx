import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { ArrowDown, ArrowUp, ChevronRight, History, Smartphone, UserX, type LucideIcon } from "lucide-react";
import { capitalizeLabel, type ResolvedLabels } from "../../../convex/lib/orgLabels";
import { CardFrame } from "@/components/cards/CardFrame";
import { Avatar } from "@/components/ui/Avatar";
import { useElementWidth } from "@/components/ui/charts/useElementWidth";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { formatCount, formatMoneyShort } from "@/lib/format";
import { notMeasured } from "@/lib/notMeasured";
import { memberListPath, memberSheetPath } from "@/lib/teamLinks";
import {
  cohortText,
  conversionRatio,
  conversionText,
  DEFAULT_SORT,
  firstDirection,
  groupPeriodRows,
  rangeText,
  shownMedianMs,
  sourceState,
  type PeriodBucket,
  type PeriodCounts,
  type PeriodRow,
  type PeriodSort,
  type PeriodSource,
  type PeriodSortKey,
  type TeamPeriodResult,
} from "@/lib/teamPeriodView";
import { cn } from "@/lib/utils";
import {
  approxDefinition,
  durationText,
  lostTitle,
  periodBucketTitle,
  periodCutNotes,
  periodRowHint,
  periodRowName,
  sinceNotes,
} from "./periodCopy";
import { SnapshotNotes } from "./SnapshotNotes";
import { SnapshotStamp } from "./SnapshotStamp";
import type { PeriodState } from "./usePeriodChoice";

const FOCUS = "rounded-field focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500";
/** Abaixo desta largura de CONTEÚDO (não de janela) a tabela vira cartões. */
const TABLE_MIN_WIDTH = 860;

export interface TeamPeriodViewProps extends Pick<PeriodState, "choice"> {
  labels: ResolvedLabels;
  result: TeamPeriodResult | undefined;
  status: "loading" | "ready" | "error" | "forbidden";
  /** Frase do servidor quando ele recusou o período por outro motivo que não permissão. */
  refusal?: string | null;
  isRefreshing: boolean;
  onRefresh: () => void;
  onRetry: () => void;
  /** Fixa o formato (testes); ausente = pela largura. */
  layout?: "table" | "list";
}

export function TeamPeriodView(props: TeamPeriodViewProps) {
  const { labels, result, status, isRefreshing, onRefresh, onRetry } = props;
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const [sort, setSort] = useState<PeriodSort>(DEFAULT_SORT);
  const layout = props.layout ?? (width >= TABLE_MIN_WIDTH ? "table" : "list");
  const approx = result && (result.current.approx.assignments || result.current.approx.metrics);
  const definition = t`Uma linha por pessoa, com o que aconteceu nas datas escolhidas. A conversão olha quem foi recebido nestas datas e quantos já fecharam; os fechamentos contam também quem chegou antes.`;
  return (
    <div ref={ref} className="min-w-0">
      <CardFrame
        title={t`Equipe no período`}
        subtitle={result && rangeText(result.current)}
        definition={approx ? `${definition} ${approxDefinition()}` : definition}
        status={status === "ready" && result?.current.rows.length === 0 ? "empty" : status}
        refusal={props.refusal}
        onRetry={onRetry}
      >
        {result && (
          <Body
            {...props}
            result={result}
            layout={layout}
            sort={sort}
            onSort={setSort}
            stamp={<SnapshotStamp takenAt={result.now} isRefreshing={isRefreshing} onRefresh={onRefresh} />}
          />
        )}
      </CardFrame>
    </div>
  );
}

// ── Células ─────────────────────────────────────────────────────────────────

interface Cell {
  key: PeriodSortKey;
  title: string;
  render: (row: PeriodCounts, hrefOf: ((bucket: PeriodBucket) => string) | null, name: string) => ReactNode;
  median?: ReactNode;
  sortable: boolean;
}

function NumberCell({ value, href, label, className }: { value: string; href?: string | null; label: string; className?: string }) {
  const zero = value === "0";
  if (!href || zero) return <span className={cn("tabular-nums", zero && "text-text-muted", className)}>{value}</span>;
  return (
    <Link
      to={href}
      aria-label={`${label}: ${value}`}
      className={cn("inline-flex min-h-11 min-w-11 items-center justify-end tabular-nums hover:underline", FOCUS, className)}
    >
      {value}
    </Link>
  );
}

const Muted = ({ children }: { children: ReactNode }) => <span className="text-xs text-text-muted">{children}</span>;

function buildCells(result: TeamPeriodResult, labels: ResolvedLabels): Cell[] {
  const { current, measuredSince } = result;
  const { median, truncated, totals } = current;
  const assignments = sourceState(measuredSince, "assignments", current, null).measured;
  const metrics = sourceState(measuredSince, "metrics", current, null).measured;
  const replies = sourceState(measuredSince, "replies", current, null).measured;
  const unmeasured = <Muted>{notMeasured()}</Muted>;
  const few = <Muted>{t`poucos casos`}</Muted>;
  const deals = capitalizeLabel(labels.deal.many);
  const closed = (key: "won" | "lost", title: string): Cell => ({
    key,
    title,
    sortable: metrics,
    median: key === "won" && metrics && median ? formatCount(median.won) : undefined,
    // Só abre lista quando ela tem exatamente este tanto (reaberto ou excluído some da lista).
    render: (row, hrefOf, name) =>
      metrics ? (
        <NumberCell value={formatCount(row[key])} href={row[key] === row[`${key}Listed`] ? hrefOf?.(key) : null} label={`${name}, ${title}`} />
      ) : (
        unmeasured
      ),
  });
  return [
    {
      key: "received",
      title: periodBucketTitle("received", labels),
      sortable: assignments,
      median: assignments && median ? formatCount(median.received) : undefined,
      render: (row, hrefOf, name) =>
        assignments ? (
          <NumberCell className="font-semibold" value={formatCount(row.received)} href={hrefOf?.("received")} label={`${name}, ${periodBucketTitle("received", labels)}`} />
        ) : (
          unmeasured
        ),
    },
    {
      key: "firstReply",
      title: t`1ª mensagem em`,
      sortable: replies,
      median: replies && median ? (median.firstReplyMs === null ? few : durationText(median.firstReplyMs)) : undefined,
      render: (row) => {
        if (!replies) return unmeasured;
        const ms = shownMedianMs(row.firstReply);
        if (ms !== null) return <span className="tabular-nums">{durationText(ms)}</span>;
        return row.received === 0 ? <Muted>—</Muted> : few;
      },
    },
    closed("won", deals),
    closed("lost", lostTitle(labels)),
    {
      key: "value",
      title: t`Valor fechado`,
      // Moedas diferentes não se comparam nem se somam.
      sortable: metrics && totals.wonValue.length <= 1,
      render: (row) =>
        !metrics ? (
          unmeasured
        ) : row.wonValue.length === 0 ? (
          <Muted>—</Muted>
        ) : (
          row.wonValue.map((v) => (
            <span key={v.currency} className="block whitespace-nowrap tabular-nums">{formatMoneyShort(v.total, v.currency)}</span>
          ))
        ),
    },
    ...(truncated.cohort || !assignments
      ? []
      : [
          {
            key: "conversion" as const,
            title: t`Conversão`,
            sortable: true,
            render: (row: PeriodCounts, hrefOf: ((bucket: PeriodBucket) => string) | null, name: string) => {
              const title = periodBucketTitle("cohort_won", labels);
              const content = (
                <span className="block tabular-nums">
                  {row.cohort.total === 0 ? <Muted>—</Muted> : conversionText(row.cohort)}
                  {conversionRatio(row.cohort) !== null && <span className="block text-xs text-text-muted">{cohortText(row.cohort)}</span>}
                </span>
              );
              return hrefOf && row.cohort.won > 0 ? (
                <Link
                  to={hrefOf("cohort_won")}
                  aria-label={`${name}, ${title}: ${cohortText(row.cohort)}`}
                  className={cn("inline-flex min-h-11 min-w-11 items-center justify-end hover:underline", FOCUS)}
                >
                  {content}
                </Link>
              ) : (
                content
              );
            },
          },
        ]),
  ];
}

// ── Corpo ───────────────────────────────────────────────────────────────────

interface BodyProps extends TeamPeriodViewProps {
  result: TeamPeriodResult;
  layout: "table" | "list";
  sort: PeriodSort;
  onSort: (sort: PeriodSort) => void;
  stamp: ReactNode;
}
interface RowsProps {
  cells: Cell[];
  groups: { key: string; title: string | null; rows: PeriodRow[] }[];
  labels: ResolvedLabels;
  sort: PeriodSort;
  onSort: (sort: PeriodSort) => void;
  sheetOf: (row: PeriodRow) => string | null;
  hrefOf: (row: PeriodRow | "all") => (bucket: PeriodBucket) => string;
  totals: PeriodCounts;
  hasMedian: boolean;
}

function Body({ result, labels, layout, choice, sort, onSort, stamp }: BodyProps) {
  const { current, measuredSince, now } = result;
  const cells = buildCells(result, labels);
  const { people, unowned } = groupPeriodRows(current.rows, sort);
  const period = { fromDay: current.fromDay, toDay: current.toDay, from: "team" as const };
  const rows: RowsProps = {
    cells,
    labels,
    sort,
    onSort,
    totals: current.totals,
    hasMedian: current.median !== null,
    groups: [
      { key: "people", title: null, rows: people },
      { key: "unowned", title: t`Sem dono claro`, rows: unowned },
    ].filter((g) => g.rows.length > 0),
    sheetOf: (row) => (row.memberId ? memberSheetPath(row.memberId, { now, period: choice }) : null),
    hrefOf: (row) => (bucket) => memberListPath(row === "all" ? "all" : row.key, { bucket, now, period }),
  };
  const approx = current.approx.assignments || current.approx.metrics;
  const state = (source: PeriodSource) => sourceState(measuredSince, source, current, null);
  const since = { assignments: state("assignments"), metrics: state("metrics"), replies: state("replies") };
  const notes = [...sinceNotes(since), ...periodCutNotes(current.truncated)];
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        {approx ? (
          <span className="rounded-full border border-border-strong px-1.5 text-micro font-semibold text-text-secondary">
            <Trans>aproximado</Trans>
          </span>
        ) : (
          <span />
        )}
        {stamp}
      </div>
      {layout === "table" ? <PeriodTable {...rows} /> : <PeriodList {...rows} />}
      <SnapshotNotes className="mt-3 space-y-1 text-xs text-text-muted" notes={notes} />
    </>
  );
}

const KIND_ICON: Partial<Record<PeriodRow["kind"], LucideIcon>> = { none: UserX, removed: History, shared: Smartphone, device: Smartphone };

function RowName({ row, labels, href }: { row: PeriodRow; labels: ResolvedLabels; href: string | null }) {
  const name = periodRowName(row, labels);
  const hint = periodRowHint(row.kind);
  const Icon = KIND_ICON[row.kind];
  const content = (
    <>
      {Icon ? (
        <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-dashed border-border-strong text-text-muted">
          <Icon size={16} />
        </span>
      ) : (
        <Avatar name={name} size="sm" />
      )}
      <span className="min-w-0 flex-1">
        <span className="block break-words text-sm font-semibold text-text-primary">{name}</span>
        {hint && <span className="block text-xs text-text-secondary">{hint}</span>}
      </span>
    </>
  );
  const box = "flex min-h-11 items-center gap-2.5";
  return href ? <Link to={href} className={cn(box, FOCUS, "hover:underline")}>{content}</Link> : <span className={box}>{content}</span>;
}

function PeriodTable({ cells, groups, labels, sort, onSort, sheetOf, hrefOf, totals, hasMedian }: RowsProps) {
  const cellClass = "px-2 text-right";
  const total = t`Total da conta`;
  const header = (key: PeriodSortKey, title: string, sortable: boolean, left = false) => {
    const active = sort.key === key;
    const Arrow = sort.dir === "asc" ? ArrowUp : ArrowDown;
    return (
      <th
        key={key}
        scope="col"
        aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}
        className={cn("text-xs font-medium text-text-secondary", left ? "text-left" : cellClass)}
      >
        {sortable ? (
          <button
            type="button"
            onClick={() => onSort({ key, dir: active ? (sort.dir === "asc" ? "desc" : "asc") : firstDirection(key) })}
            className={cn("inline-flex min-h-11 items-center gap-1 hover:text-text-primary", FOCUS, !left && "flex-row-reverse text-right", active && "text-text-primary")}
          >
            {title}
            <Arrow size={14} aria-hidden="true" className={cn("shrink-0", !active && "opacity-0")} />
          </button>
        ) : (
          title
        )}
      </th>
    );
  };
  return (
    <table className="w-full border-collapse text-sm text-text-primary">
      <thead>
        <tr className="border-b border-border">
          {header("name", capitalizeLabel(labels.member.one), true, true)}
          {cells.map((c) => header(c.key, c.title, c.sortable))}
        </tr>
      </thead>
      {groups.map((group) => (
        <tbody key={group.key}>
          {group.title && (
            <tr className="border-b border-border">
              <th scope="colgroup" colSpan={cells.length + 1} className="pb-1 pt-4 text-left text-xs font-medium text-text-muted">
                {group.title}
              </th>
            </tr>
          )}
          {group.rows.map((row) => (
            <tr key={row.key} className="border-b border-border-subtle">
              <th scope="row" className="py-1.5 pr-2 text-left font-normal">
                <RowName row={row} labels={labels} href={sheetOf(row)} />
              </th>
              {cells.map((c) => (
                <td key={c.key} className={cellClass}>{c.render(row, hrefOf(row), periodRowName(row, labels))}</td>
              ))}
            </tr>
          ))}
        </tbody>
      ))}
      <tfoot>
        <tr className="border-t border-border font-semibold">
          <th scope="row" className="py-2 text-left">{total}</th>
          {cells.map((c) => (
            <td key={c.key} className={cellClass}>{c.render(totals, hrefOf("all"), total)}</td>
          ))}
        </tr>
        {hasMedian && (
          <tr className="text-xs text-text-secondary tabular-nums">
            <th scope="row" className="py-2 text-left font-normal">{t`Mediana da equipe`}</th>
            {cells.map((c) => (
              <td key={c.key} className={cellClass}>{c.median}</td>
            ))}
          </tr>
        )}
      </tfoot>
    </table>
  );
}

function PeriodList({ cells, groups, labels, sort, onSort, sheetOf, hrefOf, totals, hasMedian }: RowsProps) {
  const total = t`Total da conta`;
  // No cartão da pessoa cabem três números; o que ordena a lista é sempre um deles. O resto está na ficha.
  const main: PeriodSortKey[] = ["received", "firstReply", "won"];
  if (sort.key !== "name" && !main.includes(sort.key)) main[2] = sort.key;
  const summaryCells = main.flatMap((key) => cells.find((c) => c.key === key) ?? []);
  const ascending = sort.dir === "asc";
  const DirectionIcon = ascending ? ArrowUp : ArrowDown;
  const options = [
    { value: "name", label: t`Nome` },
    ...cells.filter((c) => c.sortable).map((c) => ({ value: c.key, label: c.title })),
  ];
  const numbers = (row: PeriodCounts, href: (bucket: PeriodBucket) => string, name: string) => (
    <dl className="grid grid-cols-3 gap-x-3 gap-y-1">
      {/* Valor fecha o cartão numa linha só dele: em três colunas não caberia. */}
      {[...cells].sort((a, b) => Number(a.key === "value") - Number(b.key === "value")).map((c) => (
        <div key={c.key} className={cn("min-w-0", c.key === "value" && "col-span-3")}>
          <dt className="text-xs text-text-muted">{c.title}</dt>
          <dd className="flex min-h-11 items-center text-sm text-text-primary [&>a]:justify-start">
            <span className="min-w-0 [&>a]:justify-start [&>a]:text-left">{c.render(row, href, name)}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
  return (
    <>
      <div className="mb-2 flex gap-2">
        <Select
          aria-label={t`Ordenar por`}
          className="w-full min-w-0 flex-1"
          value={sort.key}
          options={options}
          onValueChange={(value) => onSort({ key: value as PeriodSortKey, dir: firstDirection(value as PeriodSortKey) })}
        />
        <Button
          variant="secondary"
          iconOnly
          className="min-h-11 min-w-11 shrink-0"
          aria-label={ascending ? t`Ordem crescente. Inverter a ordem` : t`Ordem decrescente. Inverter a ordem`}
          onClick={() => onSort({ key: sort.key, dir: ascending ? "desc" : "asc" })}
        >
          <DirectionIcon size={18} aria-hidden="true" />
        </Button>
      </div>
      {groups.map((group) => (
        <div key={group.key}>
          {group.title && <h3 className="mt-4 text-xs text-text-muted">{group.title}</h3>}
          <ul className="space-y-3 pt-1">
            {group.rows.map((row) => {
              const href = sheetOf(row);
              const name = periodRowName(row, labels);
              // Sem ficha (sem dono, número compartilhado, aparelho) o cartão é o único lugar dos números e das listas.
              if (!href) {
                return (
                  <li key={row.key} className="rounded-card border border-border-subtle p-3">
                    <div className="mb-2">
                      <RowName row={row} labels={labels} href={null} />
                    </div>
                    {numbers(row, hrefOf(row), name)}
                  </li>
                );
              }
              return (
                <li key={row.key}>
                  <Link to={href} className={cn(FOCUS, "block rounded-card border border-border-subtle p-3 hover:bg-surface-overlay")}>
                    <span className="mb-2 flex items-center gap-2">
                      <span className="min-w-0 flex-1">
                        <RowName row={row} labels={labels} href={null} />
                      </span>
                      <ChevronRight size={18} aria-hidden="true" className="shrink-0 text-text-muted" />
                    </span>
                    <span className="grid grid-cols-3 gap-x-3">
                      {summaryCells.map((c) => (
                        <span key={c.key} className="min-w-0">
                          <span className="block text-xs text-text-muted">{c.title}</span>
                          <span className="block text-sm text-text-primary">{c.render(row, null, name)}</span>
                        </span>
                      ))}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      <div className="mt-4 border-t border-border pt-3">
        <h3 className="mb-1 text-sm font-semibold text-text-primary">{total}</h3>
        {numbers(totals, hrefOf("all"), total)}
      </div>
      {hasMedian && (
        <div className="mt-3 border-t border-border pt-3 text-xs text-text-secondary">
          <h3 className="mb-1 font-semibold">{t`Mediana da equipe`}</h3>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 tabular-nums">
            {cells.map((c) => c.median !== undefined && <li key={c.key}>{c.title}: {c.median}</li>)}
          </ul>
        </div>
      )}
    </>
  );
}
