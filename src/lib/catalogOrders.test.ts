import { describe, expect, test } from "vitest";
import {
  conversionPercent,
  FILTER_OF,
  FILTER_PARAMS,
  filterParam,
  periodParam,
  periodRange,
  separationPrintHtml,
} from "./catalogOrders";

const TZ = "America/Sao_Paulo";
// 02/12/2026 12:00 em São Paulo (UTC-3).
const NOW = Date.UTC(2026, 11, 2, 15, 0);

describe("períodos no fuso da organização", () => {
  test("hoje, 7 dias, este mês e mês passado", () => {
    expect(periodRange("hoje", NOW, TZ)).toEqual({ from: Date.UTC(2026, 11, 2, 3), to: Date.UTC(2026, 11, 3, 3) });
    expect(periodRange("7dias", NOW, TZ)).toEqual({ from: Date.UTC(2026, 10, 26, 3), to: Date.UTC(2026, 11, 3, 3) });
    expect(periodRange("mes", NOW, TZ)).toEqual({ from: Date.UTC(2026, 11, 1, 3), to: Date.UTC(2026, 11, 3, 3) });
    expect(periodRange("mes-passado", NOW, TZ)).toEqual({ from: Date.UTC(2026, 10, 1, 3), to: Date.UTC(2026, 11, 1, 3) });
  });

  test("mês passado em janeiro cai em dezembro do ano anterior", () => {
    const jan = Date.UTC(2027, 0, 10, 15);
    expect(periodRange("mes-passado", jan, TZ)).toEqual({ from: Date.UTC(2026, 11, 1, 3), to: Date.UTC(2027, 0, 1, 3) });
  });
});

describe("URL e rótulos", () => {
  test("codecs com padrão fora da URL; todo filtro tem nome interno", () => {
    expect(periodParam.parse(null)).toBe("mes");
    expect(periodParam.parse("hoje")).toBe("hoje");
    expect(periodParam.serialize("mes")).toBeNull();
    expect(filterParam.parse("xyz")).toBe("todos");
    expect(filterParam.serialize("vendidos")).toBe("vendidos");
    expect(FILTER_PARAMS.map((f) => FILTER_OF[f])).toEqual(["all", "sold", "with_team", "building", "abandoned", "discarded"]);
  });

  test("conversão", () => {
    expect(conversionPercent(0, 0)).toBeNull();
    expect(conversionPercent(3, 1)).toBe(33);
  });
});

describe("impressão da separação", () => {
  test("escapa o texto do cadastro e soma as unidades", () => {
    const html = separationPrintHtml({
      code: "ABC123",
      customer: "Maria <b>",
      dateLabel: "02/12/2026",
      delivery: false,
      items: [{ code: "P1", name: "Perfume & Cia", variant: "100ml", quantity: 2 }],
    });
    expect(html).toContain("Pedido ABC123 - Maria &lt;b&gt;");
    expect(html).toContain("Perfume &amp; Cia <small>(100ml)</small>");
    expect(html).toContain("2 unidades");
    expect(html).not.toContain("<b>");
  });
});
