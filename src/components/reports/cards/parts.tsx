/** Peças comuns dos cartões de Relatórios: moldura com estados, número com variação, listas e tabela. */
import type { ReactNode } from "react";
import { Link } from "react-router";
import { t } from "@lingui/core/macro";
import { SortableTable, type Column } from "@/components/central/SortableTable";
import { cardCopy } from "@/components/cards/cardCopy";
import { CardFrame } from "@/components/cards/CardFrame";
import type { CardProps } from "@/components/cards/registry";
import { Sparkline, StatNumber, type StatNumberProps } from "@/components/ui/charts";
import type { CsvCell } from "@/lib/csv";
import { formatCount } from "@/lib/format";
import { countOfText, describeDelta, MIN_PERCENT_BASE, percentText } from "@/lib/reportNumbers";
import { cn } from "@/lib/utils";
import { WIDGET_CATALOG } from "../../../../convex/lib/widgetCatalog";
import { useCardSheet } from "../reportsContext";
import { readState, type Account, type Block, type Measure } from "./data";

function blockText(block: Block): string {
  switch (block) {
    case "filter":
      return t`Este número ainda não está disponível com este filtro.`;
    case "currency":
      return t`Houve vendas em mais de uma moeda, e este valor ainda não é separado por moeda.`;
    case "not_measured":
      return t`Não medido: a contagem de mensagens está desligada nesta conta.`;
  }
}

export interface ReportCardProps {
  card: CardProps;
  title?: string;
  subtitle?: string;
  reads: Parameters<typeof readState>[0];
  block?: Block;
  empty?: boolean;
  emptyText?: string;
  truncated?: boolean;
  truncatedText?: string;
  /** Linhas para a planilha, com o cabeçalho na primeira. */
  rows?: CsvCell[][];
  children?: ReactNode;
}

/** A moldura dos cartões, com o estado tirado das leituras e as linhas da planilha. */
export function ReportCard({ card, title, subtitle, reads, block, empty = false, emptyText, truncated, truncatedText, rows, children }: ReportCardProps) {
  const copy = cardCopy(card.widgetId, card.labels);
  const state = readState(reads);
  const status = block ? "empty" : state.status === "ready" && empty ? "empty" : state.status;
  const name = title ?? copy.title;
  useCardSheet(card.widgetId, name, status === "ready" ? rows : undefined);
  return (
    <CardFrame
      title={name}
      definition={copy.definition}
      subtitle={status === "ready" ? subtitle : undefined}
      status={status}
      emptyText={block ? blockText(block) : emptyText}
      truncated={!block && truncated}
      truncatedText={truncatedText}
      onRetry={state.onRetry}
    >
      {children}
    </CardFrame>
  );
}

/** Avisos de corte por tipo de leitura. */
export const cutText = {
  leads: () => t`Há mais registros do que o limite de leitura: contamos só os mais recentes do período.`,
  central: () => t`Muito movimento neste período: os números são parciais. Escolha um período menor para ver tudo.`,
  counters: () => t`Período com muitos registros diários: a contagem está incompleta. Escolha um período menor.`,
};

// ── Número com variação ─────────────────────────────────────────────────────

export interface Comparison {
  current: number;
  /** Ausente = comparação desligada. */
  previous: number | undefined;
  format?: (n: number) => string;
  /** Base da porcentagem, quando não é o próprio número (valor: quantas vendas). */
  base?: number;
}

/** Variação escrita. O dia de hoje, incompleto, não ganha seta: só o que foi ontem, o dia todo. */
export function comparisonProps(
  { current, previous, format = formatCount, base }: Comparison,
  partialDay: boolean
): Pick<StatNumberProps, "delta" | "comparison"> {
  if (previous === undefined) return {};
  const before = format(previous);
  if (partialDay) return { comparison: t`ontem, o dia todo: ${before}` };
  return { delta: describeDelta(current, previous, { base, format }), comparison: t`antes, ${before}` };
}

