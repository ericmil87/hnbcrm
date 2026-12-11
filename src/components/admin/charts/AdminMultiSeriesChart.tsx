import { useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { dayLabel, multiSeriesSummary } from "@/lib/adminChart";
import { niceTicks, yAxisWidth } from "@/lib/adminChartScale";
import { sumByBucket, weekBuckets, weekRangeLabel } from "@/lib/adminChartWeeks";
import { shortDay, todayKey } from "@/lib/adminDays";
import { cn } from "@/lib/utils";
import { ChartPlot, slotCenterX } from "./ChartPlot";
import { ChartTooltip } from "./ChartTooltip";
import type { TooltipRow } from "./ChartTooltip";
import { SLOT_BG, slotOf } from "./chartColors";
import type { ChartSlot } from "./chartColors";
import { useElementWidth } from "./useElementWidth";

export interface MultiSeries {
  key: string;
  label: string;
  /** One value per entry of `days`; `null` = not measured that day (the line breaks, no bar, "—" in the readout). */
  values: ReadonlyArray<number | null>;
}

export type MultiSeriesMode = "lines" | "grouped" | "smallMultiples";

interface AdminMultiSeriesChartProps {
  title: string;
  /** Day keys ("YYYY-MM-DD", São Paulo), oldest first. */
  days: ReadonlyArray<string>;
  /** 2 to 4 series; the color slot is the position in this array (the entity keeps its color). */
  series: ReadonlyArray<MultiSeries>;
  format: (n: number) => string;
  /** Default `smallMultiples` (see the comment on the component). */
  mode?: MultiSeriesMode;
  /** Day key of today: its slot is drawn as partial. Default: today. */
  today?: string;
  /** Show the `Dia` / `Semana` switch (default true). */
  weeklyToggle?: boolean;
  /** Start grouped by week (default `day`). */
  defaultGranularity?: "day" | "week";
  /** Height of one panel (small multiples) or of the whole plot (lines, grouped). */
  height?: number;
}

const PANEL_H = 76;
/** Under the first panel's title row, so the tooltip never covers the title or its readout. */
const TIP_TOP_STACKED = 26;
const STEP_BUTTON =
  "flex h-11 w-11 items-center justify-center rounded-full text-text-secondary hover:bg-surface-overlay disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500";

/**
 * Several daily series of different magnitude (new users ~40/day, paying customers ~1/day) with a shared x axis.
 *
 * Form chosen (dataviz method, "tell distinct series apart" on sparse counts): SMALL MULTIPLES by default, one
 * short panel per series, stacked, sharing the x axis and a common crosshair/tooltip. Why: overlaid lines of series
 * whose scales differ by 10-40x either flatten the small ones against the baseline (one honest y axis) or force a dual
 * axis (forbidden); sparse counts also overlap constantly and 4 overlapping hues are the exact case where
 * the categorical palette only separates 3 slots in every pairing. In panels each series keeps its own readable
 * scale (labeled ticks), colors only name the entity (the legend and panel titles are direct labels), and nothing overlaps.
 * `lines` and `grouped` stay available for series of the same magnitude: they use ONE y axis, never two.
 *
 * Series toggles: color follows the entity (slot = index in `series`), so hiding one never repaints the others.
 * The last visible series cannot be hidden. Every number is also in the live line and in the table.
 */
export function AdminMultiSeriesChart({ title, days, series, format, mode = "smallMultiples", today, weeklyToggle = true, defaultGranularity = "day", height }: AdminMultiSeriesChartProps) {
  const [boxRef, width] = useElementWidth<HTMLDivElement>();
  const [granularity, setGranularity] = useState<"day" | "week">(defaultGranularity);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const [hover, setHover] = useState<number | null>(null);
  const [pinned, setPinned] = useState<number | null>(null);
  const pinSource = useRef<"key" | "pointer">("pointer");
  const [todayDefault] = useState(() => todayKey(Date.now()));
  const todayDay = today ?? todayDefault;

  const all = useMemo(() => series.slice(0, 4).map((s, i) => ({ ...s, slot: slotOf(i) as ChartSlot })), [series]);

  // Data at the chosen granularity.
  const view = useMemo(() => {
    if (granularity === "day") {
      return {
        keys: [...days],
        values: all.map((s): Array<number | null> => [...s.values]),
        label: (i: number) => shortDay(days[i] ?? ""),
        title: (i: number) => dayLabel(days[i] ?? ""),
        note: (i: number) => (days[i] === todayDay ? "hoje, parcial" : undefined),
        partialIndex: days.indexOf(todayDay) >= 0 ? days.indexOf(todayDay) : null,
        edgePartial: [] as number[],
      };
    }
    const buckets = weekBuckets(days);
    const todayIdx = days.indexOf(todayDay);
    return {
      keys: buckets.map((b) => b.weekStart),
      values: all.map((s): Array<number | null> => sumByBucket(s.values.map((v) => v ?? 0), buckets)),
      label: (i: number) => shortDay(buckets[i]?.firstDay ?? ""),
      title: (i: number) => (buckets[i] ? `Semana de ${weekRangeLabel(buckets[i])}` : ""),
      note: (i: number) => {
        const b = buckets[i];
        if (!b) return undefined;
        if (todayIdx >= b.from && todayIdx <= b.to) return `hoje, parcial · ${b.days} ${b.days === 1 ? "dia" : "dias"}`;
        return b.days < 7 ? `${b.days} ${b.days === 1 ? "dia" : "dias"}` : undefined;
      },
      partialIndex: todayIdx >= 0 ? buckets.findIndex((b) => todayIdx >= b.from && todayIdx <= b.to) : null,
      // First/last week of the window with fewer than 7 days: drawn like today (partial), never like a full week.
      edgePartial: buckets.flatMap((b, i) => (b.days < 7 && !(todayIdx >= b.from && todayIdx <= b.to) ? [i] : [])),
    };
  }, [granularity, days, all, todayDay]);

  const n = view.keys.length;
  const last = Math.max(0, n - 1);
  const visible = useMemo(() => all.map((s, i) => ({ ...s, vals: view.values[i] })).filter((s) => !hidden.has(s.key)), [all, view, hidden]);
  const empty = n === 0 || all.every((s) => s.values.every((v) => !((v ?? 0) > 0)));
  const panelH = height ?? PANEL_H;
  const stacked = mode === "smallMultiples";
  const plotH = height ?? 170;

  const shared = useMemo(() => niceTicks(Math.max(0, ...visible.flatMap((s) => s.vals.map((v) => v ?? 0))), 3, true), [visible]);
  const panelTicks = useMemo(() => visible.map((s) => niceTicks(Math.max(0, ...s.vals.map((v) => v ?? 0)), 3, true)), [visible]);
  const labelsForPad = stacked ? panelTicks.flatMap((t) => t.ticks.map(format)) : shared.ticks.map(format);
  const left = yAxisWidth(labelsForPad);

  const shown = hover ?? pinned;
  const index = Math.min(shown ?? last, last);

  const pick = (i: number, source: "key" | "pointer") => {
    pinSource.current = source;
    setPinned(Math.min(last, Math.max(0, i)));
  };
  const toggle = (key: string) =>
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else if (all.length - prev.size > 1) next.add(key);
      return next;
    });
  const changeGranularity = (g: string) => {
    setGranularity(g as "day" | "week");
    setHover(null);
    setPinned(null);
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

  const fmtCell = (v: number | null | undefined) => (v === null || v === undefined ? "—" : format(v));
  const rows: TooltipRow[] = shown === null ? [] : visible.map((s) => ({ key: s.key, label: s.label, value: fmtCell(s.vals[Math.min(shown, last)]), slot: s.slot }));
  const summary = multiSeriesSummary(title, [...days], all.map((s) => ({ label: s.label, values: s.values.map((v) => v ?? 0) })), format);
  const plotCommon = { width, left, days: view.keys, xLabel: view.label, axisFormat: format, partialIndex: view.partialIndex, edgePartial: view.edgePartial, onHover: setHover, onPick: (i: number) => pick(i, "pointer") };
  const active = shown === null ? null : Math.min(shown, last);

  return (
    <figure className="min-w-0 rounded-card border border-border bg-surface-raised p-4">
      <figcaption className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <span className="text-sm font-medium text-text-primary">{title}</span>
        {weeklyToggle && (
          <SegmentedControl
            ariaLabel="Agrupar por"
            size="sm"
            value={granularity}
            onValueChange={changeGranularity}
            options={[
              { value: "day", label: "Dia" },
              { value: "week", label: "Semana" },
            ]}
          />
        )}
      </figcaption>

      <ul aria-label="Séries (toque para mostrar ou ocultar)" className="mt-3 flex flex-wrap gap-2">
        {all.map((s) => {
          const off = hidden.has(s.key);
          const total = s.values.reduce<number>((sum, v) => sum + (v !== null && Number.isFinite(v) ? v : 0), 0);
          return (
            <li key={s.key}>
              <button
                type="button"
                aria-pressed={!off}
                onClick={() => toggle(s.key)}
                className={cn(
                  "flex min-h-11 items-center gap-2 rounded-full border px-3 text-left text-caption focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500",
                  off ? "border-border-subtle text-text-muted" : "border-border bg-surface-sunken text-text-secondary",
                )}
              >
                <span aria-hidden="true" className={cn("h-0.5 w-3 shrink-0 rounded-full", off ? "bg-border-strong" : SLOT_BG[s.slot])} />
                <span className={cn(off && "line-through")}>{s.label}</span>
                <span className="font-semibold tabular-nums text-text-primary">{format(total)}</span>
              </button>
            </li>
          );
        })}
      </ul>

      {empty ? (
        <div
          role="img"
          aria-label={summary}
          className="mt-3 flex items-center justify-center rounded-field border border-dashed border-border-subtle text-sm text-text-muted"
          style={{ height: panelH * 2 }}
        >
          Sem dados no período
        </div>
      ) : (
        <>
          <div
            ref={boxRef}
            role="img"
            tabIndex={0}
            aria-label={`${summary} Use as setas para percorrer os ${granularity === "week" ? "períodos" : "dias"}.`}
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
            {stacked ? (
              visible.map((s, i) => {
                const readout = active === null ? null : (s.vals[active] ?? null);
                return (
                  <div key={s.key} className={cn(i > 0 && "mt-1")}>
                    <p className="flex items-baseline justify-between gap-2 text-caption text-text-secondary" style={{ paddingLeft: left }}>
                      <span className="flex items-center gap-1.5">
                        <span aria-hidden="true" className={cn("h-0.5 w-3 shrink-0 rounded-full", SLOT_BG[s.slot])} />
                        {s.label}
                      </span>
                      <span className="tabular-nums">
                        <span className="text-sm font-semibold text-text-primary">
                          {active === null ? format(s.vals.reduce<number>((a, b) => a + (b ?? 0), 0)) : fmtCell(readout)}
                        </span>
                        {active === null && " no período"}
                      </span>
                    </p>
                    <ChartPlot
                      {...plotCommon}
                      height={panelH + (i === visible.length - 1 ? 26 : 0)}
                      layers={[{ key: s.key, values: s.vals, slot: s.slot }]}
                      kind="bar"
                      ticks={panelTicks[i].ticks}
                      yMax={panelTicks[i].max}
                      activeIndex={active}
                      showXLabels={i === visible.length - 1}
                    />
                  </div>
                );
              })
            ) : (
              <ChartPlot
                {...plotCommon}
                height={plotH + 26}
                layers={visible.map((s) => ({ key: s.key, values: s.vals, slot: s.slot }))}
                kind={mode === "grouped" ? "grouped" : "line"}
                ticks={shared.ticks}
                yMax={shared.max}
                activeIndex={active}
                showXLabels
              />
            )}
            {active !== null && <ChartTooltip title={view.title(active)} note={view.note(active)} rows={rows} anchorX={slotCenterX(active, n, width, left)} boxWidth={width} top={stacked ? TIP_TOP_STACKED : undefined} />}
          </div>

          <div className="mt-1 flex items-center justify-between gap-2">
            <button type="button" aria-label={granularity === "week" ? "Semana anterior" : "Dia anterior"} disabled={index <= 0} onClick={() => pick(index - 1, "pointer")} className={STEP_BUTTON}>
              <ChevronLeft size={18} aria-hidden="true" />
            </button>
            <p className="text-center text-sm text-text-secondary" aria-live="polite">
              <span className="tabular-nums">{view.title(index)}</span>
              {view.note(index) && <span className="text-text-muted">{` (${view.note(index)})`}</span>}
              {": "}
              {visible.map((s, i) => (
                <span key={s.key}>
                  {i > 0 && " · "}
                  <span className="font-semibold tabular-nums text-text-primary">{fmtCell(s.vals[index])}</span>
                  <span className="text-caption">{` ${s.label}`}</span>
                </span>
              ))}
            </p>
            <button type="button" aria-label={granularity === "week" ? "Semana seguinte" : "Dia seguinte"} disabled={index >= last} onClick={() => pick(index + 1, "pointer")} className={STEP_BUTTON}>
              <ChevronRight size={18} aria-hidden="true" />
            </button>
          </div>

          <details className="mt-1">
            <summary className="flex min-h-11 cursor-pointer items-center text-caption font-medium text-text-secondary">Ver tabela</summary>
            <div className="max-h-64 overflow-auto">
              <table className="w-full text-left text-caption">
                <caption className="sr-only">{`${title} por ${granularity === "week" ? "semana" : "dia"}`}</caption>
                <thead>
                  <tr className="text-text-muted">
                    <th scope="col" className="py-1 pr-3 font-medium">{granularity === "week" ? "Semana" : "Dia"}</th>
                    {all.map((s) => (
                      <th key={s.key} scope="col" className="py-1 pl-2 text-right font-medium">{s.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {view.keys.map((k, i) => (
                    <tr key={k} className="border-t border-border-subtle">
                      <th scope="row" className="whitespace-nowrap py-1 pr-3 font-normal tabular-nums text-text-secondary">
                        {granularity === "week" ? view.title(i).replace("Semana de ", "") : shortDay(k)}
                        {view.note(i) && ` (${view.note(i)})`}
                      </th>
                      {all.map((s, j) => (
                        <td key={s.key} className="py-1 pl-2 text-right tabular-nums text-text-primary">{fmtCell(view.values[j][i])}</td>
                      ))}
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
