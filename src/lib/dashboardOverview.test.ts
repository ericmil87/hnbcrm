import { describe, expect, it } from "vitest";
import {
  PIPELINE_REFRESH_MS,
  formatCappedCount,
  statCardStacked,
  statGridClass,
  statLastCardClass,
  localDayBounds,
  pipelineTotals,
  shouldRefreshSnapshot,
  sourceLabel,
} from "./dashboardOverview";

describe("shouldRefreshSnapshot", () => {
  it("pede ao abrir e depois do intervalo, só com a aba visível", () => {
    expect(shouldRefreshSnapshot(null, 1000, true)).toBe(true);
    expect(shouldRefreshSnapshot(null, 1000, false)).toBe(false);
    expect(shouldRefreshSnapshot(0, PIPELINE_REFRESH_MS - 1, true)).toBe(false);
    expect(shouldRefreshSnapshot(0, PIPELINE_REFRESH_MS, true)).toBe(true);
    expect(shouldRefreshSnapshot(0, PIPELINE_REFRESH_MS * 3, false)).toBe(false);
  });
});

describe("pipelineTotals / formatCappedCount", () => {
  it("soma funis e marca teto se algum bateu", () => {
    const t = pipelineTotals([
      { openLeads: 10, openValue: 100, capped: false },
      { openLeads: 480, openValue: 50, capped: true },
    ]);
    expect(t).toEqual({ openLeads: 490, openValue: 150, capped: true });
    expect(formatCappedCount(t.openLeads, t.capped)).toBe("490+");
    expect(formatCappedCount(1234, false)).toBe("1.234");
    expect(formatCappedCount(0, true)).toBe("0");
    expect(pipelineTotals([])).toEqual({ openLeads: 0, openValue: 0, capped: false });
  });
});

describe("localDayBounds", () => {
  it("devolve o dia local inteiro", () => {
    const now = new Date(2026, 11, 10, 15, 30).getTime();
    const { dayStart, dayEnd } = localDayBounds(now);
    expect(new Date(dayStart).getHours()).toBe(0);
    expect(new Date(dayEnd).getHours()).toBe(23);
    expect(dayEnd - dayStart).toBeGreaterThan(22 * 3_600_000);
    expect(dayStart <= now && now <= dayEnd).toBe(true);
  });
});

describe("sourceLabel", () => {
  it("traduz só na tela os nomes fixos em inglês da resposta da API", () => {
    expect(sourceLabel("No Source")).toBe("Sem origem");
    expect(sourceLabel("Unknown")).toBe("Origem desconhecida");
    expect(sourceLabel("Instagram")).toBe("Instagram");
  });
});

describe("statGridClass", () => {
  it("escolhe as colunas por quantidade de cartões", () => {
    expect(statGridClass(3)).toBe("grid-cols-1 sm:grid-cols-3");
    expect(statGridClass(4)).toBe("grid-cols-2 md:grid-cols-4");
    expect(statGridClass(5)).toContain("xl:grid-cols-5");
  });
});

describe("statLastCardClass", () => {
  it("só com 5 cartões o último ocupa 2 colunas (celular e md) e volta a 1 no xl", () => {
    expect(statLastCardClass(5)).toBe("col-span-2 xl:col-span-1");
    expect(statLastCardClass(4)).toBeUndefined();
  });
});

describe("statCardStacked", () => {
  it("3 cartões (1 coluna no celular): nunca empilha", () => {
    expect(statCardStacked(3, false)).toBe(false);
    expect(statCardStacked(3, true)).toBe(false);
  });
  it("4 cartões (2x2): todos empilham, inclusive o último", () => {
    expect(statCardStacked(4, false)).toBe(true);
    expect(statCardStacked(4, true)).toBe(true);
  });
  it("5 cartões: empilham os de 2 colunas; o último ocupa a linha toda e fica lado a lado", () => {
    expect(statCardStacked(5, false)).toBe(true);
    expect(statCardStacked(5, true)).toBe(false);
  });
});
