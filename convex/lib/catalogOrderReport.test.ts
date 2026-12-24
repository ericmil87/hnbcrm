/** Pedidos como relatório: situação mostrada, faixas de busca, resumo e separação. */
import { describe, expect, test } from "vitest";
import { ORDER_IDLE_MS } from "./catalogOrderStore";
import {
  countByStatus,
  displayStatus,
  isFinishable,
  isPickable,
  pickedKeys,
  rangeFor,
  separationText,
  shortOrderCode,
  summarizeSales,
  validPeriod,
  type ReportOrder,
} from "./catalogOrderReport";

const NOW = Date.UTC(2026, 11, 2, 15, 0);
const DAY = 24 * 60 * 60 * 1000;

describe("situação mostrada", () => {
  test("os cinco casos, com o limite de 24 h do aberto", () => {
    expect(displayStatus({ status: "closed", updatedAt: 0 }, NOW)).toBe("sold");
    expect(displayStatus({ status: "discarded", updatedAt: 0 }, NOW)).toBe("discarded");
    // Com a equipe nunca vira abandonado: está esperando uma pessoa.
    expect(displayStatus({ status: "sent", updatedAt: NOW - 10 * DAY }, NOW)).toBe("with_team");
    expect(displayStatus({ status: "open", updatedAt: NOW - ORDER_IDLE_MS + 1 }, NOW)).toBe("building");
    expect(displayStatus({ status: "open", updatedAt: NOW - ORDER_IDLE_MS }, NOW)).toBe("abandoned");
  });

  test("o que a equipe ainda pode fazer", () => {
    expect(["sold", "with_team", "building", "abandoned", "discarded"].map((s) => isFinishable(s as never))).toEqual([
      false, true, true, true, false,
    ]);
    expect(["sold", "with_team", "building", "abandoned", "discarded"].map((s) => isPickable(s as never))).toEqual([
      true, true, false, false, false,
    ]);
  });
});

describe("faixas de busca", () => {
  const period = { from: NOW - 7 * DAY, to: NOW + 1 };

  test("todos = pela criação; cada situação = pela última alteração", () => {
    expect(rangeFor("all", period, NOW)).toEqual({ kind: "created", gte: period.from, lt: period.to });
    expect(rangeFor("sold", period, NOW)).toEqual({ kind: "status", status: "closed", gte: period.from, lt: period.to });
    expect(rangeFor("with_team", period, NOW)).toMatchObject({ status: "sent" });
    expect(rangeFor("discarded", period, NOW)).toMatchObject({ status: "discarded" });
  });

  test("em montagem e abandonado dividem o aberto pelas 24 h", () => {
    const idle = NOW - ORDER_IDLE_MS;
    expect(rangeFor("building", period, NOW)).toEqual({ kind: "status", status: "open", gte: idle, lt: period.to });
    expect(rangeFor("abandoned", period, NOW)).toEqual({ kind: "status", status: "open", gte: period.from, lt: idle });
    // Período só de hoje: nada pode estar abandonado nele.
    expect(rangeFor("abandoned", { from: NOW - 60_000, to: NOW + 1 }, NOW)).toBeNull();
    // Período que terminou antes das últimas 24 h: nada pode estar em montagem.
    expect(rangeFor("building", { from: NOW - 9 * DAY, to: NOW - 2 * DAY }, NOW)).toBeNull();
  });

  test("período aceito tem piso e teto", () => {
    expect(validPeriod(period.from, period.to)).toBe(true);
    expect(validPeriod(period.to, period.from)).toBe(false);
    expect(validPeriod(0, NOW)).toBe(false);
    expect(validPeriod(NOW - 500 * DAY, NOW)).toBe(false);
    expect(validPeriod(Number.NaN, NOW)).toBe(false);
  });
});