/** Pontos da mini-linha: por semana em período longo, para a linha não virar ruído. */
export function sparkPoints(values: readonly number[]): number[] {
  if (values.length < 14) return [...values];
  const weeks: number[] = [];
  // Conta de trás para a frente: a última semana é inteira, a primeira pode não ser e fica de fora.
  for (let end = values.length; end >= 7; end -= 7) weeks.unshift(values.slice(end - 7, end).reduce((a, b) => a + b, 0));
  return weeks;
}

export interface NumberCardProps {
  card: CardProps;
  title?: string;
  measure: Pick<Measure, "reads" | "block" | "truncated"> & { daily?: number[] };
  account: Account | undefined;
  value: string;
  comparison?: Comparison;
  note?: string;
  empty?: boolean;
  emptyText?: string;
  truncatedText?: string;
  rows?: CsvCell[][];
}

/** Cartão pequeno: um número, a variação e a mini-linha. */
export function NumberCard({ card, title, measure, account, value, comparison, note, empty, emptyText, truncatedText, rows }: NumberCardProps) {
  const name = title ?? cardCopy(card.widgetId, card.labels).title;
  const points = sparkPoints(measure.daily ?? []);
  const plain: CsvCell[][] = [[name, value], ...(comparison?.previous === undefined ? [] : [[t`Período anterior`, (comparison.format ?? formatCount)(comparison.previous)]])];
  return (
    <ReportCard
      card={card}
      title={title}
      reads={measure.reads}
      block={measure.block}
      truncated={measure.truncated}
      truncatedText={truncatedText}
      empty={empty}
      emptyText={emptyText}
      rows={rows ?? plain}
    >
      <StatNumber
        value={value}
        goodDirection={WIDGET_CATALOG[card.widgetId].goodDirection}
        {...(comparison ? comparisonProps(comparison, account?.partialDay ?? false) : {})}
      />
      {note && <p className="mt-1 text-xs text-text-muted tabular-nums">{note}</p>}
      {points.length > 1 && points.some((p) => p > 0) && (
        <Sparkline values={points} ariaLabel={t`Evolução no período`} className="mt-2" />
      )}
    </ReportCard>
  );
}

// ── Lista com "x de y" ──────────────────────────────────────────────────────

export interface RatioItem {
  key: string;
  label: string;
  count: number;
  base: number;
  muted?: boolean;
  href?: string;
}

