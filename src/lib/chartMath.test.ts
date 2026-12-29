import { describe, expect, it } from "vitest";
import { layoutWaits, medianBandIndex, niceTicks, waitBand, waitPosition, WAIT_MIN_GAP } from "./chartMath";

describe("niceTicks", () => {
  it("vai de zero até um topo que cobre o máximo", () => {
    expect(niceTicks(0)).toEqual([0, 1]);
    const ticks = niceTicks(47);
    expect(ticks[0]).toBe(0);
    expect(ticks[ticks.length - 1]).toBeGreaterThanOrEqual(47);
  });

  it("não entra em laço com valor não finito", () => {
    expect(niceTicks(Infinity)).toEqual([0, 1]);
    expect(niceTicks(Number.NaN)).toEqual([0, 1]);
  });

  it("passo inteiro só quando pedido", () => {
    expect(niceTicks(2)).toEqual([0, 0.5, 1, 1.5, 2]);
    expect(niceTicks(2, 4, { integer: true })).toEqual([0, 1, 2]);
    expect(niceTicks(10, 4, { integer: true }).every(Number.isInteger)).toBe(true);
  });
});

describe("régua de espera", () => {
  it("o limite exato já é da faixa de cima, como no servidor", () => {
    expect([4.999, 5, 29.999, 30, 119.999, 120].map(waitBand)).toEqual([0, 1, 1, 2, 2, 3]);
  });

  it("posição cresce com o tempo e fica dentro da largura", () => {
    const positions = [0, 3, 5, 10, 30, 60, 120, 600, 100_000].map(waitPosition);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(positions[0]).toBe(1.5);
    expect(positions[positions.length - 1]).toBe(98.5);
  });

  it("afasta pontos iguais sem trocar de faixa nem sair da régua, até 8 por faixa", () => {
    // Um caso perto do começo, do meio e do fim de cada faixa.
    for (const minutes of [0, 1, 5, 6, 30, 31, 120, 121, 2000]) {
      for (const n of [3, 8]) {
        const { dots, pills } = layoutWaits(Array(n).fill(minutes));
        const band = waitBand(minutes);
        const gap = Math.min(WAIT_MIN_GAP, 22 / (n - 1));
        expect(pills).toHaveLength(0);
        expect(dots).toHaveLength(n);
        for (let i = 1; i < dots.length; i++) {
          expect(dots[i].position - dots[i - 1].position).toBeGreaterThanOrEqual(gap - 1e-9);
        }
        for (const d of dots) {
          expect(d.position).toBeGreaterThanOrEqual(band * 25 - 1e-9);
          expect(d.position).toBeLessThanOrEqual((band + 1) * 25);
          expect(d.position).toBeLessThanOrEqual(100);
        }
      }
    }
  });

  it("acima de 8 na mesma faixa vira pílula", () => {
    const { dots, pills } = layoutWaits([...Array(9).fill(200), 2]);
    expect(dots).toHaveLength(1);
    expect(pills).toEqual([{ position: 87.5, count: 9, late: true }]);
  });

  it("marca atrasado a partir de 2 h", () => {
    expect(layoutWaits([119.999, 120]).dots.map((d) => d.late)).toEqual([false, true]);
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
