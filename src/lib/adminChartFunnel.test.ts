import { describe, expect, it } from "vitest";
import { formatPct, funnelRows, funnelSummary, pct } from "./adminChartFunnel";

const steps = (...v: number[]) => v.map((value, i) => ({ key: `s${i}`, label: `Etapa ${i}`, value }));

describe("pct", () => {
  it("rounds to one decimal and never divides by zero", () => {
    expect(pct(1, 3)).toBe(33.3);
    expect(pct(5, 0)).toBeNull();
    expect(pct(5, NaN)).toBeNull();
  });
});

describe("formatPct", () => {
  it("uses a comma and drops a useless decimal", () => {
    expect(formatPct(33.3)).toBe("33,3%");
    expect(formatPct(50)).toBe("50%");
    expect(formatPct(null)).toBe("—");
  });
});

describe("funnelRows", () => {
  it("computes conversion from the previous and from the first step", () => {
    const r = funnelRows(steps(100, 60, 30));
    expect(r[0].fromPrev).toBeNull();
    expect(r[1]).toMatchObject({ fromPrev: 60, fromFirst: 60, widthPct: 60 });
    expect(r[2]).toMatchObject({ fromPrev: 50, fromFirst: 30 });
  });
  it("reads fine with zeros (no Infinity, no NaN)", () => {
    const r = funnelRows(steps(0, 0, 0));
    expect(r.every((x) => x.widthPct === 0)).toBe(true);
    expect(r.every((x) => x.fromPrev === null && x.fromFirst === null)).toBe(true);
    const r2 = funnelRows(steps(10, 0, 4));
    expect(r2[1].fromPrev).toBe(0);
    expect(r2[2].fromPrev).toBeNull(); // previous is 0
    expect(r2[2].fromFirst).toBe(40);
  });
  it("keeps bars inside 0..100 when a step is larger than the previous", () => {
    const r = funnelRows(steps(10, 25));
    expect(r[1].widthPct).toBe(100);
    expect(r[0].widthPct).toBe(40);
    expect(r[1].fromPrev).toBe(250);
  });
  it("sanitizes negative and non-finite values", () => {
    const r = funnelRows(steps(-5, NaN, 3));
    expect(r.map((x) => x.value)).toEqual([0, 0, 3]);
    expect(r.every((x) => x.widthPct >= 0 && x.widthPct <= 100)).toBe(true);
  });
  it("handles no steps", () => {
    expect(funnelRows([])).toEqual([]);
    expect(funnelSummary([], String)).toBe("Funil sem dados.");
  });
  it("summarizes for screen readers", () => {
    expect(funnelSummary(funnelRows(steps(100, 60)), String)).toBe("Etapa 0: 100; Etapa 1: 60 (60% da etapa anterior)");
  });
});
