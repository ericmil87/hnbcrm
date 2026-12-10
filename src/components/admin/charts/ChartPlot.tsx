import { shortDay } from "@/lib/adminDays";
import { columnGeometry, plotLine, pointsAttr, roundedTopBarPath, xLabelIndices } from "@/lib/adminChartScale";
import type { PlotBox } from "@/lib/adminChartScale";
import { cn } from "@/lib/utils";
import { SLOT_DASH, SLOT_FILL, SLOT_STROKE } from "./chartColors";
import type { ChartSlot } from "./chartColors";

export const PLOT_TOP = 8;
export const PLOT_RIGHT = 8;
const X_LABEL_BAND = 22;
const BASE_PAD = 4;

export interface PlotLayer {
  key: string;
  /** `null` = not measured: a line breaks there, a bar is not drawn. */
  values: ReadonlyArray<number | null>;
  slot: ChartSlot;
}

export type PlotKind = "bar" | "grouped" | "line";

export interface ChartPlotProps {
  width: number;
  height: number;
  /** Left padding reserved for the y labels (same for every panel that shares an x axis). */
  left: number;
  /** One key per slot ("2026-12-10"); also the hit-target id. */
  days: ReadonlyArray<string>;
  /** Text under a slot when it gets a label; defaults to dd/mm. */
  xLabel?: (index: number) => string;
  layers: ReadonlyArray<PlotLayer>;
  kind: PlotKind;
  ticks: ReadonlyArray<number>;
  yMax: number;
  axisFormat: (n: number) => string;
  activeIndex: number | null;
  /** Slot drawn as partial data (today). */
  partialIndex: number | null;
  /** More partial slots (weeks of the window that cover fewer than 7 days); bars only. */
  edgePartial?: ReadonlyArray<number>;
  showXLabels: boolean;
  onHover: (index: number | null) => void;
  onPick: (index: number) => void;
}

/** x of the center of slot `index` (anchor of the tooltip). */
export function slotCenterX(index: number, count: number, width: number, left: number): number {
  const slot = (width - left - PLOT_RIGHT) / Math.max(1, count);
  return left + slot * (index + 0.5);
}

/**
 * Inline SVG plot in real pixels (no `preserveAspectRatio="none"`, so text and markers are never distorted):
 * recessive gridlines with labeled ticks, a baseline, x labels at sensible intervals, rounded bar tops anchored
 * to the baseline, 2px lines with an 8px focus marker, and one full-height hit target per day slot (the whole
 * slot is the pointer target, not the thin mark). The SVG is decorative (`aria-hidden`): the owner provides the
 * text alternative, the live readout and the table.
 */
