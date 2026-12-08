import { describe, expect, it } from "vitest";
import {
  canRemoveCard,
  cardLabel,
  cardRefusedText,
  checkoutBannerView,
  effectiveTrialEnd,
  paymentMethodText,
  switchToCardConfirmText,
  changeCardConfirmText,
  methodChangeInFlight,
  METHOD_CHANGE_HINT,
  pendingChangeText,
  canSwitchToCard,
  canChangeCard,
  pendingCheckoutState,
  trialCardText,
  type SubscriptionInfo as CardSub,
  canCancelSubscription,
  canReactivateSubscription,
  canRequestRefund,
  firstPaidAmountBrl,
  cancelConfirmText,
  cancelScheduledText,
  changeKindLabel,
  changeNotice,
  maskDocument,
  nextChargeText,
  planChangeKind,
  planMonthlyForCycle,
  refundConfirmText,
  scheduledChangeText,
  type SubscriptionInfo,
} from "./subscriptionManagement";

const NOW = Date.parse("2026-11-16T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const sub = (o: Partial<SubscriptionInfo> = {}): SubscriptionInfo => ({
  billingCycle: "monthly",
  paymentStatus: "ok",
  hasSubscription: true,
  ...o,
});

describe("textos da assinatura", () => {
  it("próxima cobrança", () => {
    const t = nextChargeText(sub({ nextChargeBrl: 497, nextChargeAt: NOW + 20 * DAY }));
    expect(t).toMatch(/^Próxima cobrança: R\$\s*497,00 em \d{2}\/\d{2}\/\d{4}$/);
    expect(nextChargeText(sub())).toBeNull();
    expect(nextChargeText(null)).toBeNull();
    expect(nextChargeText(sub({ nextChargeBrl: 1, nextChargeAt: NOW, cancelAt: NOW + DAY }))).toBeNull();
    expect(nextChargeText(sub({ hasSubscription: false, nextChargeBrl: 1, nextChargeAt: NOW }))).toBeNull();
  });
  it("cancelamento agendado e mudança agendada", () => {
    expect(cancelScheduledText(sub({ cancelAt: NOW + DAY }))).toMatch(/^Cancelamento agendado para .*Você usa o plano até lá\.$/);
    expect(cancelScheduledText(sub())).toBeNull();
    expect(scheduledChangeText(sub({ scheduledChange: { plan: "essencial", cycle: "monthly", effectiveAt: NOW + DAY } }))).toMatch(
      /^Muda para Essencial em \d{2}\/\d{2}\/\d{4}\.$/,
    );
    expect(scheduledChangeText(sub())).toBeNull();
  });
  it("confirmações", () => {
    expect(cancelConfirmText(NOW + DAY, null)).toMatch(/não será renovada\. Você usa até \d{2}\/\d{2}\/\d{4}; depois a conta fica em modo leitura e você pode exportar tudo\./);
    expect(cancelConfirmText(null, null)).toContain("até o fim do período pago");
    expect(refundConfirmText(497)).toMatch(/Reembolso integral de R\$\s*497,00 em até alguns dias, no mesmo meio de pagamento\. A conta passa para modo leitura agora\./);
    expect(refundConfirmText(null)).toContain("Reembolso integral em até");
  });
});

