import { describe, expect, it } from "vitest";
import {
  daysOfRange,
  isDayKey,
  isPartialDay,
  periodDays,
  periodProblem,
  periodWrites,
  previousRange,
  readPeriod,
  resolveChoice,
} from "./reportPeriod";
import { writeParams } from "./searchParamState";

const today = "2026-12-27";

describe("período de Relatórios", () => {
  it("resolve cada escolha em dias da conta", () => {
    expect(resolveChoice({ preset: "today" }, today)).toEqual({ from: today, to: today });
    expect(resolveChoice({ preset: "7" }, today)).toEqual({ from: "2026-12-21", to: today });
    expect(resolveChoice({ preset: "30" }, today)).toEqual({ from: "2026-11-28", to: today });
    expect(resolveChoice({ preset: "month" }, today)).toEqual({ from: "2026-12-01", to: today });
    const range = { from: "2026-10-01", to: "2026-10-10" };
    expect(resolveChoice({ preset: "custom", range }, today)).toEqual(range);
  });

  it("intervalo que não serve volta para 30 dias, sem pedir ao servidor um período recusado", () => {
    expect(resolveChoice({ preset: "custom", range: { from: "2026-01-01", to: today } }, today)).toEqual({ from: "2026-11-28", to: today });
  });

  it("o período anterior tem o mesmo tamanho e termina na véspera", () => {
    expect(previousRange({ from: "2026-11-28", to: today })).toEqual({ from: "2026-10-29", to: "2026-11-27" });
    expect(previousRange({ from: today, to: today })).toEqual({ from: "2026-12-26", to: "2026-12-26" });
  });

  it("diz por que o intervalo não serve", () => {
    expect(periodProblem("", today, today)).toBe("incomplete");
    expect(periodProblem("2026-12-10", "2026-12-01", today)).toBe("inverted");
    expect(periodProblem("2026-12-10", "2026-12-28", today)).toBe("future");
    expect(periodProblem("2026-09-27", today, today)).toBeNull();
    expect(periodProblem("2026-09-26", today, today)).toBe("too_long");
  });

  it("conta dias por calendário, inclusive na virada do ano", () => {
    expect(periodDays({ from: "2026-12-31", to: "2027-01-01" })).toBe(2);
    expect(daysOfRange({ from: "2026-02-27", to: "2026-03-01" })).toEqual(["2026-02-27", "2026-02-28", "2026-03-01"]);
    expect(isDayKey("2026-02-31")).toBe(false);
  });

  it("só o dia de hoje é parcial", () => {
    expect(isPartialDay({ from: today, to: today }, today)).toBe(true);
    expect(isPartialDay({ from: "2026-12-26", to: "2026-12-26" }, today)).toBe(false);
  });

  it("vai e volta pela URL; o padrão não é escrito", () => {
    const roundTrip = (choice: Parameters<typeof periodWrites>[0]) =>
      readPeriod(writeParams(new URLSearchParams("periodo=hoje&de=x"), periodWrites(choice)));
    expect(roundTrip({ preset: "month" })).toEqual({ preset: "month" });
    const custom = { preset: "custom" as const, range: { from: "2026-10-01", to: "2026-10-10" } };
    expect(roundTrip(custom)).toEqual(custom);
    expect(writeParams(new URLSearchParams("periodo=hoje"), periodWrites({ preset: "30" })).toString()).toBe("");
    expect(readPeriod(new URLSearchParams("periodo=intervalo&de=ontem"))).toEqual({ preset: "30" });
  });
});