/** Conversão por grupo: "31 de 142 (22%)". Sem base suficiente não há barra nem porcentagem. */
export function RatioBars({ items, ariaLabel }: { items: RatioItem[]; ariaLabel: string }) {
  return (
    <ul className="space-y-2.5" aria-label={ariaLabel}>
      {items.map((item) => {
        const percent = percentText(item.count, item.base);
        return (
          <li key={item.key}>
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="min-w-0 break-words text-text-secondary">
                <PersonName name={item.label} href={item.href} className="inline-flex min-h-11 items-center md:min-h-6" />
              </span>
              <span className="shrink-0 text-text-secondary tabular-nums">
                {countOfText(item.count, item.base)}
                {percent && <span className="ml-1.5 font-semibold text-text-primary">{percent}</span>}
              </span>
            </div>
            {item.base >= MIN_PERCENT_BASE && (
              <div className="mt-1 h-2 w-full rounded-full bg-surface-sunken" aria-hidden="true">
                <div
                  className={cn("h-2 rounded-full", item.muted ? "bg-border-strong" : "bg-brand-500")}
                  style={{ width: `${Math.min(100, (item.count / item.base) * 100)}%` }}
                />
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

// ── Tabela ──────────────────────────────────────────────────────────────────

export interface TableColumn<T> {
  key: string;
  header: string;
  /** Texto da célula. */
  text: (row: T) => string;
  sortValue?: (row: T) => number | string | null;
  /** Valor na planilha; padrão, o texto. */
  cell?: (row: T) => CsvCell;
}

export interface ReportTableProps<T> {
  caption: string;
  rows: T[];
  rowKey: (row: T) => string;
  /** A primeira coluna: o nome da linha. */
  name: { header: string; text: (row: T) => string; color?: (row: T) => string | undefined; note?: (row: T) => string | undefined; href?: (row: T) => string | undefined };
  columns: TableColumn<T>[];
  initialSort?: { key: string; dir: "asc" | "desc" };
  total?: { label: string; texts: string[] };
}

/** Planilha com o mesmo conteúdo da tabela. */
export function tableSheet<T>({ rows, name, columns }: Pick<ReportTableProps<T>, "rows" | "name" | "columns">): CsvCell[][] {
  return [
    [name.header, ...columns.map((c) => c.header)],
    ...rows.map((row) => [name.text(row), ...columns.map((c) => (c.cell ? c.cell(row) : c.text(row)))]),
  ];
}

const LINK = "rounded-sm underline decoration-border-strong underline-offset-4 hover:decoration-current focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500";

/** Nome da linha; vira link quando a pessoa tem ficha. */
const PersonName = ({ name, href, className }: { name: string; href?: string; className?: string }) =>
  href ? (
    <Link to={href} className={cn(LINK, className)}>
      {name}
    </Link>
  ) : (
    <>{name}</>
  );

const Dot = ({ color }: { color: string | undefined }) =>
  color ? <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: color }} aria-hidden="true" /> : null;

/** Tabela ordenável em telas largas (e no papel); no celular, um bloco por linha, sem rolar para o lado. */
export function ReportTable<T>({ caption, rows, rowKey, name, columns, initialSort, total }: ReportTableProps<T>) {
  const tableColumns: Column<T>[] = [
    {
      key: "name",
      header: name.header,
      sortValue: name.text,
      render: (row) => (
        <span className="flex items-center gap-2">
          <Dot color={name.color?.(row)} />
          <span className="max-w-[260px] truncate font-medium text-text-primary" title={name.text(row)}>
            <PersonName name={name.text(row)} href={name.href?.(row)} />
          </span>
          {name.note?.(row) && <span className="text-xs text-text-muted">{name.note(row)}</span>}
        </span>
      ),
    },
    ...columns.map(
      (c): Column<T> => ({ key: c.key, header: c.header, align: "right", sortValue: c.sortValue, render: (row) => c.text(row) })
    ),
  ];
  return (
    <>
      <div className="hidden sm:block print:block">
        <SortableTable
          fit
          caption={caption}
          rows={rows}
          columns={tableColumns}
          rowKey={rowKey}
          initialSort={initialSort}
          footer={
            total && (
              <tr className="border-t border-border-strong font-semibold text-text-primary">
                <td className="sticky left-0 z-[1] bg-surface-raised px-3 py-2.5 print:static print:px-1.5">{total.label}</td>
                {total.texts.map((text, i) => (
                  <td key={columns[i].key} className="px-3 py-2.5 text-right tabular-nums print:px-1.5">
                    {text}
                  </td>
                ))}
              </tr>
            )
          }
        />
      </div>
      <ul className="divide-y divide-border-subtle sm:hidden print:hidden" aria-label={caption}>
        {rows.map((row) => (
          <li key={rowKey(row)} className="py-3 first:pt-0 last:pb-0">
            <Block name={name.text(row)} color={name.color?.(row)} note={name.note?.(row)} href={name.href?.(row)} pairs={columns.map((c) => [c.header, c.text(row)])} />
          </li>
        ))}
        {total && (
          <li className="py-3 last:pb-0">
            <Block name={total.label} pairs={columns.map((c, i) => [c.header, total.texts[i]])} />
          </li>
        )}
      </ul>
    </>
  );
}

function Block({ name, color, note, href, pairs }: { name: string; color?: string; note?: string; href?: string; pairs: Array<[string, string]> }) {
  return (
    <>
      <p className="flex items-center gap-2 break-words font-medium text-text-primary">
        <Dot color={color} />
        <span className="min-w-0">
          <PersonName name={name} href={href} className="inline-flex min-h-11 items-center" />
        </span>
        {note && <span className="text-xs font-normal text-text-muted">{note}</span>}
      </p>
      <dl className="mt-1 space-y-1 text-sm">
        {pairs.map(([header, text]) => (
          <div key={header} className="flex items-baseline justify-between gap-3">
            <dt className="text-text-muted">{header}</dt>
            <dd className="text-right text-text-primary tabular-nums">{text}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}