describe("resumo de vendas", () => {
  const order = (status: ReportOrder["status"], totalCents: number, items: ReportOrder["items"]): ReportOrder => ({
    status,
    updatedAt: NOW,
    totalCents,
    items,
  });

  test("soma só vendidos; mais vendidos por quantidade, ignorando item sem preço guardado", () => {
    const totals = summarizeSales([
      order("closed", 5000, [
        { code: "A", quantity: 2, name: "Perfume A", unitPriceCents: 2000 },
        { code: "B", variant: "50ml", quantity: 1, name: "Perfume B", unitPriceCents: 1000 },
      ]),
      order("closed", 3000, [
        { code: "B", variant: "50ml", quantity: 3, name: "Perfume B", unitPriceCents: 1000 },
        { code: "C", quantity: 9 }, // pedido antigo, sem a foto do preço
      ]),
      order("open", 99999, [{ code: "Z", quantity: 50, name: "Não conta", unitPriceCents: 1 }]),
    ]);
    expect(totals.soldCents).toBe(8000);
    expect(totals.soldCount).toBe(2);
    expect(totals.averageCents).toBe(4000);
    expect(totals.topProducts).toEqual([
      { code: "B", name: "Perfume B", variant: "50ml", quantity: 4, cents: 4000 },
      { code: "A", name: "Perfume A", quantity: 2, cents: 4000 },
    ]);
  });

  test("sem vendas: zeros, sem divisão por zero", () => {
    expect(summarizeSales([])).toEqual({
      soldCents: 0,
      soldCount: 0,
      averageCents: 0,
      topProducts: [],
      recommendationCents: 0,
      recommendationUnits: 0,
      pairingCents: 0,
      pairingUnits: 0,
      teamCents: 0,
      teamUnits: 0,
    });
  });

  test("separa o que entrou por recomendação e por combinação", () => {
    const totals = summarizeSales([
      order("closed", 7000, [
        { code: "A", quantity: 2, name: "A", unitPriceCents: 2000, origin: "recommendation" },
        { code: "B", quantity: 1, name: "B", unitPriceCents: 1000, origin: "pairing" },
        { code: "C", quantity: 1, name: "C", unitPriceCents: 2000 },
      ]),
      order("open", 5000, [{ code: "A", quantity: 9, name: "A", unitPriceCents: 2000, origin: "recommendation" }]),
    ]);
    expect(totals).toMatchObject({ recommendationCents: 4000, recommendationUnits: 2, pairingCents: 1000, pairingUnits: 1 });
  });

  test("contagem por situação dos montados no período", () => {
    const counts = countByStatus(
      [
        { status: "closed", updatedAt: NOW },
        { status: "open", updatedAt: NOW },
        { status: "open", updatedAt: NOW - 2 * DAY },
        { status: "sent", updatedAt: NOW },
      ],
      NOW,
    );
    expect(counts).toEqual({ created: 4, sold: 1, building: 1, abandoned: 1, with_team: 1, discarded: 0 });
  });
});

describe("separação", () => {
  test("marcação de item que saiu do pedido é ignorada", () => {
    const keys = pickedKeys({
      items: [{ code: "A", quantity: 1 }, { code: "B", variant: "P", quantity: 2 }],
      picking: [{ key: "A|" }, { key: "B|P" }, { key: "X|" }],
    });
    expect([...keys]).toEqual(["A|", "B|P"]);
  });

  test("texto pronto para copiar ou imprimir", () => {
    expect(
      separationText({
        code: "ABC123",
        customer: "Maria",
        delivery: true,
        items: [
          { code: "A1", quantity: 2, name: "Perfume Noite", variant: "100ml" },
          { code: "B2", quantity: 1, fallbackName: "Sabonete" },
        ],
      }),
    ).toBe(
      [
        "Pedido ABC123 - Maria",
        "[ ] 2x Perfume Noite (100ml) - cód. A1",
        "[ ] 1x Sabonete - cód. B2",
        "Total de unidades: 3",
        "Entrega: sim (frete a combinar)",
      ].join("\n"),
    );
  });

  test("código curto do pedido", () => {
    expect(shortOrderCode("k57abcdef123xyz")).toBe("123XYZ");
  });
});
