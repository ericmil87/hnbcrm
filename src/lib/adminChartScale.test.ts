import { describe, expect, it } from "vitest";
import { columnGeometry, niceTicks, plotLine, roundedTopBarPath, tooltipPlacement, xLabelIndices, yAxisWidth } from "./adminChartScale";

describe("niceTicks", () => {
  it("rounds the top up to a nice number with 3 ticks", () => {
    expect(niceTicks(8)).toEqual({ ticks: [0, 5, 10], max: 10 });
    expect(niceTicks(10)).toEqual({ ticks: [0, 5, 10], max: 10 });
    expect(niceTicks(47)).toEqual({ ticks: [0, 25, 50], max: 50 });
    expect(niceTicks(9900).ticks).toEqual([0, 5000, 10000]);
  });
  it("never gives a fractional step for counts", () => {
    expect(niceTicks(1)).toEqual({ ticks: [0, 1], max: 1 });
    expect(niceTicks(3).ticks.every(Number.isInteger)).toBe(true);
    expect(niceTicks(0.4).ticks.every(Number.isInteger)).toBe(true);
  });
  it("allows fractions when asked", () => {
    expect(niceTicks(0.4, 3, false).ticks).toEqual([0, 0.2, 0.4]);
  });
  it("handles zero, negative and non-finite data", () => {
    for (const v of [0, -3, NaN, Infinity]) expect(niceTicks(v)).toEqual({ ticks: [0, 1], max: 1 });
  });
  it("always covers the max", () => {
    for (const v of [1, 2, 3, 7, 13, 99, 101, 1234, 56789]) expect(niceTicks(v).max).toBeGreaterThanOrEqual(v);
  });
});

describe("xLabelIndices", () => {
  it("shows every day when they fit", () => {
    expect(xLabelIndices(5, 7)).toEqual([0, 1, 2, 3, 4]);
  });
  it("keeps first and last and spaces the rest", () => {
    const idx = xLabelIndices(30, 5);
    expect(idx[0]).toBe(0);
    expect(idx[idx.length - 1]).toBe(29);
    expect(idx.length).toBeLessThanOrEqual(5);
  });
  it("drops a label that would touch the last one", () => {
    const idx = xLabelIndices(31, 6);
    expect(idx[idx.length - 1]).toBe(30);
    const gaps = idx.slice(1).map((v, i) => v - idx[i]);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(Math.floor(Math.max(...gaps) * 0.5));
  });
  it("handles tiny inputs", () => {
    expect(xLabelIndices(0, 5)).toEqual([]);
    expect(xLabelIndices(1, 5)).toEqual([0]);
    expect(xLabelIndices(9, 1)).toEqual([8]);
  });
});

describe("yAxisWidth", () => {
  it("grows with the widest label", () => {
    expect(yAxisWidth(["0", "R$ 1.000,00"])).toBeGreaterThan(yAxisWidth(["0", "5"]));
    expect(yAxisWidth([])).toBe(8);
  });
});

describe("columnGeometry", () => {
  const box = { x: 40, y: 10, width: 300, height: 100 };
  it("anchors bars on the baseline and scales to yMax", () => {
    const g = columnGeometry([0, 5, 10], box, 10);
    expect(g[0].barHeight).toBe(0);
    expect(g[2].barHeight).toBe(100);
    expect(g[1].barHeight).toBe(50);
    expect(g[2].barY + g[2].barHeight).toBe(110);
  });
  it("lays slots across the box and centers the bar", () => {
    const g = columnGeometry([1, 1, 1], box, 1);
    expect(g[0].slotX).toBe(40);
    expect(g[2].slotX + g[2].slotWidth).toBeCloseTo(340);
    expect(g[1].barX + g[1].barWidth / 2).toBeCloseTo(g[1].cx);
  });
  it("caps wide bars and keeps dense ones visible", () => {
    expect(columnGeometry([1, 1], box, 1)[0].barWidth).toBe(28);
    expect(columnGeometry(new Array(90).fill(1), box, 1)[0].barWidth).toBeGreaterThanOrEqual(1);
  });
  it("keeps a lone small value visible and ignores negatives", () => {
    const g = columnGeometry([1, 1000, -4, NaN], box, 1000);
    expect(g[0].barHeight).toBe(2);
    expect(g[2].barHeight).toBe(0);
    expect(g[3].barHeight).toBe(0);
  });
  it("handles empty and yMax 0", () => {
    expect(columnGeometry([], box, 1)).toEqual([]);
    expect(columnGeometry([3], box, 0)[0].barHeight).toBe(0);
  });
});

describe("roundedTopBarPath", () => {
  it("is empty for a flat bar", () => {
    expect(roundedTopBarPath(0, 10, 8, 0)).toBe("");
  });
  it("starts and ends on the baseline with square bottom corners", () => {
    const d = roundedTopBarPath(10, 20, 8, 30);
    expect(d.startsWith("M10,50")).toBe(true);
    expect(d).toContain("L18,50Z");
  });
  it("clamps the radius to a short bar", () => {
    expect(roundedTopBarPath(0, 8, 8, 2, 3)).toContain("Q0,8 2,8");
  });
});

describe("plotLine", () => {
  it("puts the max on top and zero on the baseline", () => {
    const p = plotLine([0, 10], { x: 0, y: 0, width: 100, height: 50 }, 10);
    expect(p[0]).toEqual({ x: 25, y: 50 });
    expect(p[1]).toEqual({ x: 75, y: 0 });
  });
});

describe("tooltipPlacement", () => {
  it("sits to the right of the mark when it fits", () => {
    expect(tooltipPlacement(50, 100, 400)).toEqual({ left: 62, side: "right" });
  });
  it("flips to the left near the right edge", () => {
    const p = tooltipPlacement(380, 100, 400);
    expect(p.side).toBe("left");
    expect(p.left).toBe(268);
  });
  it("never leaves the box, even when the tooltip is wider than the room", () => {
    const p = tooltipPlacement(10, 300, 320);
    expect(p.left).toBeGreaterThanOrEqual(4);
    expect(p.left + 300).toBeLessThanOrEqual(320 - 4 + 0.001);
    const q = tooltipPlacement(-20, 100, 360);
    expect(q.left).toBeGreaterThanOrEqual(4);
  });
});
