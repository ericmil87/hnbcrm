import { describe, expect, it } from "vitest";
import {
  localDayHour,
  mergeDims,
  regroupHoursToLocal,
  safeMetricsTimezone,
  totalsByLocalDay,
  utcDaysForLocalRange,
} from "./metricsRead";

const hours = (entries: Record<number, number>): number[] => {
  const out = new Array<number>(24).fill(0);
  for (const [h, n] of Object.entries(entries)) out[Number(h)] = n;
  return out;
};

describe("localDayHour", () => {
  const at = Date.parse("2026-12-10T01:30:00Z");
  it("São Paulo e Fortaleza (UTC-3) ainda estão no dia anterior às 22h", () => {
    expect(localDayHour(at, "America/Sao_Paulo")).toEqual({ day: "2026-12-09", hour: 22 });
    expect(localDayHour(at, "America/Fortaleza")).toEqual({ day: "2026-12-09", hour: 22 });
  });
  it("UTC não desloca", () => {
    expect(localDayHour(at, "UTC")).toEqual({ day: "2026-12-10", hour: 1 });
  });
  it("meia-noite local é hora 0 (nunca 24)", () => {
    expect(localDayHour(Date.parse("2026-12-10T03:00:00Z"), "America/Sao_Paulo")).toEqual({ day: "2026-12-10", hour: 0 });
  });
});

describe("regroupHoursToLocal", () => {
  // Dia UTC 10/12: 2 eventos à 01h UTC (22h do dia 9 no Brasil), 5 às 15h UTC (12h do dia 10).
  const rows = [{ day: "2026-12-10", hours: hours({ 1: 2, 15: 5 }) }];

  for (const tz of ["America/Sao_Paulo", "America/Fortaleza"]) {
    it(`${tz}: as horas 0 a 2 UTC voltam para o dia local anterior`, () => {
      const local = regroupHoursToLocal(rows, tz);
      expect(Object.keys(local).sort()).toEqual(["2026-12-09", "2026-12-10"]);
      expect(local["2026-12-09"][22]).toBe(2);
      expect(local["2026-12-10"][12]).toBe(5);
      expect(totalsByLocalDay(rows, tz)).toEqual({ "2026-12-09": 2, "2026-12-10": 5 });
    });
  }

  it("UTC: o dia e as horas ficam como gravados", () => {
    const local = regroupHoursToLocal(rows, "UTC");
    expect(Object.keys(local)).toEqual(["2026-12-10"]);
    expect(local["2026-12-10"][1]).toBe(2);
    expect(local["2026-12-10"][15]).toBe(5);
  });

  it("o dia local de hoje soma dois dias UTC (o fim do dia local está no dia UTC seguinte)", () => {
    const twoDays = [
      { day: "2026-12-10", hours: hours({ 4: 1, 23: 3 }) }, // 01h e 20h do dia 10 local
      { day: "2026-12-11", hours: hours({ 2: 4, 3: 7 }) }, // 23h do dia 10 e 00h do dia 11 local
    ];
    expect(totalsByLocalDay(twoDays, "America/Sao_Paulo")).toEqual({ "2026-12-10": 8, "2026-12-11": 7 });
    expect(totalsByLocalDay(twoDays, "UTC")).toEqual({ "2026-12-10": 4, "2026-12-11": 11 });
  });

  it("nada se perde no reagrupamento, em nenhum fuso", () => {
    const full = [
      { day: "2026-03-07", hours: new Array<number>(24).fill(1) },
      { day: "2026-03-08", hours: new Array<number>(24).fill(2) },
    ];
    for (const tz of ["America/Sao_Paulo", "America/Fortaleza", "UTC", "America/New_York", "Asia/Kolkata"]) {
      const sum = Object.values(totalsByLocalDay(full, tz)).reduce((a, b) => a + b, 0);
      expect(sum, tz).toBe(72);
    }
  });

  it("fuso inválido cai em UTC e linha com dia inválido é ignorada", () => {
    expect(safeMetricsTimezone("Marte/Olimpo")).toBe("UTC");
    expect(safeMetricsTimezone(undefined)).toBe("UTC");
    expect(regroupHoursToLocal([{ day: "nada", hours: hours({ 1: 1 }) }], "Marte/Olimpo")).toEqual({});
  });
});

describe("utcDaysForLocalRange", () => {
  it("um dia local no Brasil precisa do próprio dia UTC e do seguinte", () => {
    expect(utcDaysForLocalRange("2026-12-10", "2026-12-10", "America/Sao_Paulo")).toEqual(["2026-12-10", "2026-12-11"]);
    expect(utcDaysForLocalRange("2026-12-10", "2026-12-10", "America/Fortaleza")).toEqual(["2026-12-10", "2026-12-11"]);
  });
  it("em UTC é o próprio dia", () => {
    expect(utcDaysForLocalRange("2026-12-10", "2026-12-10", "UTC")).toEqual(["2026-12-10"]);
  });
  it("faixa de dias: do primeiro dia UTC ao dia seguinte ao último", () => {
    expect(utcDaysForLocalRange("2026-12-08", "2026-12-10", "America/Sao_Paulo")).toEqual([
      "2026-12-08",
      "2026-12-09",
      "2026-12-10",
      "2026-12-11",
    ]);
  });
  it("fuso à frente do UTC precisa do dia UTC anterior", () => {
    expect(utcDaysForLocalRange("2026-12-10", "2026-12-10", "Asia/Tokyo")).toEqual(["2026-12-09", "2026-12-10"]);
  });
  it("faixa invertida devolve vazio", () => {
    expect(utcDaysForLocalRange("2026-12-10", "2026-12-08", "UTC")).toEqual([]);
  });
});

describe("mergeDims", () => {
  it("soma as dimensões por dia, em ordem de dia", () => {
    const merged = mergeDims([
      { day: "2026-12-10", hours: hours({ 3: 1 }) },
      { day: "2026-12-09", hours: hours({ 5: 2 }) },
      { day: "2026-12-10", hours: hours({ 3: 4, 6: 1 }) },
    ]);
    expect(merged.map((r) => r.day)).toEqual(["2026-12-09", "2026-12-10"]);
    expect(merged[1].hours[3]).toBe(5);
    expect(merged[1].hours[6]).toBe(1);
  });
});
