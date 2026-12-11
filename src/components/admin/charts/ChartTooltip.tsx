import { useLayoutEffect, useRef, useState } from "react";
import { tooltipPlacement } from "@/lib/adminChartScale";
import { cn } from "@/lib/utils";
import { SLOT_BG } from "./chartColors";
import type { ChartSlot } from "./chartColors";

export interface TooltipRow {
  key: string;
  /** Series name (secondary text). */
  label?: string;
  /** Formatted value (the strong element). */
  value: string;
  slot?: ChartSlot;
}

interface ChartTooltipProps {
  /** "qui, 10/12" */
  title: string;
  /** "hoje, parcial", "3 dias"... */
  note?: string;
  rows: ReadonlyArray<TooltipRow>;
  /** Anchor, in pixels from the left edge of the positioned parent. */
  anchorX: number;
  /** Width of the positioned parent. */
  boxWidth: number;
  top?: number;
}

/**
 * HTML tooltip over a chart: lives beside the hovered mark (never covers it), flips and clamps inside the
 * parent so it is never clipped by the card edge. Values lead, names follow; rows are keyed with a short stroke.
 * It enhances: every value is also in the live text and in the table.
 */
export function ChartTooltip({ title, note, rows, anchorX, boxWidth, top = 4 }: ChartTooltipProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [tipWidth, setTipWidth] = useState(150);
  useLayoutEffect(() => {
    const w = ref.current?.offsetWidth ?? 0;
    if (w > 0) setTipWidth(w);
  }, [title, note, rows]);
  const { left } = tooltipPlacement(anchorX, tipWidth, boxWidth);
  return (
    <div
      ref={ref}
      role="tooltip"
      style={{ left, top }}
      className="pointer-events-none absolute z-10 max-w-[min(16rem,calc(100%-8px))] rounded-field border border-border bg-surface-overlay px-2.5 py-1.5 shadow-elevated"
    >
      <p className="whitespace-nowrap text-caption text-text-secondary">
        <span className="tabular-nums">{title}</span>
        {note && <span className="text-text-muted">{` · ${note}`}</span>}
      </p>
      <ul className="mt-0.5 space-y-0.5">
        {rows.map((r) => (
          <li key={r.key} className="flex items-center gap-2 whitespace-nowrap text-sm">
            {r.slot && <span aria-hidden="true" className={cn("h-0.5 w-3 shrink-0 rounded-full", SLOT_BG[r.slot])} />}
            <span className="font-semibold tabular-nums text-text-primary">{r.value}</span>
            {r.label && <span className="text-caption text-text-secondary">{r.label}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
