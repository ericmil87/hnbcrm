import { describe, expect, it } from "vitest";
import { barRects, chartSummary, indexFromOffset, linePoints } from "./adminChart";

describe("barRects", () => {
  it("scales to the max and keeps zeros flat", () => {
    const r = barRects([0, 5, 10], 300, 80);
    expect(r[0].height).toBe(0);
    expect(r[2].height).toBeCloseTo(78);
    expect(r[1].height).toBeCloseTo(39);
    expect(r[2].y + r[2].height).toBeCloseTo(80);
  });
  it("never draws a non-zero value thinner than the minimum", () => {
    expect(barRects([1, 1000])[0].height).toBe(2);
  });
  it("handles an empty or all-zero series", () => {
    expect(barRects([])).toEqual([]);
    expect(barRects([0, 0]).every((b) => b.height === 0)).toBe(true);
  });
});

describe("linePoints", () => {
  it("puts the max near the top and zeros on the baseline", () => {
    const p = linePoints([0, 10], 100, 50);
    expect(p[1].y).toBe(5);
    expect(p[0].y).toBe(49);
    expect(p[0].x).toBe(25);
  });
});

describe("indexFromOffset", () => {
  it("maps a tap to its slot and clamps", () => {
    expect(indexFromOffset(0, 300, 30)).toBe(0);
    expect(indexFromOffset(155, 300, 30)).toBe(15);
    expect(indexFromOffset(999, 300, 30)).toBe(29);
    expect(indexFromOffset(-5, 300, 30)).toBe(0);
  });
});

describe("chartSummary", () => {
  const fmt = (n: number) => String(n);
  it("states total and peak", () => {
    const s = chartSummary("Cadastros", [{ day: "2026-03-01", value: 1 }, { day: "2026-03-02", value: 4 }], fmt);
    expect(s).toContain("total 5");
    expect(s).toContain("Maior valor: 4 em 02/03");
  });
  it("says so when there is nothing", () => {
    expect(chartSummary("X", [], fmt)).toBe("X: sem dados.");
    expect(chartSummary("X", [{ day: "2026-03-01", value: 0 }], fmt)).toContain("Nenhum valor");
  });
});
