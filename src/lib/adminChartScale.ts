// Pure geometry of the v2 /admin charts (pixel layout, nice ticks, tooltip placement). No chart library on purpose.

export interface PlotBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

const EPS = 1e-9;

/**
 * "Nice" y ticks from 0 to a round top that covers `maxValue`, at most `wanted` ticks.
 * `integer` (counts) never yields a fractional step. Empty/zero data = [0, 1].
 */
export function niceTicks(maxValue: number, wanted = 3, integer = true): { ticks: number[]; max: number } {
  if (!Number.isFinite(maxValue) || maxValue <= 0) return { ticks: [0, 1], max: 1 };
  const intervals = Math.max(1, wanted - 1);
  let raw = maxValue / intervals;
  if (integer) raw = Math.max(1, raw);
  const exp = Math.floor(Math.log10(raw));
  let step = Math.pow(10, exp + 1);
  outer: for (let e = exp; e <= exp + 1; e++) {
    for (const m of [1, 2, 2.5, 5, 10]) {
      const s = m * Math.pow(10, e);
      if (s + EPS < raw) continue;
      if (integer && Math.abs(s - Math.round(s)) > EPS) continue;
      step = s;
      break outer;
    }
  }
  const count = Math.ceil(maxValue / step - EPS);
  const ticks: number[] = [];
  for (let i = 0; i <= count; i++) ticks.push(Math.round(i * step * 1e9) / 1e9);
  return { ticks, max: ticks[ticks.length - 1] };
}

/**
 * Indices of the x labels: always the first and the last, evenly spaced in between, never more than
 * `maxLabels`, and the one before the last is dropped when it would touch it.
 */
export function xLabelIndices(count: number, maxLabels: number): number[] {
  if (count <= 0 || maxLabels <= 0) return [];
  if (count === 1) return [0];
  if (maxLabels === 1) return [count - 1];
  if (count <= maxLabels) return Array.from({ length: count }, (_, i) => i);
  const step = Math.ceil((count - 1) / (maxLabels - 1));
  const out: number[] = [];
  for (let i = 0; i < count - 1; i += step) out.push(i);
  const last = count - 1;
  while (out.length > 0 && last - out[out.length - 1] < step * 0.6) out.pop();
  out.push(last);
  return out;
}

/** Rough pixel width of a label at 12px (the plot reserves this for the y axis; no DOM measuring). */
export function estimateLabelWidth(text: string): number {
  return Math.ceil(text.length * 6.6);
}

/** Left padding of the plot: widest y tick label plus a gap. */
export function yAxisWidth(labels: ReadonlyArray<string>): number {
  return labels.reduce((w, l) => Math.max(w, estimateLabelWidth(l)), 0) + 8;
}

export interface ColumnGeometry {
  slotX: number;
  slotWidth: number;
  /** Horizontal center of the slot (where a line point or a tooltip anchors). */
  cx: number;
  barX: number;
  barWidth: number;
  barY: number;
  barHeight: number;
}

const MAX_BAR = 28;
/** A non-zero value never draws thinner than this, so a lone sale stays visible next to a big one. */
const MIN_BAR_H = 2;

/** One slot per value; bars sit on the bottom of `box` (the baseline), scaled to `yMax`. */
export function columnGeometry(values: ReadonlyArray<number>, box: PlotBox, yMax: number): ColumnGeometry[] {
  const n = values.length;
  if (n === 0) return [];
  const slot = box.width / n;
  const gap = slot >= 8 ? 2 + Math.min(4, slot * 0.1) : slot >= 4 ? 1 : 0.5;
  const barWidth = Math.max(1, Math.min(MAX_BAR, slot - gap));
  return values.map((v, i) => {
    const safe = Number.isFinite(v) && v > 0 ? v : 0;
    const h = safe === 0 || yMax <= 0 ? 0 : Math.min(box.height, Math.max(MIN_BAR_H, (safe / yMax) * box.height));
    const slotX = box.x + i * slot;
    const cx = slotX + slot / 2;
    return { slotX, slotWidth: slot, cx, barX: cx - barWidth / 2, barWidth, barY: box.y + box.height - h, barHeight: h };
  });
}

/** Bar with rounded top corners and a square bottom, so it stays anchored to the baseline. "" when flat. */
export function roundedTopBarPath(x: number, y: number, width: number, height: number, radius = 3): string {
  if (height <= 0 || width <= 0) return "";
  const r = Math.max(0, Math.min(radius, width / 2, height));
  const b = y + height;
  const f = (n: number) => Math.round(n * 100) / 100;
  return `M${f(x)},${f(b)}L${f(x)},${f(y + r)}Q${f(x)},${f(y)} ${f(x + r)},${f(y)}L${f(x + width - r)},${f(y)}Q${f(x + width)},${f(y)} ${f(x + width)},${f(y + r)}L${f(x + width)},${f(b)}Z`;
}

/** Points of a line at slot centers inside `box`, scaled to `yMax` (zero sits on the baseline). */
export function plotLine(values: ReadonlyArray<number>, box: PlotBox, yMax: number): Array<{ x: number; y: number }> {
  const n = values.length;
  if (n === 0) return [];
  const slot = box.width / n;
  return values.map((v, i) => {
    const safe = Number.isFinite(v) && v > 0 ? v : 0;
    return { x: box.x + i * slot + slot / 2, y: box.y + box.height - (yMax > 0 ? Math.min(1, safe / yMax) : 0) * box.height };
  });
}

export function pointsAttr(points: ReadonlyArray<{ x: number; y: number }>): string {
  return points.map((p) => `${Math.round(p.x * 100) / 100},${Math.round(p.y * 100) / 100}`).join(" ");
}

export interface TooltipPlacement {
  left: number;
  side: "right" | "left";
}

/**
 * Horizontal placement of a tooltip anchored at `anchorX` inside a box `boxWidth` wide: beside the
 * mark (right by default, so the hovered mark stays visible), flipped to the left when it would
 * overflow, and always clamped inside the box (never clipped at the card edge).
 */
export function tooltipPlacement(anchorX: number, tipWidth: number, boxWidth: number, gap = 12, margin = 4): TooltipPlacement {
  const maxLeft = Math.max(margin, boxWidth - tipWidth - margin);
  const clamp = (n: number) => Math.min(maxLeft, Math.max(margin, n));
  const rightLeft = anchorX + gap;
  if (rightLeft + tipWidth + margin <= boxWidth) return { left: clamp(rightLeft), side: "right" };
  return { left: clamp(anchorX - gap - tipWidth), side: "left" };
}
