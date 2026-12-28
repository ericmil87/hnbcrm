import { describe, expect, it } from "vitest";
import { describeDelta, mainCurrency, moneyTotalsText, percentText, ratioText, totalIn } from "./reportNumbers";

const plain = (text: string) => text.replace(/\u00a0/g, " ");

describe("números de Relatórios", () => {
  it("porcentagem só com base de 20 ou mais", () => {
    expect(ratioText(4, 6)).toBe("4 de 6");
    expect(ratioText(4, 19)).toBe("4 de 19");
    expect(plain(ratioText(5, 20))).toBe("5 de 20 (25%)");
    expect(percentText(0, 0)).toBeNull();
  });

  it("nunca passa de 100% e não arredonda para 0% nem 100% quando há exceção", () => {
    expect(percentText(30, 20)).toBe("100%");
    expect(percentText(1, 1000)).toBe("menos de 1%");
    expect(percentText(999, 1000)).toBe("mais de 99%");
    expect(percentText(0, 1000)).toBe("0%");
  });

  it("variação: percentual com base, diferença sem base, quase igual e igual", () => {
    expect(describeDelta(186, 164)).toEqual({ direction: "up", text: "13%" });
    expect(describeDelta(3, 5)).toEqual({ direction: "down", text: "2 a menos" });
    expect(describeDelta(3, 0)).toEqual({ direction: "up", text: "3 a mais" });
    expect(describeDelta(102, 100)).toEqual({ direction: "flat", text: "quase igual" });
    expect(describeDelta(7, 7)).toEqual({ direction: "flat", text: "igual" });
  });

  it("a base da variação de valor é o número de vendas, não o dinheiro", () => {
    expect(describeDelta(9000, 3000, { base: 4, format: (n) => `R$ ${n}` }).text).toBe("R$ 6000 a mais");
  });

  it("moedas não são somadas", () => {
    const values = [
      { currency: "USD", total: 900 },
      { currency: "BRL", total: 18_400 },
    ];
    expect(plain(moneyTotalsText(values, "BRL"))).toBe("R$ 18,4 mil e US$ 900");
    expect(totalIn(values, "USD")).toBe(900);
    expect(totalIn(values, "EUR")).toBe(0);
    expect(mainCurrency(values, "BRL")).toBe("BRL");
    expect(mainCurrency([{ currency: "USD", total: 900 }], "BRL")).toBe("USD");
    expect(mainCurrency([], "BRL")).toBe("BRL");
  });
});
