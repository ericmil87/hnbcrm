import { describe, expect, it } from "vitest";
import { layoutWaits, medianBandIndex, niceTicks, waitBand, waitPosition, WAIT_MIN_GAP } from "./chartMath";

describe("niceTicks", () => {
  it("vai de zero até um topo que cobre o máximo", () => {
    expect(niceTicks(0)).toEqual([0, 1]);
    const ticks = niceTicks(47);
    expect(ticks[0]).toBe(0);
    expect(ticks[ticks.length - 1]).toBeGreaterThanOrEqual(47);
  });
});

describe("régua de espera", () => {
  it("o limite pertence à faixa de baixo", () => {
    expect([waitBand(5), waitBand(6), waitBand(30), waitBand(120), waitBand(121)]).toEqual([0, 1, 1, 2, 3]);
  });

  it("posição cresce com o tempo e fica dentro da largura", () => {
    const positions = [0, 3, 5, 10, 30, 60, 120, 600, 100_000].map(waitPosition);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(positions[0]).toBe(1.5);
    expect(positions[positions.length - 1]).toBe(98.5);
  });

  it("afasta pontos iguais sem trocar de faixa", () => {
    for (const minutes of [1, 30, 2000]) {
      const { dots } = layoutWaits([minutes, minutes, minutes]);
      const band = waitBand(minutes);
      for (let i = 1; i < dots.length; i++) {
        expect(dots[i].position - dots[i - 1].position).toBeGreaterThanOrEqual(WAIT_MIN_GAP - 1e-9);
      }
      for (const d of dots) {
        expect(d.position).toBeGreaterThanOrEqual(band * 25);
        expect(d.position).toBeLessThanOrEqual((band + 1) * 25);
      }
    }
  });

  it("acima de 8 na mesma faixa vira pílula", () => {
    const { dots, pills } = layoutWaits([...Array(9).fill(200), 2]);
    expect(dots).toHaveLength(1);
    expect(pills).toEqual([{ position: 87.5, count: 9, late: true }]);
  });

  it("marca atrasado só acima de 2 h", () => {
    expect(layoutWaits([120, 121]).dots.map((d) => d.late)).toEqual([false, true]);
  });
});

describe("medianBandIndex", () => {
  it("acha a faixa do meio", () => {
    expect(medianBandIndex([0, 0, 0])).toBeNull();
    expect(medianBandIndex([0, 1, 0])).toBe(1);
    expect(medianBandIndex([5, 5])).toBe(0);
    expect(medianBandIndex([1, 1, 8])).toBe(2);
  });
});
