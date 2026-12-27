import { t } from "@lingui/core/macro";
import { cn } from "@/lib/utils";
import { formatCount } from "@/lib/format";
import { TONE_CLASS, type ChartTone } from "./colors";

export interface StackedSegment {
  key: string;
  label: string;
  value: number;
  tone: ChartTone;
}

export interface StackedBarProps {
  segments: StackedSegment[];
  ariaLabel: string;
  formatValue?: (n: number) => string;
  /** Legenda com nome e número de cada parte: a cor nunca é a única pista. */
  showLegend?: boolean;
  emptyText?: string;
}

/** Barra única de 100% dividida em partes ("de cada lead que entrou, o que aconteceu"). */
export function StackedBar({ segments, ariaLabel, formatValue = formatCount, showLegend = true, emptyText }: StackedBarProps) {
  const total = segments.reduce((sum, s) => sum + Math.max(0, s.value), 0);
  if (total === 0) {
    return <p className="py-4 text-sm text-text-muted">{emptyText ?? t`Sem dados no período.`}</p>;
  }
  return (
    <div>
      <div role="img" aria-label={ariaLabel} className="flex h-7 w-full gap-0.5 overflow-hidden rounded-field">
        {segments
          .filter((s) => s.value > 0)
          .map((s) => (
            <div
              key={s.key}
              data-part="segment"
              className={cn("min-w-[3px]", TONE_CLASS[s.tone])}
              style={{ flexGrow: s.value, flexBasis: 0 }}
            />
          ))}
      </div>
      {showLegend && (
        <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
          {segments.map((s) => (
            <li key={s.key} className="min-w-0">
              <p className="text-base font-semibold text-text-primary tabular-nums">{formatValue(s.value)}</p>
              <p className="flex items-center gap-1.5 text-xs text-text-secondary">
                <span className={cn("h-2 w-2 shrink-0 rounded-sm", TONE_CLASS[s.tone])} aria-hidden="true" />
                {s.label}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
