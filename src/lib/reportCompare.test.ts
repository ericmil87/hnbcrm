import { describe, expect, it } from "vitest";
import { beforeText, measurementOf, sameCurrency, samePointInPrevious } from "./reportCompare";

const PERIOD = { from: "2026-11-28", to: "2026-12-27" };

describe("samePointInPrevious", () => {
  it("volta tantos dias quantos o período tem", () => {
    const now = Date.parse("2026-12-27T17:02:00.000Z");
    expect(new Date(samePointInPrevious(PERIOD, now, "America/Sao_Paulo")).toISOString()).toBe("2026-11-27T17:02:00.000Z");
  });

  it("conta dias locais quando o relógio muda no meio", () => {
    // Nova York adianta o relógio em 8/3/2026: a hora local continua a mesma.
    const now = Date.parse("2026-03-10T16:00:00.000Z");
    const range = { from: "2026-03-09", to: "2026-03-10" };
    expect(new Date(samePointInPrevious(range, now, "America/New_York")).toISOString()).toBe("2026-03-08T17:00:00.000Z");
  });
});

describe("measurementOf", () => {
  it("campo ausente mantém o de sempre", () => {
    expect(measurementOf({ measured: true }, PERIOD, true)).toEqual({ previousMeasured: true, known: false });
    expect(measurementOf(undefined, PERIOD, true).previousMeasured).toBe(true);
  });

  it("coleta desligada e nunca medida são coisas diferentes", () => {
    expect(measurementOf({ measured: false, measuredSince: null }, PERIOD, true).gap).toBe("not_measured");
    expect(measurementOf({ measured: true, measuredSince: null }, PERIOD, true)).toEqual({ gap: "not_yet", previousMeasured: false, known: true });
  });

  it("medido desde o período anterior: não compara, e só diz a data a quem compararia", () => {
    const data = { measured: true, measuredSince: "2026-11-10" };
    expect(measurementOf(data, PERIOD, true)).toEqual({ measuredSince: "2026-11-10", previousMeasured: false, known: true });
    expect(measurementOf(data, PERIOD, false).measuredSince).toBeUndefined();
  });

  it("medido desde antes de tudo compara sem aviso", () => {
    expect(measurementOf({ measured: true, measuredSince: "2026-10-29" }, PERIOD, true)).toEqual({ previousMeasured: true, known: true });
  });

  it("medição que começou depois do período é falta de medida, com a data", () => {
    expect(measurementOf({ measured: true, measuredSince: "2026-12-28" }, PERIOD, true)).toMatchObject({ gap: "not_yet", measuredSince: "2026-12-28" });
  });
});

it("moeda: só compara a mesma, e única, nos dois períodos", () => {
  const brl = { currency: "BRL", total: 10 };
  const usd = { currency: "USD", total: 10 };
  expect(sameCurrency([brl], [brl], "BRL")).toBe(true);
  expect(sameCurrency([brl], [], "BRL")).toBe(true);
  expect(sameCurrency([brl], [usd], "BRL")).toBe(false);
  expect(sameCurrency([brl], [brl, usd], "BRL")).toBe(false);
  expect(sameCurrency([brl, usd], [brl], "BRL")).toBe(false);
});

it("o texto diz o que o número de antes conta", () => {
  expect(beforeText("164", "closed", false)).toBe("antes, 164");
  expect(beforeText("164", "same_point", false)).toBe("antes, no mesmo ponto: 164");
  expect(beforeText("164", "whole", false)).toBe("período anterior completo: 164");
  expect(beforeText("9", "same_point", true)).toBe("ontem, até esta hora: 9");
  expect(beforeText("9", "whole", true)).toBe("ontem, o dia todo: 9");
});
