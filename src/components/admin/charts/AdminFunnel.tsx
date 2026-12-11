import { funnelRows, formatPct, funnelSummary } from "@/lib/adminChartFunnel";
import type { FunnelStepInput } from "@/lib/adminChartFunnel";
import { formatCount } from "@/lib/format";

interface AdminFunnelProps {
  /** In order, first = top of the funnel (Cadastros → Empresas criadas → Ativadas → Pagantes). */
  steps: ReadonlyArray<FunnelStepInput>;
  format?: (n: number) => string;
  /** Optional heading rendered as the figure caption. */
  title?: string;
}

/**
 * Horizontal funnel: per step the label, the count, a bar and the conversion from the previous step and from the first.
 * Odd data is shown as is: zeros read "—" for a conversion with nothing to divide by, a step larger than the previous
 * keeps its number (and a conversion above 100%) with a bar capped at the width of the track, never negative or Infinity.
 * One hue for every bar: steps are an ordered sequence of the same thing, not categories.
 */
export function AdminFunnel({ steps, format = formatCount, title }: AdminFunnelProps) {
  const rows = funnelRows(steps);
  if (rows.length === 0) return <p className="text-sm text-text-muted">Sem dados no período</p>;
  return (
    <figure aria-label={title ?? "Funil"} className="rounded-card border border-border bg-surface-raised p-4">
      {title && <figcaption className="text-sm font-medium text-text-primary">{title}</figcaption>}
      <p className="sr-only">{funnelSummary(rows, format)}</p>
      <ol className={title ? "mt-3 space-y-3" : "space-y-3"}>
        {rows.map((r, i) => (
          <li key={r.key}>
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 text-sm text-text-secondary">
                <span className="tabular-nums text-text-muted">{`${i + 1}. `}</span>
                {r.label}
              </span>
              <span className="shrink-0 text-lg font-semibold tabular-nums text-text-primary">{format(r.value)}</span>
            </div>
            <div aria-hidden="true" className="mt-1 h-3 overflow-hidden rounded-full bg-surface-sunken">
              <div className="h-full min-w-0 rounded-full bg-chart-1 motion-safe:transition-[width] motion-safe:duration-300" style={{ width: `${r.value > 0 ? Math.max(2, r.widthPct) : 0}%` }} />
            </div>
            {i > 0 && (
              <p className="mt-1 text-caption text-text-muted">
                <span className="tabular-nums text-text-secondary">{formatPct(r.fromPrev)}</span>
                {" da etapa anterior · "}
                <span className="tabular-nums text-text-secondary">{formatPct(r.fromFirst)}</span>
                {" do início"}
              </p>
            )}
          </li>
        ))}
      </ol>
    </figure>
  );
}
