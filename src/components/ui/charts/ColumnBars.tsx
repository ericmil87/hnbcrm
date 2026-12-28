import { notMeasured } from "@/lib/notMeasured";
import { t } from "@lingui/core/macro";
import { EMPTY } from "@/lib/format";
import { cn } from "@/lib/utils";
import { TONE_CLASS } from "./colors";

export interface ColumnItem {
  key: string;
  label: string;
  /** `null` = não medido: a coluna fica com "—", nunca com 0. */
  value: number | null;
  /** A coluna em destaque usa a cor da marca; havendo destaque, as demais ficam em cinza. */
  highlight?: boolean;
}

export interface ColumnBarsProps {
  items: ColumnItem[];
  formatValue: (n: number) => string;
  ariaLabel: string;
  /** Altura da área das colunas em pixels. */
  height?: number;
  emptyText?: string;
}

/** Barras verticais por categoria (ex.: recebidos por semana). Para série diária, use `TimeSeriesChart`. */
export function ColumnBars({ items, formatValue, ariaLabel, height = 96, emptyText }: ColumnBarsProps) {
  const max = Math.max(0, ...items.map((i) => i.value ?? 0));
  if (items.length === 0 || max === 0) {
    return <p className="py-4 text-sm text-text-muted">{emptyText ?? t`Sem dados no período.`}</p>;
  }
  const hasHighlight = items.some((i) => i.highlight);
  // Com muitas colunas, só alguns rótulos cabem em 375 px; o valor de todas segue na lista oculta.
  const labelEvery = Math.max(1, Math.ceil(items.length / 6));
  return (
    <div>
      <div role="img" aria-label={ariaLabel}>
        <div className="flex items-end gap-1 border-b border-border sm:gap-2">
          {items.map((item) => (
            <div key={item.key} className="flex min-w-0 flex-1 flex-col items-center justify-end">
              {items.length <= 12 && (
                <span className="text-micro font-semibold text-text-primary tabular-nums">{item.value === null ? EMPTY : formatValue(item.value)}</span>
              )}
              <div className="flex w-full max-w-8 items-end" style={{ height }}>
                <div
                  data-part="column"
                  className={cn("w-full rounded-t", TONE_CLASS[!hasHighlight || item.highlight ? "primary" : "muted"])}
                  style={{ height: `${item.value ? Math.max(2, (item.value / max) * 100) : 0}%` }}
                />
              </div>
            </div>
          ))}
        </div>
        <div className="mt-1 flex gap-1 sm:gap-2">
          {items.map((item, i) => (
            <span key={item.key} className="min-w-0 flex-1 whitespace-nowrap text-center text-micro text-text-muted tabular-nums">
              {i % labelEvery === 0 ? item.label : ""}
            </span>
          ))}
        </div>
      </div>
      <ul className="sr-only">
        {items.map((item) => (
          <li key={item.key}>
            {item.label}: {item.value === null ? notMeasured() : formatValue(item.value)}
          </li>
        ))}
      </ul>
    </div>
  );
}
