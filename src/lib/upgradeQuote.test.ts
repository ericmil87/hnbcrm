import { describe, expect, it } from "vitest";
import { cardDeclinedText, isFreeUpgrade, quoteConfirmLabel, quoteFromPreview, quoteNotice, quotePaysInPlace, type UpgradeQuote } from "./upgradeQuote";

const n = (t: string) => t.replace(/\u00a0/g, " ");
const DAY = Date.UTC(2026, 11, 20);
const card: UpgradeQuote = {
  kind: "upgrade",
  method: "card",
  timing: "now",
  prorataBrl: 150,
  daysRemaining: 12,
  cycleDays: 30,
  belowMinimum: false,
  nextChargeAt: "2026-12-20",
  newChargeBrl: 497,
  effectiveAt: null,
};

describe("upgradeQuote", () => {
  it("cartão: paga hoje a diferença proporcional e a próxima cobrança não muda", () => {
    expect(n(quoteNotice(card))).toBe(
      "Você paga hoje R$ 150,00, diferença proporcional aos 12 dias que faltam no ciclo. A próxima cobrança continua em 20/12/2026, já com o valor novo de R$ 497,00.",
    );
    expect(n(quoteConfirmLabel(card))).toBe("Confirmar e pagar R$ 150,00");
    expect(quotePaysInPlace(card)).toBe(true);
  });
  it("1 dia: singular", () => {
    expect(quoteNotice({ ...card, daysRemaining: 1 })).toContain("ao 1 dia que falta no ciclo");
  });
  it("pró-rata abaixo de R$ 5: sem cobrança agora", () => {
    const q = { ...card, prorataBrl: 0, belowMinimum: true };
    expect(isFreeUpgrade(q)).toBe(true);
    expect(n(quoteNotice(q))).toBe("Sem cobrança agora; o valor novo vale a partir de 20/12/2026.");
    expect(n(quoteConfirmLabel(q))).toBe("Confirmar troca");
    expect(quotePaysInPlace(q)).toBe(false);
    expect(isFreeUpgrade(card)).toBe(false);
  });
  it("fatura: gera fatura com vencimento hoje", () => {
    const q: UpgradeQuote = { ...card, method: "invoice" };
    expect(n(quoteNotice(q))).toBe(
      "Geramos uma fatura de R$ 150,00 (diferença proporcional) com vencimento hoje; o plano muda quando ela for paga.",
    );
    expect(n(quoteConfirmLabel(q))).toBe("Confirmar e gerar fatura");
    expect(isFreeUpgrade({ ...q, belowMinimum: true, prorataBrl: 0 })).toBe(true);
  });
  it("downgrade vale depois, sem devolução", () => {
    const q: UpgradeQuote = { ...card, kind: "downgrade", timing: "next_cycle", prorataBrl: 0, effectiveAt: DAY };
    expect(n(quoteNotice(q))).toBe("Vale a partir de 20/12/2026, sem devolução.");
    expect(n(quoteConfirmLabel(q))).toBe("Confirmar troca");
  });
  it("recusa do cartão", () => {
    expect(n(cardDeclinedText(150))).toBe("O cartão recusou a cobrança de R$ 150,00. Troque o cartão em Configurações › Uso e fatura e tente de novo.");
    expect(cardDeclinedText(null)).toContain("recusou a cobrança.");
  });
  it("cotação do servidor (sem cotação ou \"same\": nada)", () => {
    expect(quoteFromPreview({})).toBeNull();
    expect(quoteFromPreview({ quote: { ...card, kind: "same" } })).toBeNull();
    expect(quoteFromPreview({ quote: card })).toEqual(card);
  });
});
