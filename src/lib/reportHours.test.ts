import { describe, expect, it } from "vitest";
import { heatLevel, offHoursCount, peakCell, weekHours } from "./reportHours";

const at = (hours: Record<number, number>) => Array.from({ length: 24 }, (_, h) => hours[h] ?? 0);
// 2026-12-21 é segunda; 2026-12-26, sábado.
const byDay = { "2026-12-21": at({ 7: 1, 8: 5, 17: 2, 18: 3 }), "2026-12-26": at({ 10: 4 }), "2026-12-28": at({ 8: 5 }) };

describe("horas da semana", () => {
  it("soma por dia da semana e acha o pico", () => {
    const week = weekHours(byDay);
    expect(week[1][8]).toBe(10);
    expect(week[6][10]).toBe(4);
    expect(peakCell(week)).toEqual({ weekday: 1, hour: 8, count: 10 });
    expect(peakCell(weekHours({}))).toBeNull();
  });

  it("fora do horário: fim de semana inteiro, antes das 8h e a partir das 18h", () => {
    expect(offHoursCount(byDay, { weekdays: [1, 2, 3, 4, 5], startHour: 8, endHour: 18 })).toEqual({ off: 8, total: 20 });
  });

  it("cinco tons, e qualquer mensagem já sai do zero", () => {
    expect([0, 1, 25, 26, 100].map((n) => heatLevel(n, 100))).toEqual([0, 1, 1, 2, 4]);
  });
});
