// Pure geometry of the inline-SVG charts of the /admin overview (no chart library on purpose).

export interface BarRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const CHART_W = 300;
export const CHART_H = 80;
/** A non-zero value never draws thinner than this, so a lone sale stays visible next to a big one. */
const MIN_BAR = 2;

/** One rect per value; the baseline is the bottom of the box. */
export function barRects(values: ReadonlyArray<number>, width = CHART_W, height = CHART_H): BarRect[] {
  const n = values.length;
  if (n === 0) return [];
  const max = Math.max(...values, 0);
  const slot = width / n;
  const gap = Math.min(2, slot * 0.25);
  return values.map((v, i) => {
    const h = max <= 0 || v <= 0 ? 0 : Math.max(MIN_BAR, (v / max) * (height - 2));
    return { x: i * slot + gap / 2, y: height - h, width: Math.max(1, slot - gap), height: h };
  });
}

/** Polyline points ("x,y x,y") for a line chart; the points sit at the center of each slot. */
export function linePoints(values: ReadonlyArray<number>, width = CHART_W, height = CHART_H): Array<{ x: number; y: number }> {
  const n = values.length;
  if (n === 0) return [];
  const max = Math.max(...values, 0);
  const slot = width / n;
  return values.map((v, i) => ({
    x: i * slot + slot / 2,
    y: max <= 0 ? height - 1 : height - 1 - (Math.max(0, v) / max) * (height - 6),
  }));
}

/** Index of the slot under a pointer at `offsetX` inside a box `boxWidth` wide, clamped to the series. */
export function indexFromOffset(offsetX: number, boxWidth: number, count: number): number {
  if (count <= 0 || boxWidth <= 0) return 0;
  const i = Math.floor((offsetX / boxWidth) * count);
  return Math.min(count - 1, Math.max(0, i));
}

/** Text alternative of a chart (screen readers get this instead of the picture). */
export function chartSummary(title: string, days: ReadonlyArray<{ day: string; value: number }>, fmt: (n: number) => string): string {
  if (days.length === 0) return `${title}: sem dados.`;
  const total = days.reduce((s, d) => s + d.value, 0);
  const peak = days.reduce((best, d) => (d.value > best.value ? d : best), days[0]);
  const peakText = peak.value > 0 ? ` Maior valor: ${fmt(peak.value)} em ${peak.day.slice(8, 10)}/${peak.day.slice(5, 7)}.` : " Nenhum valor no período.";
  return `${title}: ${days.length} dias, total ${fmt(total)}.${peakText}`;
}