export function ChartPlot({ width, height, left, days, xLabel, layers, kind, ticks, yMax, axisFormat, activeIndex, partialIndex, edgePartial, showXLabels, onHover, onPick }: ChartPlotProps) {
  const n = days.length;
  const bottomPad = showXLabels ? X_LABEL_BAND : BASE_PAD;
  const box: PlotBox = { x: left, y: PLOT_TOP, width: Math.max(1, width - left - PLOT_RIGHT), height: Math.max(1, height - PLOT_TOP - bottomPad) };
  const baseline = box.y + box.height;
  const yOf = (t: number) => baseline - (yMax > 0 ? t / yMax : 0) * box.height;
  const k = layers.length;
  const geo = layers.map((l) => columnGeometry(l.values.map((v) => v ?? 0), box, yMax));
  const edge = new Set(edgePartial ?? []);
  const slotW = box.width / Math.max(1, n);
  const labelIdx = showXLabels ? xLabelIndices(n, Math.max(2, Math.floor(box.width / 46))) : [];
  const dimmed = activeIndex !== null;

  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" focusable="false" className="block max-w-full touch-manipulation overflow-visible" onPointerLeave={() => onHover(null)}>
      {ticks.map((t) => (
        <g key={t}>
          {t > 0 && <line x1={left} x2={width - PLOT_RIGHT} y1={yOf(t)} y2={yOf(t)} className="stroke-border-subtle" strokeWidth="1" />}
          <text x={left - 6} y={yOf(t)} textAnchor="end" dominantBaseline="central" className="fill-text-muted text-caption tabular-nums">
            {axisFormat(t)}
          </text>
        </g>
      ))}
      <line x1={left} x2={width - PLOT_RIGHT} y1={baseline + 0.5} y2={baseline + 0.5} className="stroke-border-strong" strokeWidth="1" />

      {activeIndex !== null && kind !== "line" && <rect x={left + activeIndex * slotW} y={box.y} width={slotW} height={box.height} className="fill-surface-overlay" />}
      {activeIndex !== null && kind === "line" && geo[0]?.[activeIndex] && (
        <line x1={geo[0][activeIndex].cx} x2={geo[0][activeIndex].cx} y1={box.y} y2={baseline} className="stroke-border-strong" strokeWidth="1" strokeDasharray="3 3" />
      )}

      {kind !== "line" &&
        layers.map((layer, j) =>
          geo[j].map((g, i) => {
            if (g.barHeight <= 0) return null;
            const groupW = k === 1 ? g.barWidth : Math.max(k, Math.min(g.slotWidth - 2, k * 14));
            const w = k === 1 ? groupW : Math.max(1, groupW / k - (groupW / k > 4 ? 1 : 0));
            const x = g.cx - groupW / 2 + (groupW / k) * j + (k === 1 ? 0 : (groupW / k - w) / 2);
            const partial = i === partialIndex || edge.has(i);
            return (
              <path
                key={`${layer.key}:${days[i]}`}
                d={roundedTopBarPath(x, g.barY, w, g.barHeight, 3)}
                className={cn(SLOT_FILL[layer.slot], SLOT_STROKE[layer.slot], dimmed && i !== activeIndex && "opacity-70")}
                fillOpacity={partial ? 0.4 : 1}
                strokeWidth={partial ? 1.5 : 0}
                strokeDasharray={partial ? "3 2" : undefined}
              />
            );
          }),
        )}

      {kind === "line" &&
        layers.map((layer) => {
          const pts = plotLine(layer.values.map((v) => v ?? 0), box, yMax);
          // Runs of measured days: an unmeasured day breaks the line instead of being drawn as zero.
          const runs: Array<Array<{ x: number; y: number; i: number }>> = [];
          let cur: Array<{ x: number; y: number; i: number }> = [];
          layer.values.forEach((v, i) => {
            if (v === null) {
              if (cur.length > 0) runs.push(cur);
              cur = [];
            } else cur.push({ ...pts[i], i });
          });
          if (cur.length > 0) runs.push(cur);
          const dash = k > 1 ? SLOT_DASH[layer.slot] : undefined;
          return (
            <g key={layer.key} className={SLOT_STROKE[layer.slot]} fill="none" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
              {runs.map((run) => {
                const tail = partialIndex !== null && run.length > 1 && run[run.length - 1].i === partialIndex && partialIndex === n - 1;
                const solid = tail ? run.slice(0, -1) : run;
                return (
                  <g key={run[0].i}>
                    {solid.length > 1 && <polyline points={pointsAttr(solid)} strokeDasharray={dash} />}
                    {tail && <polyline points={pointsAttr(run.slice(-2))} strokeDasharray="3 3" />}
                    {solid.length === 1 && <circle cx={solid[0].x} cy={solid[0].y} r="2" className={SLOT_FILL[layer.slot]} stroke="none" />}
                  </g>
                );
              })}
            </g>
          );
        })}
      {kind === "line" &&
        activeIndex !== null &&
        layers.map((layer) => {
          if (layer.values[activeIndex] === null) return null;
          const p = plotLine(layer.values.map((v) => v ?? 0), box, yMax)[activeIndex];
          return p ? <circle key={layer.key} cx={p.x} cy={p.y} r="4" strokeWidth="2" className={cn(SLOT_FILL[layer.slot], "stroke-surface-raised")} /> : null;
        })}

      {labelIdx.map((i) => {
        const cx = left + slotW * (i + 0.5);
        const anchor = cx + 16 > width ? "end" : cx - 16 < 0 ? "start" : "middle";
        const x = anchor === "end" ? width - 2 : anchor === "start" ? 2 : cx;
        const text = i === partialIndex ? "hoje" : xLabel ? xLabel(i) : shortDay(days[i]);
        return (
          <text key={days[i]} x={x} y={baseline + 15} textAnchor={anchor} className={cn("text-caption tabular-nums", i === activeIndex ? "fill-text-primary font-semibold" : "fill-text-muted")}>
            {text}
          </text>
        );
      })}

      {days.map((day, i) => (
        <rect
          key={day}
          data-day={day}
          x={left + i * slotW}
          y={0}
          width={slotW}
          height={height}
          className="fill-transparent"
          onPointerEnter={() => onHover(i)}
          onPointerMove={() => onHover(i)}
          onClick={() => onPick(i)}
        />
      ))}
    </svg>
  );
}
