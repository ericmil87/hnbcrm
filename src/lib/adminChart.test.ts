import { describe, expect, it } from "vitest";
import { chartSummary, dayLabel, multiSeriesSummary, weekdayIndex } from "./adminChart";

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

describe("dayLabel / weekdayIndex", () => {
  it("adds the weekday to dd/mm", () => {
    expect(dayLabel("2026-12-10")).toBe("qui, 10/12");
    expect(dayLabel("2026-12-13")).toBe("dom, 13/12");
    expect(dayLabel("2026-12-12")).toBe("sáb, 12/12");
  });
  it("survives a malformed key", () => {
    expect(weekdayIndex("xx")).toBeNull();
    expect(dayLabel("xx")).toBe("xx");
  });
});

describe("multiSeriesSummary", () => {
  const days = ["2026-12-09", "2026-12-10"];
  it("lists total and peak day per series", () => {
    const s = multiSeriesSummary("Crescimento", days, [{ label: "Usuários", values: [1, 4] }, { label: "Canais", values: [0, 0] }], String);
    expect(s).toBe("Crescimento: 2 dias. Usuários: total 5, maior valor 4 em 10/12. Canais: total 0, nenhum valor.");
  });
  it("says so when there is no data", () => {
    expect(multiSeriesSummary("X", [], [], String)).toBe("X: sem dados.");
  });
});
