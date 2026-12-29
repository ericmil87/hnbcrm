import { CHART_COLORS } from "@/components/ui/charts/colors";
import { t as tr } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

/**
 * Gráficos de Relatórios. Os genéricos moram em `components/ui/charts` (porta única); aqui fica só o
 * que é próprio desta área.
 */

export { BarList, type BarItem } from "@/components/ui/charts/BarList";
export { TimeSeriesChart, type SeriesDef } from "@/components/ui/charts/TimeSeriesChart";
export { CHART_COLORS };

/** Gasto × receita por campanha: duas barras por linha, mesma escala. */
export function SpendRevenueBars({
  items,
  formatValue,
}: {
  items: Array<{ key: string; label: string; spend: number; revenue: number; hint?: string }>;
  formatValue: (n: number) => string;
}) {
  const max = Math.max(0, ...items.flatMap((i) => [i.spend, i.revenue]));
  if (items.length === 0 || max === 0) {
    return <p className="text-sm text-text-muted py-4"><Trans>Sem investimento nem receita atribuída no período.</Trans></p>;
  }
  const w = (v: number) => `${Math.max(v > 0 ? 1.5 : 0, (v / max) * 100)}%`;
  return (
    <div>
      <div className="mb-3 flex gap-4 text-xs text-text-secondary">
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-3 rounded-sm" style={{ background: CHART_COLORS.spend }} /> <Trans>Gasto</Trans>
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-3 rounded-sm" style={{ background: CHART_COLORS.primary }} /> <Trans>Receita</Trans>
        </span>
      </div>
      <ul className="space-y-3.5" aria-label={tr`Gasto e receita por campanha`}>
        {items.map((item) => (
          <li key={item.key}>
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="truncate text-text-secondary">{item.label}</span>
              {item.hint && <span className="shrink-0 text-xs font-semibold text-text-primary tabular-nums">{item.hint}</span>}
            </div>
            <div className="mt-1 flex items-center gap-2">
              <div className="h-2 flex-1 rounded-full bg-surface-sunken">
                <div className="h-2 rounded-full" style={{ width: w(item.spend), background: CHART_COLORS.spend }} />
              </div>
              <span className="w-24 shrink-0 text-right text-xs text-text-muted tabular-nums">{formatValue(item.spend)}</span>
            </div>
            <div className="mt-1 flex items-center gap-2">
              <div className="h-2 flex-1 rounded-full bg-surface-sunken">
                <div className="h-2 rounded-full" style={{ width: w(item.revenue), background: CHART_COLORS.primary }} />
              </div>
              <span className="w-24 shrink-0 text-right text-xs text-text-primary tabular-nums">{formatValue(item.revenue)}</span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