describe("quando mostrar cada ação", () => {
  it("cancelar: ativo ou em atraso, sem cancelamento, e quem gerencia", () => {
    expect(canCancelSubscription({ mode: "active", sub: sub(), canManage: true })).toBe(true);
    expect(canCancelSubscription({ mode: "past_due", sub: sub(), canManage: true })).toBe(true);
    expect(canCancelSubscription({ mode: "active", sub: sub(), canManage: false })).toBe(false);
    expect(canCancelSubscription({ mode: "trial", sub: sub(), canManage: true })).toBe(false);
    expect(canCancelSubscription({ mode: "active", sub: sub({ cancelAt: NOW + DAY }), canManage: true })).toBe(false);
    expect(canCancelSubscription({ mode: "active", sub: sub({ hasSubscription: false }), canManage: true })).toBe(false);
  });
  it("reativar: só com cancelamento agendado no futuro", () => {
    expect(canReactivateSubscription({ sub: sub({ cancelAt: NOW + DAY }), canManage: true, now: NOW })).toBe(true);
    expect(canReactivateSubscription({ sub: sub({ cancelAt: NOW - DAY }), canManage: true, now: NOW })).toBe(false);
    expect(canReactivateSubscription({ sub: sub(), canManage: true, now: NOW })).toBe(false);
    expect(canReactivateSubscription({ sub: sub({ cancelAt: NOW + DAY }), canManage: false, now: NOW })).toBe(false);
    expect(canReactivateSubscription({ sub: sub({ cancelAt: NOW + DAY, hasSubscription: false }), canManage: true, now: NOW })).toBe(false);
  });
  it("reembolso: só enquanto a janela está aberta", () => {
    expect(canRequestRefund({ sub: sub({ refundEligibleUntil: NOW + DAY }), canManage: true, now: NOW })).toBe(true);
    expect(canRequestRefund({ sub: sub({ refundEligibleUntil: NOW }), canManage: true, now: NOW })).toBe(false);
    expect(canRequestRefund({ sub: sub(), canManage: true, now: NOW })).toBe(false);
    expect(canRequestRefund({ sub: sub({ refundEligibleUntil: NOW + DAY }), canManage: false, now: NOW })).toBe(false);
  });
});

describe("troca de plano", () => {
  const cur = { plan: "profissional" as const, cycle: "monthly" as const };
  it("plano mais caro é upgrade, mais barato é downgrade", () => {
    expect(planChangeKind(cur, { plan: "escala", cycle: "monthly" })).toBe("upgrade");
    expect(planChangeKind(cur, { plan: "essencial", cycle: "monthly" })).toBe("downgrade");
  });
  it("mesmo plano: ciclo mais longo é upgrade, mais curto é downgrade, igual é o atual", () => {
    expect(planChangeKind(cur, { plan: "profissional", cycle: "yearly" })).toBe("upgrade");
    expect(planChangeKind({ plan: "profissional", cycle: "yearly" }, { plan: "profissional", cycle: "monthly" })).toBe("downgrade");
    expect(planChangeKind(cur, cur)).toBe("same");
    expect(changeKindLabel("same")).toBe("Plano atual");
  });
  it("texto do upgrade e do downgrade", () => {
    expect(changeNotice("upgrade", { chargeBrl: 997, effectiveAt: null })).toMatch(
      /Você paga R\$\s*997,00 hoje e o novo ciclo começa hoje\. Os dias restantes do plano atual não são devolvidos\./,
    );
    expect(changeNotice("downgrade", { chargeBrl: null, effectiveAt: NOW + DAY })).toMatch(
      /Vale a partir de \d{2}\/\d{2}\/\d{4}; até lá você continua no plano atual\./,
    );
    expect(changeNotice("downgrade", { chargeBrl: null, effectiveAt: null })).toContain("na próxima renovação");
    expect(changeNotice("same", { chargeBrl: 1, effectiveAt: 1 })).toBeNull();
  });
  it("mensalidade por ciclo vem do catálogo", () => {
    expect(planMonthlyForCycle("essencial", "monthly")).toBe(197);
    expect(planMonthlyForCycle("essencial", "yearly")).toBe(164);
  });
});

describe("documento mascarado", () => {
  it("CPF, CNPJ e entradas estranhas", () => {
    expect(maskDocument("529.982.247-25")).toBe("•••.•••.•••-25");
    expect(maskDocument("11222333000181")).toBe("••.•••.•••/••••-81");
    expect(maskDocument("1234")).toBe("•••34");
    expect(maskDocument("")).toBeNull();
    expect(maskDocument(null)).toBeNull();
  });
});

