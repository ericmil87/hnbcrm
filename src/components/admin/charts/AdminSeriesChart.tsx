import { useId, useState } from "react";
import type { MouseEvent } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { barRects, chartSummary, CHART_H, CHART_W, indexFromOffset, linePoints } from "@/lib/adminChart";
import { shortDay } from "@/lib/adminDays";

export interface SeriesPoint {
  day: string;
  value: number;
}

interface AdminSeriesChartProps {
  title: string;
  points: ReadonlyArray<SeriesPoint>;
  format: (n: number) => string;
  kind?: "bar" | "line";
  /** Period total, already formatted. */
  total: string;
  /** Comparison line ("+12% vs. período anterior"), already built; `null` = none. */
  comparison?: { text: string; tone: "good" | "bad" | "neutral" } | null;
}

const COMPARISON_TONE = { good: "text-semantic-success", bad: "text-semantic-error", neutral: "text-text-muted" } as const;

/**
 * Accessible inline-SVG series. The picture is `role="img"` with a text summary; the value of a day
 * is read from the line below it (tap the chart or use the previous/next buttons: nothing depends on
 * hover) and every day is also in a collapsible table.
 */
export function AdminSeriesChart({ title, points, format, kind = "bar", total, comparison }: AdminSeriesChartProps) {
  const tableId = useId();
  const [picked, setPicked] = useState<number | null>(null);
  const last = Math.max(0, points.length - 1);
  const index = Math.min(picked ?? last, last);
  const current = points[index];
  const values = points.map((p) => p.value);
  const rects = barRects(values);
  const line = linePoints(values);
  const slot = points.length > 0 ? CHART_W / points.length : CHART_W;

  const onPick = (e: MouseEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    setPicked(indexFromOffset(e.clientX - box.left, box.width, points.length));
  };

  return (
    <figure className="rounded-card border border-border bg-surface-raised p-4">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="text-sm font-medium text-text-primary">{title}</span>
        <span className="text-sm text-text-secondary">
          <span className="font-semibold tabular-nums text-text-primary">{total}</span>
          {comparison && <span className={`ml-2 text-caption ${COMPARISON_TONE[comparison.tone]}`}>{comparison.text}</span>}
        </span>
      </figcaption>

      <svg
        viewBox={`0 0 ${CHART_W} ${CHART_H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={chartSummary(title, points, format)}
        className="mt-3 h-24 w-full cursor-pointer touch-manipulation"
        onClick={onPick}
      >
        <line x1="0" y1={CHART_H - 0.5} x2={CHART_W} y2={CHART_H - 0.5} className="stroke-border" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        {current && <rect x={index * slot} y={0} width={slot} height={CHART_H} className="fill-surface-overlay" />}
        {kind === "bar" ? (
          rects.map((r, i) => (
            <rect key={points[i].day} x={r.x} y={r.y} width={r.width} height={r.height} className="fill-brand-500" />
          ))
        ) : (
          <>
            {line.length > 1 && (
              <polyline
                points={line.map((p) => `${p.x},${p.y}`).join(" ")}
                fill="none"
                className="stroke-brand-500"
                strokeWidth="2"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            )}
          </>
        )}
      </svg>

      <div className="mt-2 flex items-center justify-between gap-2">
        <button
          type="button"
          aria-label="Dia anterior"
          disabled={index <= 0}
          onClick={() => setPicked(index - 1)}
          className="flex h-11 w-11 items-center justify-center rounded-full text-text-secondary hover:bg-surface-overlay disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          <ChevronLeft size={18} aria-hidden="true" />
        </button>
        <p className="text-center text-sm text-text-secondary" aria-live="polite">
          {current ? (
            <>
              <span className="tabular-nums">{shortDay(current.day)}</span>
              {": "}
              <span className="font-semibold tabular-nums text-text-primary">{format(current.value)}</span>
            </>
          ) : (
            "Sem dados"
          )}
        </p>
        <button
          type="button"
          aria-label="Dia seguinte"
          disabled={index >= last}
          onClick={() => setPicked(index + 1)}
          className="flex h-11 w-11 items-center justify-center rounded-full text-text-secondary hover:bg-surface-overlay disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          <ChevronRight size={18} aria-hidden="true" />
        </button>
      </div>

      <details className="mt-1">
        <summary className="flex min-h-11 cursor-pointer items-center text-caption font-medium text-text-secondary">Ver tabela dos dias</summary>
        <div className="max-h-64 overflow-y-auto">
          <table id={tableId} className="w-full text-left text-caption">
            <caption className="sr-only">{title} por dia</caption>
            <thead>
              <tr className="text-text-muted">
                <th scope="col" className="py-1 pr-3 font-medium">Dia</th>
                <th scope="col" className="py-1 text-right font-medium">Valor</th>
              </tr>
            </thead>
            <tbody>
              {points.map((p) => (
                <tr key={p.day} className="border-t border-border-subtle">
                  <th scope="row" className="py-1 pr-3 font-normal tabular-nums text-text-secondary">{shortDay(p.day)}</th>
                  <td className="py-1 text-right tabular-nums text-text-primary">{format(p.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
