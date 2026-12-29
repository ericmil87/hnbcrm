import { t as tr } from "@lingui/core/macro";
import { cn } from "@/lib/utils";
import { CHART_COLORS } from "./colors";

export interface BarItem {
  key: string;
  label: string;
  value: number;
  /** Cor de identidade (unidade, estágio) — vira um ponto ao lado do rótulo. */
  dotColor?: string;
  /** Cor da barra; padrão laranja da marca. */
  barColor?: string;
  hint?: string;
  muted?: boolean;
}

/** Barras horizontais com rótulo e valor diretos — ranking, funil, motivos. */
export function BarList({
  items,
  formatValue,
  emptyText = tr`Sem dados no período.`,
  ariaLabel,
  max: maxOverride,
}: {
  items: BarItem[];
  formatValue: (n: number) => string;
  emptyText?: string;
  ariaLabel: string;
  /** Escala compartilhada com outra lista (ex.: grupo colapsado). */
  max?: number;
}) {
  const max = maxOverride ?? Math.max(0, ...items.map((i) => i.value));
  if (items.length === 0 || max === 0) {
    return <p className="text-sm text-text-muted py-4">{emptyText}</p>;
  }
  return (
    <ul className="space-y-2.5" aria-label={ariaLabel}>
      {items.map((item) => (
        <li key={item.key} className={cn(item.muted && "opacity-50")}>
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="flex min-w-0 items-center gap-2 text-text-secondary">
              {item.dotColor && (
                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: item.dotColor }} />
              )}
              <span className="truncate">{item.label}</span>
              {item.hint && <span className="shrink-0 text-xs text-text-muted">{item.hint}</span>}
            </span>
            <span className="shrink-0 font-semibold text-text-primary tabular-nums">{formatValue(item.value)}</span>
          </div>
          <div className="mt-1 h-2 w-full rounded-full bg-surface-sunken">
            <div
              className="h-2 rounded-full"
              style={{
                width: `${Math.max(item.value > 0 ? 1.5 : 0, (item.value / max) * 100)}%`,
                background: item.barColor ?? CHART_COLORS.primary,
              }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}