describe("valor do reembolso", () => {
  it("1ª fatura paga (menor paidAt), ignorando pendentes", () => {
    const inv = (status: string, paidAt: number | null, amountCents: number) => ({ status, paidAt, amountCents });
    expect(firstPaidAmountBrl([inv("paid", 20, 29600), inv("paid", 10, 19700), inv("pending", null, 1)])).toBe(197);
    expect(firstPaidAmountBrl([inv("pending", null, 1)])).toBeNull();
    expect(firstPaidAmountBrl(undefined)).toBeNull();
  });
});

describe("cartão recorrente", () => {
  const NOW = Date.parse("2026-12-07T12:00:00Z");
  const DAY = 86_400_000;
  const base: CardSub = { billingCycle: "monthly", paymentStatus: "ok", hasSubscription: true };
  const card: CardSub = { ...base, paymentMethod: "card", card: { brand: "VISA", last4: "4242" }, nextChargeAt: NOW + 7 * DAY, nextChargeBrl: 497 };
  const pending = { plan: "profissional" as const, cycle: "monthly" as const, createdAt: NOW, expiresAt: NOW + 3600_000 };

  it("forma de pagamento: cartão com bandeira e final, fatura quando ausente", () => {
    expect(cardLabel(card.card)).toBe("Visa final 4242");
    expect(cardLabel(null)).toBe("Cartão");
    expect(paymentMethodText(card)).toBe("Cartão, cobrança automática (Visa final 4242)");
    expect(paymentMethodText(base)).toBeNull();
    expect(paymentMethodText({ ...base, paymentMethod: "invoice" })).toBeNull();
    expect(paymentMethodText({ ...base, hasSubscription: false })).toBeNull();
  });
  it("carência estende o teste", () => {
    expect(effectiveTrialEnd(10, 20)).toBe(20);
    expect(effectiveTrialEnd(30, 20)).toBe(30);
    expect(effectiveTrialEnd(undefined, null)).toBeUndefined();
  });
  it("texto do cartão no teste e remoção só no teste", () => {
    expect(trialCardText(card, undefined)).toMatch(/Cartão cadastrado\. Primeira cobrança em .* Remova antes e nada será cobrado\./);
    expect(trialCardText(base, undefined)).toBeNull();
    expect(canRemoveCard({ mode: "trial", sub: card, canManage: true })).toBe(true);
    expect(canRemoveCard({ mode: "trial", sub: card, canManage: false })).toBe(false);
    expect(canRemoveCard({ mode: "active", sub: card, canManage: true })).toBe(false);
    expect(canRemoveCard({ mode: "trial", sub: base, canManage: true })).toBe(false);
  });
  it("recusa do cartão", () => {
    expect(cardRefusedText(card)).toBeNull();
    const r = cardRefusedText({ ...card, cardIssueAt: NOW });
    expect(r?.title).toBe("Não conseguimos cobrar o seu cartão");
    expect(r?.body).toMatch(/R\$\s*497,00/);
    expect(r?.body).toContain("Para trocar o cartão, fale com a gente.");
    const t = cardRefusedText({ ...card, cardIssueAt: NOW }, { mode: "trial", trialEndsAt: NOW + 3 * DAY });
    expect(t?.body).toMatch(/Sua conta funciona até \d{2}\/\d{2}\/\d{4} e depois fica em modo só leitura\. Para cadastrar outro cartão, assine de novo em Configurações › Uso e fatura\./);
  });
  it("checkout pendente: confirmando, lento, vencido", () => {
    expect(pendingCheckoutState({ ...base, pendingCheckout: pending }, NOW)).toBe("confirming");
    expect(pendingCheckoutState({ ...base, pendingCheckout: pending }, NOW, 120_000)).toBe("slow");
    expect(pendingCheckoutState({ ...base, pendingCheckout: pending }, NOW + 2 * 3600_000)).toBe("expired");
    expect(pendingCheckoutState(base, NOW)).toBeNull();
  });
  it("banner do retorno", () => {
    const withPending = { ...base, pendingCheckout: pending };
    expect(checkoutBannerView({ returned: "ok", sub: withPending, now: NOW })?.text).toMatch(/confirmando o seu cartão com o Asaas/);
    expect(checkoutBannerView({ returned: "ok", sub: withPending, now: NOW, waitedMs: 130_000 })?.action).toBe("Verificar de novo");
    expect(checkoutBannerView({ returned: "ok", sub: card, now: NOW })?.kind).toBe("linked");
    expect(checkoutBannerView({ returned: "cancelado", sub: base, now: NOW })?.action).toBe("Tentar de novo");
    expect(checkoutBannerView({ returned: "expirado", sub: base, now: NOW })?.kind).toBe("expired");
    expect(checkoutBannerView({ returned: null, sub: card, now: NOW })).toBeNull();
    expect(checkoutBannerView({ returned: "ok", sub: base, now: NOW })).toBeNull();
  });
  it("cancelado/expirado vencem sobre confirmando; confirmando só com ok ou verificação", () => {
    const withPending = { ...base, pendingCheckout: pending };
    expect(checkoutBannerView({ returned: "cancelado", sub: withPending, now: NOW, checking: true })?.kind).toBe("canceled");
    expect(checkoutBannerView({ returned: "expirado", sub: withPending, now: NOW })?.kind).toBe("expired");
    expect(checkoutBannerView({ returned: null, sub: withPending, now: NOW })).toBeNull();
    expect(checkoutBannerView({ returned: null, sub: withPending, now: NOW, checking: true })?.kind).toBe("confirming");
    expect(checkoutBannerView({ returned: null, sub: withPending, now: NOW + 2 * 3600_000 })?.kind).toBe("expired");
  });
  it("cartão cadastrado mostra a 1ª cobrança pelo trialEndsAt, nunca pela carência", () => {
    const trialEnd = NOW + 2 * DAY;
    const noNext = { ...base, paymentMethod: "card" as const, cardGraceUntil: NOW + 5 * DAY };
    const v = checkoutBannerView({ returned: "ok", sub: noNext, now: NOW, trialEndsAt: trialEnd });
    expect(v?.text).toContain(new Date(trialEnd).toLocaleDateString("pt-BR"));
    expect(v?.text).not.toContain(new Date(NOW + 5 * DAY).toLocaleDateString("pt-BR"));
    expect(trialCardText(noNext, trialEnd)).toContain(new Date(trialEnd).toLocaleDateString("pt-BR"));
  });
  it("pendência por tipo e pendingChange", () => {
    const k = (kind: "switch" | "upgrade" | "reactivate") => ({ ...base, pendingCheckout: { ...pending, kind } });
    expect(checkoutBannerView({ returned: "ok", sub: k("switch"), now: NOW })?.text).toMatch(/novo cartão/);
    expect(checkoutBannerView({ returned: "ok", sub: k("upgrade"), now: NOW })?.text).toMatch(/novo plano/);
    expect(checkoutBannerView({ returned: "ok", sub: k("reactivate"), now: NOW })?.text).toMatch(/reativação/);
    const w = checkoutBannerView({
      returned: null,
      sub: { ...base, pendingChange: { kind: "upgrade", plan: "escala", cycle: "monthly", paymentMethod: "card" } },
      now: NOW,
    });
    expect(w?.kind).toBe("waiting");
    expect(w?.text).toMatch(/Aguardando o 1º pagamento do novo plano Escala/);
    expect(pendingChangeText({ kind: "switch", plan: "escala", cycle: "monthly", paymentMethod: "card" })).toMatch(/Aguardando o 1º pagamento do novo cartão/);
    expect(pendingChangeText(null)).toBeNull();
  });
  it("passar para cartão e trocar cartão", () => {
    const inv = { ...base, cardAvailable: true };
    expect(canSwitchToCard({ mode: "active", sub: inv, canManage: true })).toBe(true);
    expect(canSwitchToCard({ mode: "active", sub: { ...inv, cardAvailable: false }, canManage: true })).toBe(false);
    expect(canSwitchToCard({ mode: "trial", sub: inv, canManage: true })).toBe(false);
    expect(canSwitchToCard({ mode: "active", sub: card, canManage: true })).toBe(false);
    expect(canSwitchToCard({ mode: "active", sub: { ...inv, cancelAt: NOW + DAY }, canManage: true })).toBe(false);
    expect(canSwitchToCard({ mode: "active", sub: inv, canManage: false })).toBe(false);
    expect(canChangeCard({ mode: "active", sub: card, canManage: true })).toBe(true);
    expect(canChangeCard({ mode: "active", sub: { ...card, pendingChange: { kind: "switch", plan: "escala", cycle: "monthly", paymentMethod: "card" } }, canManage: true })).toBe(true);
    expect(canChangeCard({ mode: "active", sub: { ...card, scheduledChange: { plan: "escala", cycle: "monthly", effectiveAt: NOW + DAY } }, canManage: true })).toBe(false);
    expect(canChangeCard({ mode: "active", sub: inv, canManage: true })).toBe(false);
  });
  it("upgrade no cartão: texto de pagar hoje no cartão", () => {
    expect(changeNotice("upgrade", { chargeBrl: 997, effectiveAt: null, paymentMethod: "card" })).toMatch(/Você paga R\$\s*997,00 hoje no cartão e o novo ciclo começa hoje/);
    expect(changeNotice("upgrade", { chargeBrl: 997, effectiveAt: null })).not.toMatch(/no cartão/);
  });
  it("banner waiting só com cartão ou troca de forma de pagamento", () => {
    const invoiceUpgrade = { ...base, pendingChange: { kind: "upgrade" as const, plan: "escala" as const, cycle: "monthly" as const, paymentMethod: "invoice" as const } };
    expect(checkoutBannerView({ returned: null, sub: invoiceUpgrade, now: NOW })).toBeNull();
    const sw = { ...base, pendingChange: { ...invoiceUpgrade.pendingChange, kind: "switch" as const } };
    expect(checkoutBannerView({ returned: null, sub: sw, now: NOW })?.kind).toBe("waiting");
    const cardUp = { ...base, pendingChange: { ...invoiceUpgrade.pendingChange, paymentMethod: "card" as const } };
    expect(checkoutBannerView({ returned: null, sub: cardUp, now: NOW })?.kind).toBe("waiting");
  });
  it("confirmação da troca de forma de pagamento: cobrança em aberto x fim do ciclo", () => {
    const open = "A cobrança em aberto é feita hoje no cartão novo.";
    const later = "A 1ª cobrança no cartão é perto do fim do ciclo atual.";
    expect(switchToCardConfirmText(base, "active")).toContain(later);
    expect(switchToCardConfirmText(base, "past_due")).toContain(open);
    expect(switchToCardConfirmText({ ...base, paymentStatus: "overdue" }, "active")).toContain(open);
    expect(changeCardConfirmText({ ...card, cardIssueAt: NOW }, "active")).toContain(open);
    expect(changeCardConfirmText(card, "active")).toContain(later);
    for (const txt of [switchToCardConfirmText(base), changeCardConfirmText(card)]) {
      expect(txt).toContain("Se a fatura antiga também for paga, devolvemos o valor duplicado.");
      expect(txt).not.toMatch(/nunca paga duas vezes|duplicidade/);
    }
  });
  it("troca da forma de pagamento em curso", () => {
    const sw = { ...base, pendingChange: { kind: "switch" as const, plan: "escala" as const, cycle: "monthly" as const, paymentMethod: "card" as const } };
    expect(methodChangeInFlight(sw, NOW)).toBe(true);
    expect(methodChangeInFlight({ ...base, pendingCheckout: pending }, NOW)).toBe(true);
    expect(methodChangeInFlight({ ...base, pendingCheckout: pending }, NOW + 2 * 3600_000)).toBe(false);
    expect(methodChangeInFlight(base, NOW)).toBe(false);
    expect(METHOD_CHANGE_HINT).toBe("Conclua ou cancele a troca da forma de pagamento antes de trocar de plano.");
  });
});
