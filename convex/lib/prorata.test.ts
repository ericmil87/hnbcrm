import { describe, expect, test } from "vitest";
import {
  ADJUSTMENT_CARD_REFUSED,
  MAX_ONLINE_EXTRA_CHANNELS,
  adjustmentExternalReference,
  brlOfCents,
  isAdjustmentReference,
  maxExtraChannelsOnline,
  prorataFor,
  resolveExtraChannels,
} from "./prorata";
import { normalizeBrMobile } from "./cardCheckout";

const NOW = Date.UTC(2026, 10, 10, 15); // 10/11/2026 12:00 em Brasília

describe("prorataFor (U1/U2)", () => {
  test("mensal: (novo − atual) × dias restantes / dias do ciclo, em centavos", () => {
    const p = prorataFor({ currentChargeCents: 49_700, targetChargeCents: 99_700, periodEnd: Date.UTC(2026, 11, 5), cycle: "monthly", now: NOW });
    expect(p).toEqual({ amountCents: 41_667, daysLeft: 25, cycleDays: 30, chargeNow: true });
  });

  test("anual: mesma fórmula sobre o valor anual (365 dias)", () => {
    const p = prorataFor({ currentChargeCents: 497_000, targetChargeCents: 997_000, periodEnd: Date.UTC(2027, 10, 5), cycle: "yearly", now: NOW });
    expect(p).toEqual({ amountCents: 493_151, daysLeft: 360, cycleDays: 365, chargeNow: true });
  });

  test("o dia de hoje é o de Brasília: 01:00 UTC ainda é o dia anterior", () => {
    const p = prorataFor({ currentChargeCents: 0, targetChargeCents: 3_000, periodEnd: Date.UTC(2026, 11, 5), cycle: "monthly", now: Date.UTC(2026, 10, 11, 1) });
    expect(p.daysLeft).toBe(25);
  });

  test("abaixo de R$ 5,00 não cobra; diferença negativa ou ciclo vencido = 0", () => {
    expect(prorataFor({ currentChargeCents: 49_700, targetChargeCents: 57_600, periodEnd: Date.UTC(2026, 10, 11), cycle: "monthly", now: NOW })).toEqual({
      amountCents: 255,
      daysLeft: 1,
      cycleDays: 31,
      chargeNow: false,
    });
    expect(prorataFor({ currentChargeCents: 99_700, targetChargeCents: 49_700, periodEnd: Date.UTC(2026, 11, 5), cycle: "monthly", now: NOW }).amountCents).toBe(0);
    expect(prorataFor({ currentChargeCents: 49_700, targetChargeCents: 99_700, periodEnd: Date.UTC(2026, 10, 1), cycle: "monthly", now: NOW })).toMatchObject({
      amountCents: 0,
      daysLeft: 0,
      chargeNow: false,
    });
  });

  test("exatamente R$ 5,00 cobra", () => {
    // 30 dias de 30: a diferença inteira.
    const p = prorataFor({ currentChargeCents: 0, targetChargeCents: 500, periodEnd: Date.UTC(2026, 11, 10), cycle: "monthly", now: NOW });
    expect(p).toMatchObject({ amountCents: 500, daysLeft: 30, cycleDays: 30, chargeNow: true });
  });
});

describe("canais extras (C1)", () => {
  test("teto por plano; Escala sem limite usa o teto online", () => {
    expect(maxExtraChannelsOnline("essencial")).toBe(2);
    expect(maxExtraChannelsOnline("profissional")).toBe(3);
    expect(maxExtraChannelsOnline("escala")).toBe(MAX_ONLINE_EXTRA_CHANNELS);
  });

  test("pedido: inteiro de 0 ao teto; ausente mantém o atual (mesmo acima do teto, dado por op)", () => {
    expect(resolveExtraChannels("essencial", 2, 0)).toEqual({ ok: true, value: 2 });
    expect(resolveExtraChannels("essencial", 3, 0)).toEqual({ ok: false });
    expect(resolveExtraChannels("essencial", -1, 0)).toEqual({ ok: false });
    expect(resolveExtraChannels("essencial", 1.5, 0)).toEqual({ ok: false });
    expect(resolveExtraChannels("essencial", Number.NaN, 0)).toEqual({ ok: false });
    expect(resolveExtraChannels("essencial", undefined, 3)).toEqual({ ok: true, value: 3 });
    expect(resolveExtraChannels("escala", undefined, 3)).toEqual({ ok: true, value: 3 });
  });
});

describe("referência da cobrança avulsa e textos", () => {
  test("upg:<org>:<nonce> é reconhecido; outras referências não", () => {
    const ref = adjustmentExternalReference("org123", "abcdef0123456789abcdef01");
    expect(ref).toBe("upg:org123:abcdef0123456789abcdef01");
    expect(isAdjustmentReference(ref)).toBe(true);
    expect(isAdjustmentReference("org123")).toBe(false);
    expect(isAdjustmentReference("chk:org123:abcdef0123456789")).toBe(false);
    expect(isAdjustmentReference("upg:org123:curto")).toBe(false);
    expect(isAdjustmentReference(null)).toBe(false);
  });

  test("valor em reais com vírgula na mensagem de recusa", () => {
    expect(brlOfCents(41_667)).toBe("R$ 416,67");
    expect(ADJUSTMENT_CARD_REFUSED(500)).toBe("O cartão recusou a cobrança de R$ 5,00. Troque o cartão em Configurações › Uso e fatura e tente de novo.");
  });
});

describe("celular do tomador (P1)", () => {
  test("DDD + número, com ou sem +55 e máscara", () => {
    expect(normalizeBrMobile("11 90000-0000")).toBe("11900000000");
    expect(normalizeBrMobile("+55 (11) 90000-0000")).toBe("11900000000");
    expect(normalizeBrMobile("1133334444")).toBe("1133334444");
    expect(normalizeBrMobile("900000000")).toBeNull();
    expect(normalizeBrMobile("01 90000-0000")).toBeNull();
    expect(normalizeBrMobile(undefined)).toBeNull();
  });
});
