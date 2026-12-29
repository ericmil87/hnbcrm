import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { cn } from "@/lib/utils";
import { medianBandIndex } from "@/lib/chartMath";
import { formatCount } from "@/lib/format";
import { TONE_CLASS } from "./colors";

export interface TimeBand {
  key: string;
  label: string;
  value: number;
}

export interface TimeBandHistogramProps {
  /** Na ordem, da faixa mais rápida para a mais lenta (7 faixas no tempo de resposta). */
  bands: TimeBand[];
  ariaLabel: string;
  formatValue?: (n: number) => string;
  emptyText?: string;
}

/**
 * Faixas de tempo com a marca da mediana. Um tom só: faixa é ordem, não nota. Em linhas, para os
 * nomes das faixas caberem em 375 px.
 */
export function TimeBandHistogram({ bands, ariaLabel, formatValue = formatCount, emptyText }: TimeBandHistogramProps) {
  const counts = bands.map((b) => b.value);
  const median = medianBandIndex(counts);
  if (median === null) {
    return <p className="py-4 text-sm text-text-muted">{emptyText ?? t`Sem dados no período.`}</p>;
  }
  const max = Math.max(...counts);
  return (
    <ul aria-label={ariaLabel}>
      {bands.map((band, i) => (
        <li key={band.key} className="grid min-h-8 grid-cols-[minmax(96px,40%)_1fr_auto] items-center gap-2 text-sm">
          <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-text-secondary">
            <span className="tabular-nums">{band.label}</span>
            {i === median && (
              <span className="inline-block rounded-full border border-border-strong px-1.5 text-micro font-semibold text-text-primary">
                <Trans>mediana</Trans>
              </span>
            )}
          </span>
          <span className="h-2 rounded-full bg-surface-sunken" aria-hidden="true">
            <span
              className={cn("block h-2 rounded-full", TONE_CLASS.primary)}
              style={{ width: `${band.value > 0 ? Math.max(2, (band.value / max) * 100) : 0}%` }}
            />
          </span>
          <span className="min-w-8 text-right font-semibold text-text-primary tabular-nums">{formatValue(band.value)}</span>
        </li>
      ))}
    </ul>
  );
}
