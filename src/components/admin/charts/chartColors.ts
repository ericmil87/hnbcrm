// Categorical slots of the admin charts: `--rgb-chart-1..4` in src/index.css (blue, orange, aqua, yellow; each
// theme has its own validated values). Class names are spelled out so Tailwind can see them.
// The slot belongs to the entity (series), never to its rank or to what is currently visible.

export type ChartSlot = 1 | 2 | 3 | 4;

export const CHART_SLOTS: ReadonlyArray<ChartSlot> = [1, 2, 3, 4];

export const SLOT_FILL: Record<ChartSlot, string> = { 1: "fill-chart-1", 2: "fill-chart-2", 3: "fill-chart-3", 4: "fill-chart-4" };
export const SLOT_STROKE: Record<ChartSlot, string> = { 1: "stroke-chart-1", 2: "stroke-chart-2", 3: "stroke-chart-3", 4: "stroke-chart-4" };
export const SLOT_BG: Record<ChartSlot, string> = { 1: "bg-chart-1", 2: "bg-chart-2", 3: "bg-chart-3", 4: "bg-chart-4" };
/** Secondary encoding for overlaid lines (the palette separates 3 slots in all pairs; the 4th also gets a dash). */
export const SLOT_DASH: Record<ChartSlot, string | undefined> = { 1: undefined, 2: undefined, 3: undefined, 4: "5 3" };

export function slotOf(index: number): ChartSlot {
  return CHART_SLOTS[Math.min(CHART_SLOTS.length - 1, Math.max(0, index))];
}
