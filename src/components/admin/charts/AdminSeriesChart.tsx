import { useId, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { chartSummary, dayLabel } from "@/lib/adminChart";
import { niceTicks, yAxisWidth } from "@/lib/adminChartScale";
import { shortDay, todayKey } from "@/lib/adminDays";
import { cn } from "@/lib/utils";
import { ChartPlot, slotCenterX } from "./ChartPlot";
import { ChartTooltip } from "./ChartTooltip";
import { useElementWidth } from "./useElementWidth";
import type { ChartSlot } from "./chartColors";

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
  /** Comparison line ("+12% vs. período anterior") already built; `null` = none. */
  comparison?: { text: string; tone: "good" | "bad" | "neutral" } | null;
  /** Plot height in px (default 150; `compact` = 96). */
  height?: number;
  compact?: boolean;
  /** Day key ("YYYY-MM-DD", São Paulo) of today: its column is drawn as partial ("hoje, parcial"). Default: today. */
  today?: string;
  /** Formatter of the y ticks when shorter than `format` (e.g. compact money). */
  axisFormat?: (n: number) => string;
  /** Categorical color slot (default 1). Use the slot of the entity when the same series appears in another chart. */
  seriesSlot?: ChartSlot;
}

const COMPARISON_TONE = { good: "text-semantic-success", bad: "text-semantic-error", neutral: "text-text-muted" } as const;
const STEP_BUTTON =
  "flex h-11 w-11 items-center justify-center rounded-full text-text-secondary hover:bg-surface-overlay disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500";

/**
 * Accessible daily series (inline SVG + HTML, no chart library). Hover or keyboard focus (arrows, Home/End) on a day
 * shows a tooltip with weekday, date and value and highlights the mark; the whole day slot is the pointer target;
 * a tap selects (and the previous/next buttons step). The tooltip never gates a value: the live line under the plot
 * and the collapsible table carry every number. Today's column is drawn as partial.
 */
export function AdminSeriesChart({ title, points, format, kind = "bar", total, comparison, height, compact = false, today, axisFormat, seriesSlot = 1 }: AdminSeriesChartProps) {
  const tableId = useId();
  const [boxRef, width] = useElementWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const [pinned, setPinned] = useState<number | null>(null);
  const pinSource = useRef<"key" | "pointer">("pointer");
  const [todayDefault] = useState(() => todayKey(Date.now()));
  const todayDay = today ?? todayDefault;

  const n = points.length;
  const last = Math.max(0, n - 1);
  const values = useMemo(() => points.map((p) => p.value), [points]);
  const days = useMemo(() => points.map((p) => p.day), [points]);
  const empty = n === 0 || values.every((v) => !(v > 0));
  const plotHeight = height ?? (compact ? 96 : 150);
  const axisFmt = axisFormat ?? format;

  const { ticks, max } = useMemo(() => niceTicks(Math.max(0, ...values), 3, true), [values]);
  const left = yAxisWidth(ticks.map(axisFmt));
  const partialIndex = points.findIndex((p) => p.day === todayDay);
  const partial = partialIndex >= 0 ? partialIndex : null;

  const shown = hover ?? pinned; // tooltip + highlight
  const index = Math.min(shown ?? last, last); // live readout
  const current = points[index];

  const pick = (i: number, source: "key" | "pointer") => {
    pinSource.current = source;
    setPinned(Math.min(last, Math.max(0, i)));
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const from = pinned ?? last;
    let next: number | null = null;
    if (e.key === "ArrowLeft") next = from - 1;
    else if (e.key === "ArrowRight") next = from + 1;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = last;
    else if (e.key === "Escape") {
      setPinned(null);
      return;
    }
    if (next === null) return;
    e.preventDefault();
    pick(next, "key");
  };

  const tipPoint = shown !== null ? points[Math.min(shown, last)] : undefined;
  const tipIsPartial = tipPoint !== undefined && tipPoint.day === todayDay;

  return (
    <figure className="min-w-0 rounded-card border border-border bg-surface-raised p-4">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="text-sm font-medium text-text-primary">{title}</span>
        <span className="text-sm text-text-secondary">
          <span className="font-semibold tabular-nums text-text-primary">{total}</span>
          {comparison && <span className={`ml-2 text-caption ${COMPARISON_TONE[comparison.tone]}`}>{comparison.text}</span>}
        </span>
      </figcaption>

      {empty ? (
        <div
          role="img"
          aria-label={chartSummary(title, points, format)}
          className="mt-3 flex items-center justify-center rounded-field border border-dashed border-border-subtle text-sm text-text-muted"
          style={{ height: plotHeight }}
        >
          Sem dados no período
        </div>
      ) : (
        <>
          <div
            ref={boxRef}
            role="img"
            tabIndex={0}
            aria-label={`${chartSummary(title, points, format)} Use as setas para percorrer os dias.`}
            onKeyDown={onKeyDown}
            onFocus={() => {
              if (pinned === null) pick(last, "key");
            }}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null) && pinSource.current === "key") setPinned(null);
            }}
            onPointerLeave={() => setHover(null)}
            className="relative mt-3 rounded-field focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            <ChartPlot
              width={width}
              height={plotHeight + 26}
              left={left}
              days={days}
              layers={[{ key: "value", values, slot: seriesSlot }]}
              kind={kind}
              ticks={ticks}
              yMax={max}
              axisFormat={axisFmt}
              activeIndex={shown === null ? null : Math.min(shown, last)}
              partialIndex={partial}
              showXLabels
              onHover={setHover}
              onPick={(i) => pick(i, "pointer")}
            />
            {tipPoint && shown !== null && (
              <ChartTooltip
                title={dayLabel(tipPoint.day)}
                note={tipIsPartial ? "hoje, parcial" : undefined}
                rows={[{ key: "value", label: title, value: format(tipPoint.value), slot: seriesSlot }]}
                anchorX={slotCenterX(Math.min(shown, last), n, width, left)}
                boxWidth={width}
              />
            )}
          </div>

          <div className="mt-1 flex items-center justify-between gap-2">
            <button type="button" aria-label="Dia anterior" disabled={index <= 0} onClick={() => pick(index - 1, "pointer")} className={STEP_BUTTON}>
              <ChevronLeft size={18} aria-hidden="true" />
            </button>
            <p className="text-center text-sm text-text-secondary" aria-live="polite">
              {current ? (
                <>
                  <span className="tabular-nums">{dayLabel(current.day)}</span>
                  {current.day === todayDay && <span className="text-text-muted">{" (hoje, parcial)"}</span>}
                  {": "}
                  <span className="font-semibold tabular-nums text-text-primary">{format(current.value)}</span>
                </>
              ) : (
                "Sem dados"
              )}
            </p>
            <button type="button" aria-label="Dia seguinte" disabled={index >= last} onClick={() => pick(index + 1, "pointer")} className={STEP_BUTTON}>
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
                    <tr key={p.day} className={cn("border-t border-border-subtle")}>
                      <th scope="row" className="py-1 pr-3 font-normal tabular-nums text-text-secondary">
                        {shortDay(p.day)}
                        {p.day === todayDay && " (hoje, parcial)"}
                      </th>
                      <td className="py-1 text-right tabular-nums text-text-primary">{format(p.value)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
    </figure>
  );
}
